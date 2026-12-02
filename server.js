// Local GUI: a small HTTP server on 127.0.0.1 that the browser talks to.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, exec } = require('child_process');
const sharp = require('sharp');
const { exiftool } = require('exiftool-vendored');
const core = require('./lib/core');
const actions = require('./lib/actions');

const PORT = Number(process.env.PORT) || 5178;
// Every API call must echo this token; a random web page can't read it, so it can't drive the API.
const TOKEN = crypto.randomBytes(16).toString('hex');
const job = { phase: '', done: 0, total: 0, running: false };
let lastScan = null;
let known = new Set(); // paths the UI may request thumbnails for

const progress = (phase, done, total) => Object.assign(job, { phase, done, total });

function pickFolder() {
  const ps = 'Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; ' +
    '$d.ShowNewFolderButton = $true; if ($d.ShowDialog((New-Object System.Windows.Forms.Form -Property @{TopMost=$true})) -eq "OK") { [Console]::OutputEncoding = [Text.Encoding]::UTF8; $d.SelectedPath }';
  return new Promise(res => execFile('powershell', ['-NoProfile', '-STA', '-Command', ps], { encoding: 'utf8' },
    (err, out) => res(err ? '' : out.trim())));
}

const body = req => new Promise((res, rej) => {
  // decode as one stream: turning each chunk into text on its own breaks a Korean character split between chunks
  req.setEncoding('utf8');
  let s = ''; req.on('data', d => (s += d)).on('end', () => { try { res(s ? JSON.parse(s) : {}); } catch (e) { rej(e); } });
});
const send = (res, code, data, type = 'application/json') => {
  res.writeHead(code, { 'Content-Type': type + (type.startsWith('text') || type === 'application/json' ? '; charset=utf-8' : '') });
  res.end(type === 'application/json' ? JSON.stringify(data) : data);
};

async function runJob(res, fn) {
  if (job.running) return send(res, 409, { error: '다른 작업이 진행 중이에요' });
  job.running = true;
  try { send(res, 200, await fn()); } catch (e) { send(res, 500, { error: e.message }); } finally { job.running = false; }
}

const routes = {
  'GET /api/progress': async (req, res) => send(res, 200, job),
  'POST /api/pick-folder': async (req, res) => send(res, 200, { path: await pickFolder() }),
  'POST /api/scan': async (req, res) => {
    const opts = await body(req);
    if (!opts.roots?.length) return send(res, 400, { error: '검사할 폴더를 추가해 주세요' });
    for (const r of opts.roots) if (!fs.existsSync(r)) return send(res, 400, { error: '폴더가 없어요: ' + r });
    await runJob(res, async () => {
      lastScan = await core.scan({ ...opts, exclude: [opts.workDir, opts.organize?.targetDir].filter(Boolean) }, progress);
      // add, don't replace: a tab still showing an earlier scan (another tab rescanned) must be able to apply
      for (const f of lastScan.files) known.add(f.path);
      return lastScan;
    });
  },
  'POST /api/apply': async (req, res) => {
    const plan = await body(req);
    // only act on files a scan in this session found; skip the rest and report how many
    const skipped = new Set();
    const ok = p => known.has(p) || (skipped.add(p), false);
    plan.removes = (plan.removes || []).filter(ok);
    plan.metaWrites = (plan.metaWrites || []).filter(m => ok(m.path));
    plan.renames = (plan.renames || []).filter(m => ok(m.path));
    if (plan.organize) plan.organize.files = (plan.organize.files || []).filter(f => ok(f.path));
    await runJob(res, async () => ({ ...await actions.apply(plan, progress), skipped: skipped.size }));
  },
  'POST /api/logs': async (req, res) => send(res, 200, actions.listLogs((await body(req)).workDir)),
  'POST /api/undo': async (req, res) => {
    const { logFile, workDir } = await body(req);
    if (!actions.listLogs(workDir).includes(logFile)) return send(res, 400, { error: '기록 파일을 찾을 수 없어요' });
    await runJob(res, () => actions.undo(logFile));
  },
};

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/') {
      const html = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8').replace('__TOKEN__', TOKEN);
      return send(res, 200, html, 'text/html');
    }
    if (url.pathname === '/api/thumb') {
      if (url.searchParams.get('t') !== TOKEN) return send(res, 403, { error: 'forbidden' });
      const p = url.searchParams.get('p');
      if (!known.has(p) || core.kindOf(p) !== 'image') return send(res, 404, { error: 'no thumb' });
      try {
        const buf = await sharp(p, { failOn: 'none' }).rotate().resize(200, 200, { fit: 'inside' }).jpeg({ quality: 70 }).toBuffer();
        return send(res, 200, buf, 'image/jpeg');
      } catch { return send(res, 404, { error: 'no thumb' }); }
    }
    const route = routes[`${req.method} ${url.pathname}`];
    if (!route) return send(res, 404, { error: 'not found' });
    if (req.headers['x-token'] !== TOKEN) return send(res, 403, { error: 'forbidden' });
    await route(req, res);
  } catch (e) { send(res, 500, { error: e.message }); }
}).listen(PORT, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${PORT}/`;
  console.log(`사진 정리 도구: ${url}  (이 창을 닫으면 종료돼요)`);
  if (!process.env.NO_BROWSER) exec(`start "" "${url}"`);
});

process.on('SIGINT', () => exiftool.end().finally(() => process.exit(0)));
