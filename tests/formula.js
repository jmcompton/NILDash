'use strict';
// ── THE CUSTOMER-FIRST FORMULA (Dec 17 2026) ──────────────────────────────────
//   - 3 local + 2 brand for every tier but creator;
//   - the athlete's numbers as one plain line in the pitch, no link;
//   - what replies teach every agency: no ambassadors (90 days), corporate
//     decides (180 days), keyed by the business's domain;
//   - the reply reader counts "happy to explore" as interested.
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('formulatest', { schema: true });
require('./helpers/offlineDns').install();

const fs = require('fs');
const { Pool } = require('pg');
const DM = require(REPO + 'server/services/dealMix.js');
const PW = require(REPO + 'server/services/pitchWriter.js');
const BD = require(REPO + 'server/services/brandDeclines.js');
const RA = require(REPO + 'server/services/replyAutopilot.js');

let OUT = [], F = 0, T = 0;
const ok = (n, c, g) => { T++; if (c) OUT.push('PASS ' + n); else { F++; OUT.push('FAIL ' + n + (g !== undefined ? '  got=' + JSON.stringify(g).slice(0, 700) : '')); } };

(async () => {
  // ── 1. THE MIX ─────────────────────────────────────────────────────────────
  for (const t of ['local_star', 'rising', 'regional', 'national', 'pro', 'local_named', 'local_only']) {
    const m = DM.mixFor(t);
    ok(`${t}: 3 local + 2 brand`, m.local === 3 && m.social + m.national === 2, m);
  }
  ok('creator stays all brand', DM.mixFor('creator').local === 0);

  // ── 2. THE NUMBERS LINE ────────────────────────────────────────────────────
  const cam = { name: 'Cam Ward', instagram: 4200, tiktok: 1100 };
  ok('both numbers', PW.numbersLine(cam) === 'Cam has 4,200 followers on Instagram and 1,100 on TikTok.', PW.numbersLine(cam));
  ok('a verified Instagram count wins', /5,000 followers on Instagram/.test(PW.numbersLine({ ...cam, igVerified: { followers: 5000 } })));
  ok('tiny numbers are left out', PW.numbersLine({ name: 'Cam', instagram: 120, tiktok: 40 }) === '');
  const msg = 'Hi Dana,\n\nCam plays for Baylor and grew up in Waco.\n\nWould you be open to a quick call?\n\nZane';
  const got = PW.withNumbersLine(msg, cam);
  ok('placed after the pitch paragraph, before the question', got === 'Hi Dana,\n\nCam plays for Baylor and grew up in Waco. Cam has 4,200 followers on Instagram and 1,100 on TikTok.\n\nWould you be open to a quick call?\n\nZane', got);
  ok('no link anywhere', !/https?:|www\./.test(got));
  ok('a pitch that already gives followers is left alone', PW.withNumbersLine('Hi,\n\nCam has 9k followers.\n\nOpen to a call?', cam) === 'Hi,\n\nCam has 9k followers.\n\nOpen to a call?');
  ok('no numbers, no change', PW.withNumbersLine(msg, { name: 'Cam' }) === msg);

  // ── 3. WHAT REPLIES TEACH ──────────────────────────────────────────────────
  const pool = new Pool();
  ok('domain: an office of a big company is the company', BD.domainOf('jane@advisor.morganstanley.com') === 'morganstanley.com');
  ok('domain: free mail is never a key', BD.domainOf('owner@gmail.com') === null);
  ok('domain: from a website', BD.domainOf('https://www.2undr.com/pages/x') === '2undr.com');
  await BD.record(pool, { kind: 'no-program', brand: '2UNDR', email: 'vp@2undr.com', why: 'not taking new ambassadors', agentId: 'a1', logId: 'l1' });
  await BD.record(pool, { kind: 'corporate', brand: 'The CFWM Group at Morgan Stanley', email: 'x@morganstanley.com', why: 'corporate decides', agentId: 'a2', logId: 'l2' });
  ok('no ambassadors: blocked for every agency, by domain', /not taking new ambassadors/.test(await BD.blocks(pool, { brand_name: '2UNDR Inc', website: 'https://2undr.com' }) || ''));
  ok('  and by name', !!(await BD.blocks(pool, { brand_name: '2UNDR' })));
  ok('corporate decides: another local office of the same company is blocked', /corporate decides/.test(await BD.blocks(pool, { brand_name: 'Smith Wealth at Morgan Stanley', website: 'https://advisor.morganstanley.com/smith' }) || ''));
  ok('  a local business is not', (await BD.blocks(pool, { brand_name: 'Waco Cafe', website: 'https://wacocafe.com' })) === null);
  await pool.query(`UPDATE brand_declines SET at = NOW() - INTERVAL '91 days' WHERE kind = 'no-program'`); BD._reset();
  ok('no ambassadors expires after 90 days', (await BD.blocks(pool, { brand_name: '2UNDR', website: '2undr.com' })) === null);
  ok('corporate lasts longer', !!(await BD.blocks(pool, { brand_name: 'x', website: 'morganstanley.com' })));

  // ── 4. THE READER ──────────────────────────────────────────────────────────
  const p = RA.promptFor({ athlete: 'Cam', brand: 'Paleo Valley', agentFirst: 'Zane', pitch: 'x', reply: 'Happy to explore' });
  ok('"happy to explore" is taught as interested', /"Happy to explore"[^\n]*interested|All of these are interested/.test(p));
  ok('the reader returns the two lessons', RA.parse('{"intent":"not_interested","summary":"s","no_program":true,"corporate_decides":false,"draft":"d"}').noProgram === true
    && RA.parse('{"intent":"not_interested","corporate_decides":true}').corporateDecides === true && RA.parse('{"intent":"interested"}').noProgram === false);
  const RAsrc = fs.readFileSync(REPO + 'server/services/replyAutopilot.js', 'utf8');
  ok('a lesson is recorded from the reply', /brandDeclines'\)\)\.record\(pool/.test(RAsrc));
  const J = fs.readFileSync(REPO + 'server/jobs/outreachQueue.js', 'utf8');
  ok('the fill skips a declined brand before any lookup', /brandDeclines'\)\.blocks\(pool, cand\)/.test(J));
  ok('hometown businesses go on the slate early', /hometown business\(es\) on the slate/.test(J));
  ok('the night finds first: a brand seat goes to the library early only when BRAND_LIBRARY_FIRST is on', /LIBRARY_FIRST\(\) && _mix && name === 'national' && mixSeats\(\)\.national > 0\) got = await libraryFallback\(\{ early: true \}\)/.test(J) && /const LIBRARY_FIRST = \(\) => \/\^\(1\|true\|on\|yes\)\$\/i\.test\(String\(process\.env\.BRAND_LIBRARY_FIRST \|\| ''\)/.test(J) && /return libraryFallback\(\);/.test(J));

  // ── 5. THE WEBSITE NAMES THE OWNER, HUNTER'S EMAIL FINDER FINDS THEM ─────
  const HF = require(REPO + 'server/services/hunterFirst.js');
  const calls = { finder: [], domain: 0 };
  const site = { people: [{ name: 'Dana Reed', title: 'Owner', sourceUrl: 'https://wacocafe.com/about' }], personalEmail: null, roleEmail: 'info@wacocafe.com' };
  const deps = (finder) => ({ siteRead: async () => site, findEmail: async (f, l, d) => { calls.finder.push(`${f} ${l} @ ${d}`); return finder; },
    peopleSearch: async () => { calls.domain++; return { emails: [], pattern: null }; }, titleOk: () => true });
  const r1 = await HF.classify({ brand: 'Waco Cafe', website: 'https://wacocafe.com' }, deps({ email: 'dana@wacocafe.com', score: 91, hunterStatus: 'valid' }));
  ok('site names the owner: Hunter Email Finder asked by name, a hit', r1.result === 'hit' && r1.from === 'website-finder' && r1.person.email === 'dana@wacocafe.com' && calls.finder[0] === 'Dana Reed @ wacocafe.com', r1);
  ok('  no Domain Search spent', calls.domain === 0);
  ok('  the name is greetable (from the site)', r1.person.sources.includes('website'));
  calls.finder.length = 0;
  const r2 = await HF.classify({ brand: 'Waco Cafe', website: 'https://wacocafe.com' }, deps({ email: null }));
  ok('finder finds nothing: Domain Search next, then empty', r2.result === 'empty' && calls.finder.length === 1 && calls.domain === 1, r2);
  const r3 = await HF.classify({ brand: 'Waco Cafe', website: 'https://wacocafe.com' }, deps({ email: 'dana@wacocafe.com', score: 40 }));
  ok('a low Hunter score is not a hit', r3.result !== 'hit', r3);
  const r4 = await HF.classify({ brand: 'Waco Cafe', website: 'https://wacocafe.com' }, deps({ email: null, budget: true }));
  ok('Hunter over budget: stop asking the finder', r4.result !== 'hit');

  // ── 6. DEAD ENDS FOR 90 DAYS ───────────────────────────────────────────────
  const DE = require(REPO + 'server/services/deadEnds.js');
  ok('dead end keyed by domain', DE.keyOf({ brand: 'X', website: 'https://www.joespizza.com/menu' }) === 'd:joespizza.com');
  ok('  by name and town without a site', DE.keyOf({ brand: "Joe's Pizza", website: 'https://facebook.com/joes', region: 'Waco, TX' }) === 'n:joe s pizza|waco tx');
  await DE.record(pool, { brand: 'Joe', website: 'joespizza.com' }, 'nobody');
  ok('a recorded dead end is skipped', /dead end since/.test(await DE.check(pool, { brand: 'Joe', website: 'https://joespizza.com' }) || ''));
  await pool.query(`UPDATE business_dead_ends SET at = NOW() - INTERVAL '91 days'`);
  ok('  and tried again after 90 days', (await DE.check(pool, { brand: 'Joe', website: 'joespizza.com' })) === null);
  ok('the fill checks and records dead ends', /deadEnds'\)\.check\(pool, _deKey\)/.test(J) && (J.match(/deadEnds'\)\.record\(pool, _deKey/g) || []).length === 2);

  await pool.end();
  console.log(OUT.join('\n'));
  console.log(`\n${T - F}/${T} passed`);
  process.exit(F ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
