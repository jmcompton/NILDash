'use strict';
// ── A SCHOOL'S COLORS, FOR ITS ATHLETES' MEDIA KITS (Dec 21 2026) ───────────
//
// JohnMark: "i just hit school colors and the colors did not change to fit the
// school colors." The builder knew 33 schools; every other athlete's kit fell
// back to NILDash's dark and lime, so the switch looked like it did nothing.
// This holds the colors of every Division I program ESPN lists (about 850),
// read once from server/data/schoolColors.json, and matches the way a school
// is written on a profile ("Mercer University", "University of Alabama").
// No match: null, and the builder asks the agent to pick them.

let _index = null;
const norm = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]/g, ' ')
  .replace(/\b(the|university|univ|college|of|at|main campus)\b/g, ' ').replace(/\s+/g, ' ').trim();
// Team names carry a mascot ("Alabama Crimson Tide"): the location is enough.
function index() {
  if (_index) return _index;
  const data = require('../data/schoolColors.json');
  _index = new Map();
  for (const t of data.teams || []) {
    for (const n of t.names || []) {
      const k = norm(n);
      if (k && !_index.has(k)) _index.set(k, t);
    }
  }
  return _index;
}
// Short forms a profile uses for a long official name.
const ALIASES = { 'louisiana state': 'lsu', 'southern california': 'usc', 'texas christian': 'tcu', 'southern methodist': 'smu',
  'brigham young': 'byu', 'central florida': 'ucf', 'nevada las vegas': 'unlv', 'texas el paso': 'utep', 'mississippi': 'ole miss',
  'north carolina state': 'nc state', 'virginia polytechnic institute and state': 'virginia tech', 'georgia institute technology': 'georgia tech',
  'california los angeles': 'ucla', 'massachusetts amherst': 'umass', 'connecticut': 'uconn', 'miami florida': 'miami', 'pittsburgh': 'pittsburgh' };
// -> { primary, secondary } or null
function lookup(school) {
  const idx = index();
  let k = norm(school);
  if (!k) return null;
  k = ALIASES[k] || k;
  const hit = idx.get(k) || null;
  if (!hit) return null;
  return { primary: hit.primary, secondary: hit.secondary || null };
}
module.exports = { lookup, norm, _reset: () => { _index = null; } };
