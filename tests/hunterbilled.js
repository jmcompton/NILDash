'use strict';
// ── COUNT ONLY WHAT HUNTER BILLS (Dec 18 2026) ────────────────────────────────
// Tonight's allowance counted every lookup; Hunter bills a Domain Search only
// when it returns an email and a verification only when it has a verdict.
// Dec 18: 966 counted, at most 787 billed, the night stopped after 32 minutes.
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('hunterbilledtest', { schema: true });
process.env.HUNTER_API_KEY = 'test-key';
process.env.HUNTER_PACE_ON = '1';
delete process.env.MILLIONVERIFIER_API_KEY;
require('./helpers/offlineDns').install();
const TEST_INIT_WAIT_MS = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 6000;

let OUT = [], F = 0, T = 0;
const ok = (n, c, g) => { T++; if (c) OUT.push('PASS ' + n); else { F++; OUT.push('FAIL ' + n + (g !== undefined ? '  got=' + JSON.stringify(g).slice(0, 400) : '')); } };
const reply = (data, status = 200) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => data, text: async () => JSON.stringify(data) });

(async () => {
  await new Promise((r) => setTimeout(r, TEST_INIT_WAIT_MS));
  const store = require(REPO + 'server/store.js');
  const P = store.pool;
  const HP = require(REPO + 'server/services/hunterPace.js');
  const H = require(REPO + 'server/services/hunterLookup.js');
  const acct = reply({ data: { plan_name: 'Growth', reset_date: '2026-11-01', requests: { credits: { used: 1000, available: 2000 } } } });
  const n = await HP.beginNight(P, { runDate: '2026-10-30', fetchImpl: acct, check: false });
  ok('a night with an allowance', n && n.plan.pools[0].allowance > 10, n && n.plan);

  await H.findDomainEmails('nobody-here.com', { people: true, fetchImpl: reply({ data: { emails: [], pattern: null } }) });
  ok('a Domain Search that found nothing is not counted (Hunter did not bill it)', HP.night().spent.search === 0, HP.night().spent);
  await H.findDomainEmails('somebody-here.com', { people: true, fetchImpl: reply({ data: { emails: [{ value: 'dana@somebody-here.com', type: 'personal', confidence: 95, first_name: 'Dana', last_name: 'Reed', position: 'Owner' }] } }) });
  ok('a Domain Search that returned an email is counted', HP.night().spent.search === 1, HP.night().spent);
  await H.findDomainEmails('broken-here.com', { people: true, fetchImpl: reply({ errors: [{ details: 'boom' }] }, 500) });
  ok('a Domain Search Hunter refused is not counted', HP.night().spent.search === 1, HP.night().spent);

  await H.verifyEmail('a@unknown-mail.com', { hunterOnly: true, fetchImpl: reply({ data: { status: 'unknown', result: 'risky' } }) });
  ok('a verification with status unknown is not counted', HP.night().spent.verify === 0, HP.night().spent);
  await H.verifyEmail('b@good-mail.com', { hunterOnly: true, fetchImpl: reply({ data: { status: 'valid', result: 'deliverable' } }) });
  ok('a verification with a verdict is counted', HP.night().spent.verify === 1, HP.night().spent);
  await H.verifyEmail('c@slow-mail.com', { hunterOnly: true, fetchImpl: reply({ data: {} }, 202) });
  ok('a verification still running (202) is not counted', HP.night().spent.verify === 1, HP.night().spent);

  // A restart recounts from the records: a NONE row is not a billed search.
  await HP.endNight(P, { check: false });
  HP._reset();
  const again = await HP.beginNight(P, { runDate: '2026-10-30', fetchImpl: async () => { throw new Error('must not be read again'); } });
  ok('a restart counts only billed searches from the records', again && again.spent.search === 1, again && again.spent);
  ok('the unbilled calls are tallied', H._unbilledCount.search === 2 && H._unbilledCount.verify === 2, H._unbilledCount);

  // The morning check: our count against Hunter's balance.
  await HP.endNight(P, { check: false });
  const m = await HP.morningLines(P, '2026-10-30', { fetchImpl: acct });
  ok('the morning email sets our count beside what Hunter billed', m && m.countCheck && m.lines.some((l) => /^Count check:/.test(l)), m && m.lines);
  ok('  and a count far above the bill is a loud line', m && m.warn && m.lines.some((l) => /COUNT IS \d+% ABOVE WHAT HUNTER BILLED/.test(l)), m && m.lines);
  const fair = reply({ data: { plan_name: 'Growth', reset_date: '2026-11-01', requests: { credits: { used: 1001.5, available: 2000 } } } });
  const m2 = await HP.morningLines(P, '2026-10-30', { fetchImpl: fair });
  ok('  a count that matches the bill is quiet', m2 && !m2.lines.some((l) => /ABOVE WHAT HUNTER BILLED/.test(l)), m2 && m2.lines);
  console.log(OUT.join('\n'));
  console.log(`\n${T - F}/${T} passed`);
  process.exit(F ? 1 : 0);
})().catch((e) => { console.error('THREW', e); process.exit(1); });
