'use strict';
// A session signed in as a team member's own row is moved onto the owner.
const assert = require('assert');
const TS = require('../server/services/teamSeats');
const users = {
  owner: { id: 'owner', role: 'agent', name: 'Owner' },
  mem: { id: 'mem', role: 'team_member', team_owner_id: 'owner', team_removed_at: null },
  gone: { id: 'gone', role: 'team_member', team_owner_id: 'owner', team_removed_at: new Date() },
  agent: { id: 'agent', role: 'agent' },
};
const pool = { query: async (sql, args) => ({ rows: users[args[0]] ? [users[args[0]]] : [] }) };
let pass = 0, fail = 0;
const t = async (n, fn) => { try { await fn(); pass++; console.log('ok  ', n); } catch (e) { fail++; console.log('FAIL', n, e.message); } };
(async () => {
  await t('a member session goes to the owner', async () => { const v = await TS.ownerForSessionUser(pool, 'mem'); assert.deepStrictEqual([v.member, v.ownerId, v.role], [true, 'owner', 'agent']); });
  await t('a removed member gets no account', async () => { const v = await TS.ownerForSessionUser(pool, 'gone'); assert.strictEqual(v.member, true); assert.strictEqual(v.ownerId, null); });
  await t('an ordinary agent is left alone', async () => { const v = await TS.ownerForSessionUser(pool, 'agent'); assert.strictEqual(v.member, false); });
  console.log(`\n${pass} passed, ${fail} failures`); process.exit(fail ? 1 : 0);
})();
