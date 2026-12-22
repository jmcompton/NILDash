'use strict';
// Pitch a brand: every ask, how it ended and how long it took (read only).
module.exports = { name: 'brand-ask-report', file: 'scripts/brand-ask-report.js', args: (q) => (q.days ? [String(Math.max(1, Math.min(120, parseInt(q.days, 10) || 30)))] : []) };
