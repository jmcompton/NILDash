'use strict';
// ── NO OUTREACH ON HOLIDAYS (Dec 18 2026) ───────────────────────────────────
// A pitch or follow-up landing on Christmas morning reads as a machine and is
// ignored. Automatic accounts send nothing on these days (Central date):
//   New Year's Day, Memorial Day, July 4, Labor Day, Thanksgiving and the
//   Friday after, Christmas Eve, Christmas Day, New Year's Eve.
// The morning's run does not start (services/autoSend.tick) and anything
// already approved goes back to draft for the next business morning
// (services/closer.releaseDue), in order, as an over-the-limit email does.
// Weekends are already off. NO_SEND_DAYS=2027-03-01,... adds dates;
// NO_SEND_DAYS_ON=off turns the whole thing off.
const ON = () => !/^(0|false|off|no)$/i.test(String(process.env.NO_SEND_DAYS_ON || 'on').trim());
const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
// The nth weekday (0 = Sunday) of a month; n = -1 for the last.
function nthWeekday(y, m, dow, n) {
  if (n > 0) {
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    return 1 + ((dow - first + 7) % 7) + (n - 1) * 7;
  }
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lastDow = new Date(Date.UTC(y, m - 1, lastDay)).getUTCDay();
  return lastDay - ((lastDow - dow + 7) % 7);
}
const _cache = new Map();
function daysOf(y) {
  if (_cache.has(y)) return _cache.get(y);
  const tg = nthWeekday(y, 11, 4, 4);
  const m = new Map([
    [iso(y, 1, 1), "New Year's Day"],
    [iso(y, 5, nthWeekday(y, 5, 1, -1)), 'Memorial Day'],
    [iso(y, 7, 4), 'Independence Day'],
    [iso(y, 9, nthWeekday(y, 9, 1, 1)), 'Labor Day'],
    [iso(y, 11, tg), 'Thanksgiving'],
    [iso(y, 11, tg + 1), 'the day after Thanksgiving'],
    [iso(y, 12, 24), 'Christmas Eve'],
    [iso(y, 12, 25), 'Christmas Day'],
    [iso(y, 12, 31), "New Year's Eve"],
  ]);
  _cache.set(y, m);
  return m;
}
// The Central date for a moment.
function centralDate(now) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(now == null ? new Date() : new Date(now)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
// -> the holiday's name, or null. date: 'YYYY-MM-DD' (Central) or a moment.
function holiday(date) {
  if (!ON()) return null;
  const d = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : centralDate(date);
  const extra = String(process.env.NO_SEND_DAYS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (extra.includes(d)) return 'a day set as no-send';
  // THE HOLIDAY BREAK (services/holidayBreak, Dec 21 2026), after the named days.
  return daysOf(Number(d.slice(0, 4))).get(d) || (require('./holidayBreak').sendOff(d) ? 'the holiday break' : null);
}

module.exports = { ON, holiday, centralDate, daysOf, nthWeekday };
