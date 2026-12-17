'use strict';
// Admin script descriptor (services/adminScripts): GET /api/admin/scripts/rescue-writerless
// Pitches the morning skipped because they were written by the backup
// template (the writer was down) are written again and queued. DRY RUN unless apply=1.
//   /api/admin/scripts/rescue-writerless?text=1[&apply=1][&agent=<id>]
const def = {
  file: 'scripts/rescue-writerless.js',
  args: (q) => [...(q.apply === '1' ? ['--apply'] : []),
    ...(q.agent ? ['--agent', String(q.agent).replace(/[^a-z0-9@._+-]/gi, '').slice(0, 120)] : [])],
};
module.exports = { name: 'rescue-writerless', file: def.file, args: def.args };
