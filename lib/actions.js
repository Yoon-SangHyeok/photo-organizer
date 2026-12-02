// Apply a plan (write dates, move duplicates aside, sort into YYYY/MM and/or rename by date) and undo it from its log.
// Nothing is ever deleted: duplicates go to <workDir>/중복, originals of edited files to <workDir>/백업.
const fs = require('fs');
const path = require('path');
const { exiftool } = require('exiftool-vendored');
const { kindOf } = require('./core');
const dates = require('./dates');

function uniquePath(p) {
  if (!fs.existsSync(p)) return p;
  const { dir, name, ext } = path.parse(p);
  for (let i = 1; ; i++) { const q = path.join(dir, `${name}_${i}${ext}`); if (!fs.existsSync(q)) return q; }
}

function moveFile(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try { fs.renameSync(src, dest); } catch (e) {
    if (e.code !== 'EXDEV') throw e; // different drive: copy, verify size, then remove
    fs.copyFileSync(src, dest);
    if (fs.statSync(dest).size !== fs.statSync(src).size) throw new Error('복사 크기가 달라요: ' + src);
    fs.unlinkSync(src);
  }
}

// keep the folder structure under the root it came from, so same-named files never collide
function mirrored(base, file, roots) {
  const root = roots.find(r => !path.relative(r, file).startsWith('..')) || path.dirname(file);
  return path.join(base, path.basename(root) || 'root', path.relative(root, file));
}

// "{yyyy}{mm}{dd}_{rest}" -> "20231201_IMG"; {name} is the whole old name, {rest} the old name without its date.
// With {name}, the prefix is skipped if the name already starts with it.
function renderName(pattern, d, file) {
  const { name, ext } = path.parse(file), p = n => String(n).padStart(2, '0');
  const vals = { yyyy: d.getFullYear(), mm: p(d.getMonth() + 1), dd: p(d.getDate()), HH: p(d.getHours()), MM: p(d.getMinutes()), ss: p(d.getSeconds()) };
  const fill = s => s.replace(/{(yyyy|mm|dd|HH|MM|ss)}/g, (_, k) => vals[k]);
  const [before, after] = pattern.replace(/{rest}/g, () => dates.stripDate(name)).split('{name}').map(fill);
  let out = after === undefined ? before : (before && name.startsWith(before) ? '' : before) + name + after;
  out = out.replace(/^[-_. ]+|[-_. ]+$/g, '').replace(/[<>:"/\|?*\x00-\x1f]/g, '_').trim(); // characters Windows forbids in file names
  return (out || name) + ext;
}

async function writeDate(file, exifDate) {
  const video = kindOf(file) === 'video';
  const tags = video ? { CreateDate: exifDate, ModifyDate: exifDate, TrackCreateDate: exifDate, MediaCreateDate: exifDate }
    : { AllDates: exifDate };
  // QuickTime stores UTC; QuickTimeUTC makes exiftool convert our local time
  await exiftool.write(file, tags, { writeArgs: ['-overwrite_original', ...(video ? ['-api', 'QuickTimeUTC=1'] : [])] });
}

async function apply(plan, progress = () => {}) {
  const { roots, workDir, removes = [], metaWrites = [], renames = [], organize = null } = plan;
  if (!workDir) throw new Error('작업 폴더가 필요해요');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const logDir = path.join(workDir, 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const logFile = path.join(logDir, `${stamp}.jsonl`);
  const log = entry => fs.appendFileSync(logFile, JSON.stringify(entry) + '\n');
  const errors = [];
  const total = metaWrites.length + removes.length + renames.length + (organize ? organize.files.length : 0);
  let done = 0;
  const tick = () => progress('적용 중', ++done, total);

  for (const { path: file, date } of metaWrites) {
    try {
      const backup = uniquePath(mirrored(path.join(workDir, '백업', stamp), file, roots));
      fs.mkdirSync(path.dirname(backup), { recursive: true });
      fs.copyFileSync(file, backup);
      log({ op: 'meta', file, backup }); // logged before writing so a crash mid-write can still be undone
      await writeDate(file, date);
    } catch (e) { errors.push(`${file}: ${e.message}`); }
    tick();
  }

  for (const file of removes) {
    try {
      const dest = uniquePath(mirrored(path.join(workDir, '중복', stamp), file, roots));
      moveFile(file, dest);
      log({ op: 'move', from: file, to: dest });
    } catch (e) { errors.push(`${file}: ${e.message}`); }
    tick();
  }

  // put the metadata date into the name where the old date was (date-mismatch fix)
  const renamed = new Map();
  for (const { path: file, date } of renames) {
    try {
      const d = dates.fromExif(date);
      const { dir, name, ext } = path.parse(file);
      const want = d && path.join(dir, dates.replaceNameDate(name, d) + ext);
      if (want && path.resolve(want) !== path.resolve(file)) {
        const dest = uniquePath(want); moveFile(file, dest); log({ op: 'move', from: file, to: dest }); renamed.set(file, dest);
      }
    } catch (e) { errors.push(`${file}: ${e.message}`); }
    tick();
  }

  if (organize) {
    for (let { path: file, date } of organize.files) {
      file = renamed.get(file) || file;
      try {
        const d = dates.fromExif(date);
        if (!d || !fs.existsSync(file)) { tick(); continue; }
        const dir = organize.targetDir
          ? path.join(organize.targetDir, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0')) : path.dirname(file);
        const want = path.join(dir, organize.pattern ? renderName(organize.pattern, d, file) : path.basename(file));
        if (path.resolve(want) !== path.resolve(file)) {
          const dest = uniquePath(want); moveFile(file, dest); log({ op: 'move', from: file, to: dest });
        }
      } catch (e) { errors.push(`${file}: ${e.message}`); }
      tick();
    }
  }
  return { logFile, errors };
}

async function undo(logFile) {
  const entries = fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).reverse();
  const errors = [];
  for (const e of entries) {
    try {
      if (e.op === 'move') moveFile(e.to, uniquePath(e.from));
      else if (e.op === 'meta') fs.copyFileSync(e.backup, e.file);
    } catch (err) { errors.push(`${e.file || e.to}: ${err.message}`); }
  }
  fs.renameSync(logFile, logFile.replace(/\.jsonl$/, '.undone.jsonl'));
  return { count: entries.length, errors };
}

function listLogs(workDir) {
  const dir = path.join(workDir || '', 'logs');
  try { return fs.readdirSync(dir).filter(f => /^\d.*(?<!\.undone)\.jsonl$/.test(f)).sort().reverse().map(f => path.join(dir, f)); }
  catch { return []; }
}

module.exports = { apply, renderName, undo, listLogs, moveFile, uniquePath };
