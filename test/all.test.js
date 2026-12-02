// node --test   (end-to-end on generated files in a temp folder)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const { exiftool } = require('exiftool-vendored');
const dates = require('../lib/dates');
const core = require('../lib/core');
const actions = require('../lib/actions');

test.after(() => exiftool.end());

test('dates from file names', () => {
  const f = n => { const r = dates.fromFilename(n); return r && dates.toExif(r.date); };
  assert.strictEqual(f('IMG_20231201_123456.jpg'), '2023:12:01 12:34:56');
  assert.strictEqual(f('KakaoTalk_20231201_123456789.jpg'), '2023:12:01 12:34:56');
  assert.strictEqual(f('Screenshot_20231201-123456.png'), '2023:12:01 12:34:56');
  assert.strictEqual(f('2023-12-01 09.15.30.jpg'), '2023:12:01 09:15:30');
  assert.strictEqual(f('photo_20231201.jpg'), '2023:12:01 12:00:00');
  assert.strictEqual(f('1701388800000.jpg'), dates.toExif(new Date(1701388800000)));
  assert.strictEqual(f('img-1701388800.jpg'), dates.toExif(new Date(1701388800000)));
  assert.strictEqual(f('IMG_20230231_000000.jpg'), null); // Feb 31
  assert.strictEqual(f('IMG_1234.jpg'), null);
  assert.strictEqual(f('DSC_99991231.jpg'), null); // future
});

test('keep-rule chain falls through to the next rule on ties', () => {
  const a = { path: 'C:\\b\\x.jpg', hasMeta: true, width: 100, height: 100, fileTime: 2, size: 1 };
  const b = { path: 'C:\\a\\x.jpg', hasMeta: true, width: 200, height: 200, fileTime: 1, size: 1 };
  assert.strictEqual([a, b].sort(core.makeComparator(['meta', 'resolution'], []))[0], b);
  assert.strictEqual([a, b].sort(core.makeComparator(['meta', 'folder'], ['C:\\b', 'C:\\a']))[0], a);
  assert.strictEqual([b, a].sort(core.makeComparator(['oldest'], []))[0], b);
});

test('rename pattern', () => {
  const d = new Date(2023, 11, 1, 12, 34, 56);
  assert.strictEqual(actions.renderName('{yyyy}{mm}{dd}_{name}', d, 'C:/a/IMG 1-2.JPG'), '20231201_IMG 1-2.JPG');
  assert.strictEqual(actions.renderName('{yyyy}{mm}{dd}_{name}', d, 'C:/a/20231201_IMG.jpg'), '20231201_IMG.jpg'); // no double prefix
  assert.strictEqual(actions.renderName('{yyyy}-{mm}-{dd} {HH}{MM}{ss}', d, 'C:/a/x.png'), '2023-12-01 123456.png');
  const r = n => actions.renderName('{yyyy}{mm}{dd}_{rest}', d, 'C:/a/' + n + '.jpg');
  assert.strictEqual(r('IMG_20231201_123456'), '20231201_IMG.jpg');
  assert.strictEqual(r('KakaoTalk_20231201_123456789'), '20231201_KakaoTalk.jpg');
  assert.strictEqual(r('IMG_20231201_123456_HDR'), '20231201_IMG_HDR.jpg');
  assert.strictEqual(r('Screenshot_20231201-123456'), '20231201_Screenshot.jpg');
  assert.strictEqual(r('2023-12-01 09.15.30'), '20231201.jpg'); // nothing left: no trailing _
  assert.strictEqual(r('1701388800000'), '20231201.jpg');
  assert.strictEqual(r('IMG_1234'), '20231201_IMG_1234.jpg'); // no date in name: kept whole
  assert.strictEqual(actions.renderName('a:b|{name}', d, 'C:/a/x.jpg'), 'a_b_x.jpg');
});

