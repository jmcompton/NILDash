'use strict';
// Admin script descriptor (services/adminScripts): GET /api/admin/scripts/hunter-night
// Where the night's Hunter credits went: billed and unbilled searches,
// verifications by source and verdict, checks per business, cards placed.
// Read-only.  /api/admin/scripts/hunter-night?text=1[&hours=N]
const def = { file: 'scripts/hunter-night.js', args: (q) => ['--hours', String(Math.max(1, Math.min(72, parseInt(q.hours, 10) || 15)))] };

module.exports = { name: 'hunter-night', file: def.file, args: def.args };
