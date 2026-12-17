'use strict';
// RESCUE THE PITCHES WRITTEN WHILE THE WRITER WAS DOWN (services/rescueWriterless).
// DRY RUN unless --apply.
//   node scripts/rescue-writerless.js [--apply] [--agent <id>]
//   /api/admin/scripts/rescue-writerless?text=1[&apply=1][&agent=<id>]
const path = require('path');
const ROOT = path.join(__dirname, '..') + path.sep;
const store = require(ROOT + 'server/store.js');
const INIT_WAIT_MS = parseInt(process.env.INIT_WAIT_MS, 10) || 8000;
async function main() {
  await new Promise((r) => setTimeout(r, INIT_WAIT_MS));
  const RW = require(ROOT + 'server/services/rescueWriterless.js');
  const i = process.argv.indexOf('--agent');
  const agentId = i > -1 ? String(process.argv[i + 1] || '').trim() || null : null;
  const apply = process.argv.includes('--apply');
  const r = await RW.run(store.pool, { apply, agentId });
  console.log(RW.format(r, apply));
  process.exit(0);
}
main().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
