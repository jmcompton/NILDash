'use strict';
// Pitch a brand: run the asks that failed on our side again (?apply=1 to run).
module.exports = { name: 'brand-ask-rerun', file: 'scripts/brand-ask-rerun.js', args: (q) => [...(q.apply ? ['--apply'] : []), ...(q.agent ? ['--agent', String(q.agent).replace(/[^A-Za-z .'-]/g, '').slice(0, 40)] : [])] };
