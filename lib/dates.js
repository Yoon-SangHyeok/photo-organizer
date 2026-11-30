// Guess a capture date from a file name. Returns { date, source } or null.
// Dates written in names (IMG_20231201_123456) are local time; unix stamps are UTC instants.

const DATE_RE = /(?<!\d)((?:19|20)\d{2})[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])(?:[ _T-]?([01]\d|2[0-3])[-_.:]?([0-5]\d)[-_.:]?([0-5]\d)\d{0,3})?(?!\d)/;
const EPOCH_RE = /(?<!\d)(1\d{12}|1\d{9})(?!\d)/; // 13-digit ms or 10-digit s, 2001..2033

const MIN_YEAR = 1990;

function plausible(d) {
  return !isNaN(d) && d.getFullYear() >= MIN_YEAR && d.getTime() <= Date.now() + 86400000;
}

function fromFilename(name) {
  const base = name.replace(/\.[^.]+$/, '');
  const m = DATE_RE.exec(base);
  if (m) {
    const [, y, mo, d, h = '12', mi = '00', s = '00'] = m; // no time in name -> noon, so a TZ shift never changes the day
    const date = new Date(+y, +mo - 1, +d, +h, +mi, +s);
    // reject rollovers such as Feb 31
    if (date.getMonth() === +mo - 1 && plausible(date)) return { date, source: m[4] ? '파일명(날짜+시간)' : '파일명(날짜)' };
  }
  const e = EPOCH_RE.exec(base);
  if (e) {
    const n = Number(e[1]);
    const date = new Date(e[1].length === 13 ? n : n * 1000);
    if (plausible(date)) return { date, source: '파일명(유닉스 시간)' };
  }
  return null;
}

// "YYYY:MM:DD HH:mm:ss" in this PC's local time, the format EXIF expects
function toExif(date) {
  const p = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}:${p(date.getMonth() + 1)}:${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}

function fromExif(s) {
  const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(s || ''));
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  return plausible(d) ? d : null;
}

module.exports = { fromFilename, toExif, fromExif, plausible };
