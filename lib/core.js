// Scanning: find files, read dates/sizes, group duplicates, pick which copy to keep, propose dates.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const { exiftool } = require('exiftool-vendored');
const dates = require('./dates');

const IMAGE = new Set(['.jpg', '.jpeg', '.png', '.heic', '.webp', '.gif', '.bmp', '.tif', '.tiff']);
const VIDEO = new Set(['.mp4', '.mov', '.m4v', '.3gp', '.avi', '.mkv', '.wmv']);
const HASHABLE = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.tif', '.tiff']); // what sharp can decode
const WRITABLE = new Set(['.jpg', '.jpeg', '.png', '.heic', '.webp', '.tif', '.tiff', '.mp4', '.mov', '.m4v', '.3gp']);
const DATE_TAGS = ['DateTimeOriginal', 'CreateDate', 'MediaCreateDate', 'DateCreated', 'CreationTime'];

const kindOf = p => { const e = path.extname(p).toLowerCase(); return IMAGE.has(e) ? 'image' : VIDEO.has(e) ? 'video' : null; };
const isUnder = (p, dir) => { const r = path.relative(dir, p); return r && !r.startsWith('..') && !path.isAbsolute(r); };

function walk(roots, exclude) {
  const out = [];
  const stack = [...roots];
  while (stack.length) {
    const dir = stack.pop();
    if (exclude.some(x => x && (path.resolve(dir) === path.resolve(x) || isUnder(dir, x)))) continue;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile() && kindOf(p)) out.push(p);
    }
  }
  return out;
}

// run fn over items with limited concurrency, reporting progress
async function pool(items, limit, fn, onTick) {
  let i = 0, done = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; await fn(items[k], k); onTick && onTick(++done); }
  }));
}

const tagDate = v => {
  if (!v) return null;
  const d = typeof v.toDate === 'function' ? v.toDate() : dates.fromExif(v.rawValue || v);
  return d && dates.plausible(d) ? d : null;
};

function sidecarDate(p) { // Google Takeout writes photo.jpg.json or photo.jpg.supplemental-metadata.json
  for (const f of [p + '.json', p + '.supplemental-metadata.json']) {
    try {
      const ts = JSON.parse(fs.readFileSync(f, 'utf8')).photoTakenTime?.timestamp;
      const d = new Date(Number(ts) * 1000);
      if (ts && dates.plausible(d)) return d;
    } catch {}
  }
  return null;
}