test('name date replaced in place', () => {
  const d = new Date(2023, 11, 5, 10, 10, 10);
  assert.strictEqual(dates.replaceNameDate('IMG_20231201_123456_HDR', d), 'IMG_20231205_101010_HDR');
  assert.strictEqual(dates.replaceNameDate('KakaoTalk_20231201_123456789', d), 'KakaoTalk_20231205_101010000');
  assert.strictEqual(dates.replaceNameDate('2023-12-01 09.15.30', d), '2023-12-05 10.10.10');
  assert.strictEqual(dates.replaceNameDate('photo_20231201', d), 'photo_20231205');
  assert.strictEqual(dates.replaceNameDate('1701388800000', d), String(d.getTime()));
  assert.strictEqual(dates.replaceNameDate('IMG_1234', d), 'IMG_1234');
});

test('date mismatch: found, fixed both ways, undone', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'po-mm-'));
  const work = path.join(root, 'work'), dir = path.join(root, 'p');
  fs.mkdirSync(dir);
  const mk = async n => { const p = path.join(dir, n);
    await sharp({ create: { width: 8, height: 8, channels: 3, background: '#555' } }).jpeg().toFile(p);
    await exiftool.write(p, { AllDates: '2024:03:05 07:08:09' }, { writeArgs: ['-overwrite_original'] }); return p; };
  const a = await mk('IMG_20231201_123456.jpg'), b = await mk('photo_20231201.jpg'), same = await mk('IMG_20240305_000000.jpg');
  const r = await core.scan({ roots: [dir], exclude: [work], findDupes: false });
  assert.strictEqual(r.groups.length, 0);
  const mm = id => r.mismatches.find(m => r.files[m.id].path === id);
  assert.strictEqual(r.mismatches.length, 2);
  assert.ok(!mm(same), 'same day is not a mismatch');
  assert.strictEqual(mm(a).newName, 'IMG_20240305_070809.jpg');
  assert.strictEqual(mm(b).nameDate, '2023:12:01 07:08:09', 'date-only name keeps the metadata time');
  const res = await actions.apply({ roots: [dir], workDir: work, renames: [{ path: a, date: mm(a).metaDate }], metaWrites: [{ path: b, date: mm(b).nameDate }] });
  assert.deepStrictEqual(res.errors, []);
  assert.ok(fs.existsSync(path.join(dir, 'IMG_20240305_070809.jpg')) && !fs.existsSync(a));
  assert.strictEqual(dates.toExif((await exiftool.read(b)).DateTimeOriginal.toDate()), '2023:12:01 07:08:09');
  await actions.undo(res.logFile);
  assert.ok(fs.existsSync(a));
  assert.strictEqual(dates.toExif((await exiftool.read(b)).DateTimeOriginal.toDate()), '2024:03:05 07:08:09');
  fs.rmSync(root, { recursive: true, force: true });
});

