'use strict';
// The holiday break (services/holidayBreak, Dec 21 2026): no overnight search
// from the Dec 22 run through Jan 3, follow-ups only on Dec 22, automatic
// accounts send nothing Dec 23 to Jan 3, back on Monday Jan 4.
delete process.env.HOLIDAY_BREAK;
const HB = require('../server/services/holidayBreak');
const ND = require('../server/services/noSendDays');
const OQ = require('../server/jobs/outreachQueue');
let n = 0, fail = 0;
const ok = (c, m, g) => { n++; if (c) console.log('  ok  ', m); else { fail++; console.log('  FAIL', m, g === undefined ? '' : JSON.stringify(g)); } };
const at = (iso) => new Date(iso).getTime();   // UTC instants
// Monday Dec 21, 9am Central: still a normal day.
ok(!HB.nightOff('2026-12-21') && !HB.pitchesOff('2026-12-21') && !HB.sendOff('2026-12-21'), 'Dec 21 is a normal day');
// The Dec 22 run (1-5am Central): off.
ok(HB.nightOff('2026-12-22'), 'no overnight search for Dec 22');
ok(!OQ.nightlyWindowOpen(at('2026-12-22T08:00:00Z')), 'the nightly window stays shut at 2am Central Dec 22');
ok(!OQ.topUpWindowOpen(at('2026-12-22T12:00:00Z')), 'no top-up at 6am Central Dec 22');
ok(HB.pitchesOff('2026-12-22') && !HB.sendOff('2026-12-22'), 'Dec 22: follow-ups go, no new pitch');
ok(!ND.holiday('2026-12-22'), 'Dec 22 is a send day');
ok(HB.sendOff('2026-12-23') && ND.holiday('2026-12-23') === 'the holiday break', 'Dec 23: automatic accounts send nothing');
ok(ND.holiday('2026-12-25') === 'Christmas Day', 'Christmas keeps its own name');
ok(HB.sendOff('2027-01-03') && HB.nightOff('2027-01-03'), 'Jan 3 still off');
ok(!HB.nightOff('2027-01-04') && !HB.pitchesOff('2027-01-04') && !HB.sendOff('2027-01-04') && !ND.holiday('2027-01-04'), 'Monday Jan 4: back to normal');
ok(OQ.nightlyWindowOpen(at('2027-01-04T08:00:00Z')), 'the Jan 4 run opens at 2am Central');
process.env.HOLIDAY_BREAK = 'off';
ok(!HB.nightOff('2026-12-22') && !HB.pitchesOff('2026-12-22') && !HB.sendOff('2026-12-28') && !ND.holiday('2026-12-28'), 'HOLIDAY_BREAK=off turns it all off');
delete process.env.HOLIDAY_BREAK;
// The morning send on Dec 22 approves follow-ups and no pitch.
(async () => {
  const AS = require('../server/services/autoSend');
  const src = require('fs').readFileSync(require('path').join(__dirname, '../server/services/autoSend.js'), 'utf8');
  ok(/pitchesOff\(nowMs\)/.test(src) && /follow-ups only before the holiday break/.test(src), 'the morning send skips the pitch pass on a follow-ups-only day');
  const B = require('../server/services/brandRequest');
  ok(!/ceiling|\$/.test(B.plainMessage('X Shadyside', "X Shadyside could not be pitched: tonight's AI ceiling is reached ($2.83 of $2.50).")), 'a saved message with our limits is rewritten before it is shown');
  ok(B.plainMessage('Nike', 'No marketing contact could be found at Nike by name.') === 'No marketing contact could be found at Nike by name.', 'an ordinary saved message is shown as it is');
  console.log('\n' + (n - fail) + '/' + n + ' passed');
  console.log('failures: ' + fail);
  process.exit(fail ? 1 : 0);
})();