const sha1 = p => new Promise((res, rej) => {
  const h = crypto.createHash('sha1');
  fs.createReadStream(p).on('data', d => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
});

// 64-bit difference hash, kept as two 32-bit halves
async function dhash(p) {
  const px = await sharp(p, { failOn: 'none' }).rotate().grayscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer();
  let hi = 0, lo = 0;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const bit = px[y * 9 + x] > px[y * 9 + x + 1] ? 1 : 0;
    const n = y * 8 + x;
    if (n < 32) hi = (hi | (bit << n)) >>> 0; else lo = (lo | (bit << (n - 32))) >>> 0;
  }
  return [hi, lo];
}
const pop = n => { n -= (n >>> 1) & 0x55555555; n = (n & 0x33333333) + ((n >>> 2) & 0x33333333); return (((n + (n >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };
const hamming = (a, b) => pop((a[0] ^ b[0]) >>> 0) + pop((a[1] ^ b[1]) >>> 0);

// Keep-rule chain: each rule compares two files; the first rule that prefers one decides.
function makeComparator(rules, folderPriority) {
  const prio = f => { const i = folderPriority.findIndex(d => isUnder(f.path, d)); return i < 0 ? Infinity : i; };
  const cmp = {
    meta: (a, b) => (b.hasMeta ? 1 : 0) - (a.hasMeta ? 1 : 0),
    resolution: (a, b) => (b.width * b.height || 0) - (a.width * a.height || 0),
    folder: (a, b) => { const x = prio(a), y = prio(b); return x === y ? 0 : x < y ? -1 : 1; },
    oldest: (a, b) => (a.metaDate || a.fileTime) - (b.metaDate || b.fileTime),
    size: (a, b) => b.size - a.size,
  };
  return (a, b) => {
    for (const r of rules) { const c = cmp[r] ? cmp[r](a, b) : 0; if (c) return c; }
    return a.path.length - b.path.length || a.path.localeCompare(b.path);
  };
}

function groupBy(items, key) {
  const m = new Map();
  for (const it of items) { const k = key(it); if (k == null) continue; (m.get(k) || m.set(k, []).get(k)).push(it); }
  return [...m.values()].filter(g => g.length > 1);
}

async function scan(opts, progress = () => {}) {
  const { roots, exclude = [], folderPriority = roots, rules = ['meta', 'resolution', 'folder', 'oldest'],
    similar = true, threshold = 6, useMtime = false, findDupes = true } = opts;

  progress('파일 찾는 중', 0, 0);
  const paths = walk(roots, exclude);
  const files = paths.map((p, id) => {
    const st = fs.statSync(p);
    return { id, path: p, kind: kindOf(p), size: st.size, mtime: st.mtime, fileTime: st.birthtimeMs && st.birthtime < st.mtime ? st.birthtime : st.mtime, width: 0, height: 0, metaDate: null, hasMeta: false };
  });

  await pool(files, 8, async f => {
    try {
      const t = await exiftool.read(f.path);
      f.width = t.ImageWidth || 0; f.height = t.ImageHeight || 0;
      f.metaDate = DATE_TAGS.map(k => tagDate(t[k])).find(Boolean) || null;
      f.hasMeta = !!f.metaDate;
    } catch {}
  }, n => progress('메타데이터 읽는 중', n, files.length));

  // exact duplicates: same size first, then same content
  const candidates = findDupes ? groupBy(files, f => f.size).flat() : [];
  const hashes = new Map();
  await pool(candidates, 4, async f => { try { hashes.set(f.id, await sha1(f.path)); } catch {} },
    n => progress('같은 파일 비교 중', n, candidates.length));
  const exact = groupBy(candidates, f => hashes.get(f.id) ?? null);

  // similar images: dHash distance, union-find, skipping files already in an exact group
  let similarGroups = [];
  if (similar && findDupes) {
    const inExact = new Set(exact.flatMap(g => g.slice(1).map(f => f.id))); // compare one copy per exact group
    const imgs = files.filter(f => HASHABLE.has(path.extname(f.path).toLowerCase()) && !inExact.has(f.id));
    const dh = new Map();
    await pool(imgs, 4, async f => { try { dh.set(f.id, await dhash(f.path)); } catch {} },
      n => progress('비슷한 사진 비교 중', n, imgs.length));
    const list = imgs.filter(f => dh.has(f.id));
    const parent = new Map(list.map(f => [f.id, f.id]));
    const find = x => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
    // shortcut: O(n²) comparisons, fine up to ~30k images; switch to a BK-tree if it gets slow
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      if (hamming(dh.get(list[i].id), dh.get(list[j].id)) <= threshold) parent.set(find(list[i].id), find(list[j].id));
    }
    similarGroups = groupBy(list, f => find(f.id));
    const exactIds = new Set(exact.flat().map(f => f.id));
    similarGroups = similarGroups.filter(g => g.some(f => !exactIds.has(f.id)) && new Set(g.map(f => hashes.get(f.id) ?? f.id)).size > 1);
  }

  const cmp = makeComparator(rules, folderPriority);
  const groups = [...exact.map(g => ({ type: 'exact', g })), ...similarGroups.map(g => ({ type: 'similar', g }))]
    .map(({ type, g }) => { const s = [...g].sort(cmp); return { type, keep: s[0].id, members: s.map(f => f.id) }; });

  // date proposals for files without a date in their metadata
  const proposals = [], noDate = [], mismatches = [];
  const day = d => d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate();
  for (const f of files) { // name says one day, metadata another
    if (!f.hasMeta) continue;
    const n = dates.fromFilename(path.basename(f.path));
    if (!n || day(n.date) === day(f.metaDate)) continue;
    // name without a time: keep the metadata's time, change only the day
    const fix = n.source === '파일명(날짜)' ? new Date(n.date.getFullYear(), n.date.getMonth(), n.date.getDate(),
      f.metaDate.getHours(), f.metaDate.getMinutes(), f.metaDate.getSeconds()) : n.date;
    mismatches.push({ id: f.id, metaDate: dates.toExif(f.metaDate), nameDate: dates.toExif(fix), nameSource: n.source,
      newName: dates.replaceNameDate(path.parse(f.path).name, f.metaDate) + path.extname(f.path),
      writable: WRITABLE.has(path.extname(f.path).toLowerCase()) });
  }
  for (const f of files) {
    if (f.hasMeta) continue;
    const name = path.basename(f.path);
    let hit = null;
    const sc = sidecarDate(f.path);
    if (sc) hit = { date: sc, source: '구글 포토 JSON' };
    else hit = dates.fromFilename(name);
    if (!hit && useMtime) hit = { date: f.fileTime, source: f.fileTime === f.mtime ? '파일 수정 시각' : '파일 생성 시각' }; // earlier of created/modified: copying resets created, keeps modified
    const writable = WRITABLE.has(path.extname(f.path).toLowerCase());
    if (hit) proposals.push({ id: f.id, date: dates.toExif(hit.date), source: hit.source, writable });
    else noDate.push(f.id);
  }

  progress('완료', files.length, files.length);
  return { files, groups, proposals, noDate, mismatches };
}

module.exports = { scan, makeComparator, hamming, dhash, walk, kindOf, isUnder, IMAGE, VIDEO };