test('scan, apply, undo', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'po-'));
  const photos = path.join(root, 'photos'), work = path.join(root, 'work'), sorted = path.join(root, 'sorted');
  fs.mkdirSync(path.join(photos, 'sub'), { recursive: true });
  const img = (w, h) => sharp({ create: { width: w, height: h, channels: 3, background: '#888' } })
    .composite([{ input: Buffer.from(`<svg width="${w}" height="${h}"><rect width="${w / 2}" height="${h}" fill="#123"/><circle cx="${w * .7}" cy="${h / 2}" r="${h / 4}" fill="#f80"/></svg>`) }]);
  const a = path.join(photos, 'IMG_20231201_123456.jpg');
  await img(400, 300).jpeg({ quality: 95 }).toFile(a);
  fs.copyFileSync(a, path.join(photos, 'sub', 'copy.jpg')); // exact duplicate
  await img(200, 150).jpeg({ quality: 60 }).toFile(path.join(photos, 'small.jpg')); // similar
  await exiftool.write(path.join(photos, 'small.jpg'), { AllDates: '2020:01:02 03:04:05' }, { writeArgs: ['-overwrite_original'] });
  const before = fs.readFileSync(a);
  const noName = path.join(photos, 'noname.png');
  await img(300, 100).png().toFile(noName);
  const old = new Date(2015, 5, 1, 10, 0, 0);
  fs.utimesSync(noName, old, old); // modified earlier than created, like a copied file

  const r = await core.scan({ roots: [photos], exclude: [work, sorted], rules: ['meta', 'resolution', 'folder', 'oldest'], useMtime: true });
  assert.strictEqual(r.files.length, 4);
  const np = r.proposals.find(p => p.id === r.files.find(f => f.path === noName).id);
  assert.deepStrictEqual([np.date, np.source], ['2015:06:01 10:00:00', '파일 수정 시각']);
  const byPath = p => r.files.find(f => f.path === p);
  const exact = r.groups.find(g => g.type === 'exact');
  assert.ok(exact && exact.members.length === 2);
  const similar = r.groups.find(g => g.type === 'similar');
  assert.ok(similar, 'resized copy should be found as similar');
  assert.strictEqual(similar.keep, byPath(path.join(photos, 'small.jpg')).id, 'the one with metadata wins');
  const prop = r.proposals.find(p => p.id === byPath(a).id);
  assert.strictEqual(prop.date, '2023:12:01 12:34:56');

  const dup = r.files.find(f => f.id === exact.members.find(id => id !== exact.keep)).path;
  const kept = r.files.find(f => f.id === exact.keep).path;
  const res = await actions.apply({
    roots: [photos], workDir: work, removes: [dup], metaWrites: [{ path: kept, date: '2023:12:01 12:34:56' }],
    organize: { targetDir: sorted, pattern: '{yyyy}{mm}{dd}_{name}', files: [{ path: kept, date: '2023:12:01 12:34:56' }, { path: noName, date: '2015:06:01 10:00:00' }] },
  });
  assert.deepStrictEqual(res.errors, []);
  assert.ok(!fs.existsSync(dup) && !fs.existsSync(kept));
  const moved = path.join(sorted, '2023', '12', actions.renderName('{yyyy}{mm}{dd}_{name}', new Date(2023, 11, 1), kept));
  assert.ok(fs.existsSync(path.join(sorted, '2015', '06', '20150601_noname.png')));
  assert.ok(fs.existsSync(moved));
  const t = await exiftool.read(moved);
  assert.strictEqual(dates.toExif(t.DateTimeOriginal.toDate()), '2023:12:01 12:34:56');

  const u = await actions.undo(res.logFile);
  assert.deepStrictEqual(u.errors, []);
  assert.ok(fs.existsSync(dup) && fs.existsSync(kept) && fs.existsSync(noName));
  assert.ok(fs.readFileSync(kept).equals(before), 'original bytes restored');
  assert.deepStrictEqual(actions.listLogs(work), []);
  fs.rmSync(root, { recursive: true, force: true });
});

test('server: a large plan with Korean paths survives chunked upload; unscanned files are skipped', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'po-srv-'));
  const root = path.join(dir, '사진'), work = path.join(dir, 'work');
  fs.mkdirSync(root);
  const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#888' } }).png().toBuffer();
  for (let i = 0; i < 300; i++) fs.writeFileSync(path.join(root, `가나다라마바사아자차카타파하_${i}.png`), png);
  const srv = require('child_process').spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: '5181', NO_BROWSER: '1' } });
  try {
    await new Promise(r => srv.stdout.once('data', r));
    const token = (await (await fetch('http://127.0.0.1:5181/')).text()).match(/[0-9a-f]{32}/)[0];
    const api = async (p, data) => (await fetch('http://127.0.0.1:5181' + p, { method: 'POST', headers: { 'x-token': token }, body: JSON.stringify(data) })).json();
    const paths = (await api('/api/scan', { roots: [root], workDir: work, similar: false })).files.map(f => f.path);
    // ~700 KB of paths arrives in many chunks; dated-less organize entries are no-ops
    const filler = Array(20).fill(paths.map(p => ({ path: p, date: null }))).flat();
    const r = await api('/api/apply', { roots: [root], workDir: work, removes: [paths[0], path.join(root, '검사안한파일.png')], organize: { targetDir: '', pattern: '', files: filler } });
    assert.deepStrictEqual(r.errors, []);
    assert.strictEqual(r.skipped, 1);
    assert.ok(!fs.existsSync(paths[0]), 'the scanned duplicate was moved');
  } finally { srv.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
});
