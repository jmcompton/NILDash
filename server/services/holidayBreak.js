'use strict';
// ── THE HOLIDAY BREAK (Dec 21 2026) ──────────────────────────────────────────
// JohnMark: "tomorrow is the last run for follow-ups. I don't want any new
// business, so it's just going to be follow-ups for all the accounts that need
// follow-ups, whatever's left. We don't need any new pitches." Then nothing
// until the break is over.
//
// Dates are Central, like every other job here.
//   No overnight search    for the run dates FROM_NIGHT .. TO (the 1-5am run
//                          that feeds that morning): nothing is researched,
//                          nothing is bought, no top-up, no market pools, no
//                          department night, and no "short of five" alarm about
//                          a night that was meant not to run.
//   Follow-ups only        on FOLLOW_UPS_ONLY: the automatic morning send sends
//                          the due follow-ups and no new pitch.
//   Nothing sent           on SEND_OFF .. TO: automatic accounts send nothing
//                          (services/noSendDays treats these as no-send days,
//                          so anything approved goes back to draft for the next
//                          business morning). An agent's own approval still sends.
// Back on Monday Jan 4 2027: the 1am run fills that morning and the 9am send
// goes out as usual.
// HOLIDAY_BREAK=off turns all of it off.

const FROM_NIGHT = '2026-12-22';
const FOLLOW_UPS_ONLY = ['2026-12-22'];
const SEND_OFF = '2026-12-23';
const TO = '2027-01-03';
const BACK = '2027-01-04';

const ON = () => !/^(0|false|off|no)$/i.test(String(process.env.HOLIDAY_BREAK || 'on').trim());

function centralDate(now) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(now == null ? new Date() : new Date(now)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
const dateOf = (d) => (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : centralDate(d));

// No overnight search, no top-up, no "short of five" alarms for this date.
function nightOff(d) { if (!ON()) return false; const x = dateOf(d); return x >= FROM_NIGHT && x <= TO; }
// The automatic morning send sends follow-ups only (or nothing, when sendOff).
function pitchesOff(d) { if (!ON()) return false; const x = dateOf(d); return FOLLOW_UPS_ONLY.includes(x) || (x >= SEND_OFF && x <= TO); }
// Automatic accounts send nothing today.
function sendOff(d) { if (!ON()) return false; const x = dateOf(d); return x >= SEND_OFF && x <= TO; }

module.exports = { ON, nightOff, pitchesOff, sendOff, centralDate, FROM_NIGHT, FOLLOW_UPS_ONLY, SEND_OFF, TO, BACK };
