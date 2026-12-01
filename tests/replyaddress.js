'use strict';
// node tests/replyaddress.js
// Every agent who sends gets a reply address, whichever path sends.
let n = 0; const ok = (m, c, d) => { if (!c) { console.error('FAIL', m, d === undefined ? '' : JSON.stringify(d)); process.exit(1); } n++; };
const RC = require('../server/services/replyCapture');
(async () => {
  const users = { a: { name: 'Zane Hampton', email: 'zane@example.com', reply_local_part: null } };
  const taken = new Set(['zane']);
  const pool = { query: async (sql, p) => {
    if (/^SELECT name, email, reply_local_part/.test(sql)) return { rows: users[p[0]] ? [users[p[0]]] : [] };
    if (/^UPDATE users SET reply_local_part/.test(sql)) {
      if (taken.has(p[1])) { const e = new Error('dup'); e.code = '23505'; throw e; }
      if (users[p[0]].reply_local_part) return { rows: [] };
      users[p[0]].reply_local_part = p[1]; taken.add(p[1]); return { rows: [{ reply_local_part: p[1] }] };
    }
    if (/^SELECT reply_local_part/.test(sql)) return { rows: [users[p[0]]] };
    return { rows: [] };
  } };
  const got = await RC.ensureLocalPart(pool, 'a');
  ok('an agent with none is given one, past a taken name', got === 'zaneh' && users.a.reply_local_part === 'zaneh', got);
  ok('asked again, the same one', (await RC.ensureLocalPart(pool, 'a')) === 'zaneh');
  ok('no such agent: none', (await RC.ensureLocalPart(pool, 'nobody')) === null);
  const fs = require('fs'), path = require('path');
  const cr = fs.readFileSync(path.join(__dirname, '../server/jobs/closerRelease.js'), 'utf8');
  ok('the Closer hands one out before it sends', /if \(!full\.replyLocalPart && replyCapture\.ENABLED\) \{\n\s+try \{ full\.replyLocalPart = await replyCapture\.ensureLocalPart\(pool, agentId\); \}/.test(cr));
  const ro = fs.readFileSync(path.join(__dirname, '../server/routes/outreach.js'), 'utf8');
  ok('the manual send path uses the same one', /return replyCapture\.ensureLocalPart\(pool, agentId\);/.test(ro));
  console.log(`replyaddress: ${n} passed`); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
