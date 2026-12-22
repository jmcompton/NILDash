'use strict';
// Pitch a brand: run the asks that failed on our side again (?apply=1 to run).
module.exports = { name: 'brand-ask-rerun', file: 'scripts/brand-ask-rerun.js', args: (q) => (q.apply ? ['--apply'] : []) };
