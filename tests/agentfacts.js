'use strict';
// ── WHAT THE ACCOUNT HOLDER TOLD US: THEIR TITLE, AND BRANDS THEY ALREADY WORK WITH
//   node tests/agentfacts.js
// Dec 7 2026: a marketing manager's pitches called him an agent, and a brand an
// agent already worked with was pitched again.
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('agentfactstest', { schema: true });
const WAIT = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 6000;
const fs = require('fs');
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 300) : '')); } };

(async () => {
  await new Promise((r) => setTimeout(r, WAIT));
  const store = require(REPO + 'server/store');
  const P = store.pool;
  const AF = require(REPO + 'server/services/agentFacts');
  const PW = require(REPO + 'server/services/pitchWriter');

  console.log('-- saved and read back --');
  ok('nothing saved is not a fault', (await AF.get(P, 'u-none')).roleTitle === '' && (await AF.get(P, 'u-none')).neverContact.length === 0);
  const s1 = await AF.set(P, 'u1', { roleTitle: '  marketing   manager ', neverContact: 'Dude Wipes\n dude wipes \nLiquid I.V.,  Raising Cane\'s' });
  ok('the title is tidied', s1.roleTitle === 'marketing manager', s1);
  ok('the list is split, tidied and de-duplicated', s1.neverContact.length === 3 && s1.neverContact[0] === 'Dude Wipes', s1.neverContact);
  const g1 = await AF.get(P, 'u1');
  ok('it reads back', g1.roleTitle === 'marketing manager' && g1.neverContact.length === 3, g1);
  await AF.set(P, 'u1', { roleTitle: 'manager' });
  ok('saving one part keeps the other', (await AF.get(P, 'u1')).neverContact.length === 3);
  ok('another account has its own', (await AF.get(P, 'u2')).neverContact.length === 0);

  console.log('-- a brand the account already works with --');
  const f = { roleTitle: 'marketing manager', neverContact: ['Dude Wipes', 'Liquid I.V.', 'AG1'] };
  ok('the same name', AF.neverContactHit(f, 'Dude Wipes') === 'Dude Wipes');
  ok('capitals and a company suffix do not hide it', AF.neverContactHit(f, 'DUDE Wipes, Inc.') === 'Dude Wipes');
  ok('punctuation does not hide it', AF.neverContactHit(f, 'Liquid IV') === 'Liquid I.V.');
  ok('a short name matches only exactly', AF.neverContactHit(f, 'AG1') === 'AG1' && AF.neverContactHit(f, 'AG1 Plumbing') === null);
  ok('a different brand is free', AF.neverContactHit(f, 'Dr. Squatch') === null);
  ok('no list, no hit', AF.neverContactHit({ neverContact: [] }, 'Dude Wipes') === null && AF.neverContactHit(null, 'Dude Wipes') === null);

  console.log('-- nobody who is not an agent is called one --');
  ok('"I am an agent with True Path" is caught', !!AF.agentWordProblem('My name is Jamond and I am an agent with True Path Management.', f));
  ok('"sports agent" is caught', !!AF.agentWordProblem('As his sports agent, I wanted to reach out.', f));
  ok('"marketing manager" passes', AF.agentWordProblem('I am a marketing manager with True Path Management.', f) === null);
  ok('a free agent is the athlete, not the sender', AF.agentWordProblem('He signed as a free agent with the Jets.', f) === null);
  ok('no title on file: nothing is assumed', AF.agentWordProblem('I am an agent with KMM Sports.', { roleTitle: '' }) === null);
  ok('a title that says agent allows it', AF.agentWordProblem('I am an agent with KMM Sports.', { roleTitle: 'NFLPA certified agent' }) === null);
  ok('"agency" is not "agent"', AF.agentWordProblem('I work with 9091 Sports Agency.', f) === null);

  console.log('-- the writer sends such a draft back --');
  const body = 'Hi Sam,\n\nMy name is Jamond and I am an agent with True Path Management. Zavier Scott plays for the Vikings and would fit Theragun well.\n\nWould you be open to a quick call?';
  const probs = PW.framedBodyProblems ? PW.framedBodyProblems(body, { agentFacts: f, athlete: { name: 'Zavier Scott' }, business: { name: 'Theragun' } }, null) : null;
  ok('the lint is reachable', Array.isArray(probs), typeof probs);
  ok('it names the problem', (probs || []).some((p) => /never an agent/.test(p)), probs);
  const probs2 = PW.framedBodyProblems(body, { athlete: { name: 'Zavier Scott' }, business: { name: 'Theragun' } }, null);
  ok('with no facts on file the wording is left alone', !(probs2 || []).some((p) => /never an agent/.test(p)), probs2);

  ok('the plain writer lints it too', PW.lintMessage('Hi Sam,\n\nI am a sports agent for Zavier Scott.\n\nJamond', { agentFacts: f }).problems.some((p) => /never an agent/.test(p)));
  ok('the writer is told before it writes', /senderTitleLine\(ctx\)/.test(fs.readFileSync(REPO + 'server/services/pitchWriter.js', 'utf8')));

  console.log('-- wired in --');
  const q = fs.readFileSync(REPO + 'server/jobs/outreachQueue.js', 'utf8');
  ok('the night skips a never-contact brand before any research (both loops)', (q.match(/AF\.neverContactHit\(_facts, cand\.brand_name\)/g) || []).length === 2);
  ok('the picker is told to avoid them', /_triedAll = async[^\n]*_facts\.neverContact/.test(q));
  ok('the writer is given the facts (both writes)', (q.match(/agentFacts: _facts,/g) || []).length === 2);
  const ix = fs.readFileSync(REPO + 'server/index.js', 'utf8');
  ok('routes to read and save', /app\.get\('\/api\/agent\/settings\/facts'/.test(ix) && /app\.post\('\/api\/agent\/settings\/facts'/.test(ix));
  ok('a script that says agent is refused for a non-agent', /agentWordProblem\(\(req\.body \|\| \{\}\)\.script/.test(ix));
  ok('the name on an account can be corrected', /app\.post\('\/api\/admin\/set-name'/.test(ix));
  const h = fs.readFileSync(REPO + 'public/index.html', 'utf8');
  ok('Settings asks for both', /id="facts-title"/.test(h) && /id="facts-never"/.test(h) && /setTimeout\(loadFacts, 60\)/.test(h));
  ok('a rewrite of waiting drafts follows the title too', /agentFacts: await require\('\.\/agentFacts'\)\.get/.test(fs.readFileSync(REPO + 'server/services/scriptRewrite.js', 'utf8')));

  console.log(`\n${N - F} of ${N} passed`);
  await P.end().catch(() => {});
  process.exit(F ? 1 : 0);
})();
