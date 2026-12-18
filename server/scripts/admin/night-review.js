'use strict';
// Admin script descriptor (services/adminScripts): GET /api/admin/scripts/night-review
// The morning review as a dry run: who is under five, why, and the fix it
// would make. Read-only.  /api/admin/scripts/night-review?text=1[&date=YYYY-MM-DD]
const def = { file: 'scripts/night-review.js', args: (q) => (/^\d{4}-\d{2}-\d{2}$/.test(String(q.date || '')) ? ['--date', String(q.date)] : []) };

module.exports = { name: 'night-review', file: def.file, args: def.args };
