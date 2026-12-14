'use strict';
// Admin script descriptor (services/adminScripts): GET /api/admin/scripts/hunter-first-replay
// Replays one night's paid contact lookups through "ask Hunter first"
// (services/hunterFirst) and prints before/after: lookups, pitches, cost.
//   /api/admin/scripts/hunter-first-replay?date=YYYY-MM-DD&limit=400
//   /api/admin/scripts/hunter-first-replay?date=YYYY-MM-DD&cacheOnly=1   spends no Hunter credits
const def = {
  file: 'scripts/hunter-first-replay.js',
  args: (q) => {
    const out = [];
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(q.date || ''))) out.push('--date', String(q.date));
    if (q.limit) out.push('--limit', String(Math.max(1, Math.min(2000, parseInt(q.limit, 10) || 400))));
    if (q.cacheOnly) out.push('--cache-only');
    return out;
  },
};

module.exports = { name: 'hunter-first-replay', file: def.file, args: def.args };
