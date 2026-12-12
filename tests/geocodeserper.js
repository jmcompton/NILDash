'use strict';
// No network, no database: Serper and Google are both fixtures.
//
//   node tests/geocodeserper.js
//
// ── A CITY SERPER CANNOT PLACE STILL GETS A CENTRE FROM GOOGLE ─────────────
// The 2026-12-11 alert: "Kansas City, MO", "Washington, D.C." and "Rancho
// Santa Fe, CA" failed every pool build with geocode_failed. Serper's Maps
// search lists businesses, so a bare city comes back as an empty, successful
// answer, and _post never asked Google. geocodeSchool now asks Google once
// when Serper answered with no location.
const path = require('path');
const REPO = path.join(__dirname, '..') + path.sep;
process.env.SERPER_API_KEY = 'serper-test';
delete process.env.PLACES_PROVIDER;
const PM = require(REPO + 'server/services/placesMarket.js');

let OUT = [], F = 0;
const ok = (n, c, g) => { if (c) OUT.push('PASS ' + n); else { F++; OUT.push('FAIL ' + n + (g !== undefined ? '  got=' + JSON.stringify(g).slice(0, 300) : '')); } };
const res = (status, body) => ({ ok: status < 300, status, json: async () => body });
const KC = { latitude: 39.0997, longitude: -94.5786 };

(async () => {
  // Serper answers 200 with no places; Google knows the city.
  let serperCalls = 0, googleCalls = 0;
  const serperEmpty = async () => { serperCalls++; return res(200, { places: [] }); };
  const google = async (url, init) => { googleCalls++; return res(200, { places: [{ id: 'kc', location: KC }] }); };
  const r = await PM.geocodeSchool('Kansas City, MO ' + Date.now(), 'k', { serperFetch: serperEmpty, fetch: google });
  ok('Serper empty: Google is asked once', serperCalls === 1 && googleCalls === 1, { serperCalls, googleCalls });
  ok('Serper empty: the city gets Google\'s centre', r.coords && r.coords.lat === KC.latitude && r.coords.lng === KC.longitude, r);
  ok('Serper empty: both calls are counted', r.calls === 2, r);

  // Serper finds the campus: Google is never asked.
  googleCalls = 0;
  const serperHit = async () => res(200, { places: [{ title: 'Cypress College', latitude: 33.8285, longitude: -118.0247 }] });
  const r2 = await PM.geocodeSchool('Cypress College ' + Date.now(), 'k', { serperFetch: serperHit, fetch: google });
  ok('Serper hit: no Google call', googleCalls === 0 && r2.calls === 1, { googleCalls, r2 });
  ok('Serper hit: Serper\'s location is used', r2.coords && r2.coords.lat === 33.8285, r2);

  // Neither knows it: still a clear failure, never a made-up centre.
  const googleEmpty = async () => res(200, {});
  const r3 = await PM.geocodeSchool('Nowhere At All ' + Date.now(), 'k', { serperFetch: serperEmpty, fetch: googleEmpty });
  ok('both empty: geocode fails with the same reason as before', !r3.coords && r3.error === 'no result for that query' && r3.calls === 2, r3);

  // Google denied on the fallback: failure carries no coords.
  const googleDenied = async () => res(403, { error: { status: 'PERMISSION_DENIED', message: 'nope' } });
  const r4 = await PM.geocodeSchool('Denied Town ' + Date.now(), 'k', { serperFetch: serperEmpty, fetch: googleDenied });
  ok('Google denied on fallback: no coords', !r4.coords, r4);

  // Google-only callers are never asked twice.
  googleCalls = 0;
  const gEmpty = async () => { googleCalls++; return res(200, {}); };
  await PM.geocodeSchool('Google Only ' + Date.now(), 'k', { googleOnly: true, fetch: gEmpty });
  ok('googleOnly: one call, no retry', googleCalls === 1, googleCalls);

  console.log(OUT.join('\n'));
  console.log('\nfailures: ' + F);
  process.exit(F ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
