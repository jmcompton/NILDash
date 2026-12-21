'use strict';
// ── THE PROGRAM MEDIA KIT (Dec 21 2026) ──   node tests/kitprogram.js
// The layout JohnMark approved. Every block shows only what we hold, says
// where it came from, and there is no price anywhere. No database: the page
// is rendered in a browser from a fixture.
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const REPO = path.join(__dirname, '..');
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 500) : '')); } };
(async () => {
  let chromium; try { chromium = require(execSync('npm root -g').toString().trim() + '/playwright').chromium; } catch (_) {}
  if (!chromium) { ok('playwright is available to render the kit', false); process.exit(1); }
  const browser = await chromium.launch();
  const html = fs.readFileSync(path.join(REPO, 'public/media-kit.html'), 'utf8');
  const visit = async (kit, query = '') => {
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', (route) => {
      const u = new URL(route.request().url());
      if (u.hostname !== 'nildash.local') return route.fulfill({ status: 204, body: '' });
      if (/^\/api\/media-kit\//.test(u.pathname)) return route.fulfill({ contentType: 'application/json', body: JSON.stringify(kit) });
      if (u.pathname === '/media-kit/maya') return route.fulfill({ contentType: 'text/html', body: html });
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto('http://nildash.local/media-kit/maya' + query);
    await page.waitForTimeout(1200);
    const got = await page.evaluate(() => ({ text: document.body.innerText, program: !!document.getElementById('pk-root'), classic: !!document.getElementById('mk-card'),
      kicks: [...document.querySelectorAll('#pk-root .kick')].map((e) => e.innerText.trim().toUpperCase()), logo: (document.getElementById('pk-agency-logo') || {}).src || null,
      footer: (document.getElementById('mk-powered-link') || {}).getAttribute ? document.getElementById('mk-powered-link').getAttribute('href') : null,
      btn: (document.getElementById('mk-contact-btn') || {}).innerText || null, scripts: document.querySelectorAll('#pk-root script, #pk-root img[onerror]').length,
      sideScroll: document.documentElement.scrollWidth > window.innerWidth + 2, pri: getComputedStyle(document.getElementById('pk-root') || document.body).getPropertyValue('--pri').trim(), acc: getComputedStyle(document.getElementById('pk-root') || document.body).getPropertyValue('--acc').trim(),
      stats: typeof pkStats === 'function' ? [pkStats('54 rec, 812 yds, 7 TD (2024)'), pkStats('2024: 312 rush yards, 4 TDs | 2025: 847 yards, 9 TDs'), pkStats('Great leader, team captain'), pkStats('15.2 ppg, 4.8 apg')] : null }));
    await page.close();
    return { ...got, errors };
  };
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const agency = { hasBrand: true, name: 'apex sports group', logo: PNG, accent: '#797900', contactName: 'Jo Reyes', contactEmail: 'jo@apex.test', contactPhone: '555-0100', showPoweredBy: true };
  const full = { athlete_name: 'Maya Torres', sport: 'Basketball', school: 'Cypress College', position: 'Guard', theme: 'school', primary_color: '#8B0000', secondary_color: '#FFD700',
    class_year: 'Junior', major: 'Business', hometown: 'Macon, GA', bio_line: 'I play for my city.', bio: 'Maya runs a free camp every June.', deliverables: ['Instagram posts', 'In-store appearance'],
    price_mode: 'from', price_low: 500, price_high: 1500, ask_line: 'Looking for a local partner.',
    audience: [{ platform: 'instagram', followers: 12400, handle: 'maya', engagement: 6.2, state: 'verified', fetchedAt: '2026-12-18T12:00:00Z' }, { platform: 'tiktok', followers: 5900, handle: 'mayat', state: 'self-reported' }],
    instagram_detail: { source: 'instagram', asOf: '2026-12-18T12:00:00Z', avgReachPerPost: 3100, avgViewsPerPost: 7400, local: { city: 'Cypress', pct: 41.2 },
      topCities: [{ label: 'Cypress, California', pct: 41.2 }, { label: 'Anaheim, California', pct: 12 }], ages: [{ label: '18-24', pct: 46 }, { label: '25-34', pct: 24 }], gender: [{ label: 'F', pct: 58 }, { label: 'M', pct: 40 }] },
    track_record: { partnerCount: 1, partners: [{ brand: 'Corner Cafe', month: '2026-10', platform: 'Instagram' }], delivered: { total: 3, onTime: 3 } },
    record: { stats: '15.2 ppg, 4.8 apg (2026)', year: 'Junior', hometown: 'Macon, GA', jersey: '4' }, agency };
  const a = await visit(full);
  ok('the kit renders in the program layout with no script error', a.program && !a.classic && !a.errors.length, a.errors);
  ok('  every block we hold data for, in order', ['AT A GLANCE', 'BASKETBALL', 'LOCAL REACH', 'AUDIENCE', 'OFF THE FIELD', 'TRACK RECORD', 'THE OFFER'].every((k, i) => a.kicks[i] === k), a.kicks);
  ok('  the local reach is Instagram\'s own number, with its source and date', /41%/.test(a.text) && /About 5,109 people in Cypress already follow Maya/.test(a.text) && /Source: Maya's connected Instagram, /.test(a.text), a.text.match(/.{0,40}Cypress.{0,60}/g));
  ok('  a connected count says Verified by Instagram with the date; a typed one says Self-reported', /Verified by Instagram, /.test(a.text) && /Self-reported/.test(a.text) && /includes self-reported/i.test(a.text));
  ok('  the season lines are read from the profile and say who entered them', /15\.2/.test(a.text) && /points per game/i.test(a.text) && /2026 SEASON/i.test(a.text) && /As entered on Maya's profile by apex sports group/.test(a.text));
  ok('  NO PRICE ANYWHERE, even when the kit holds one', !/\$/.test(a.text) && !/1,500|packages from/i.test(a.text), a.text.match(/.{0,20}\$.{0,20}/g));
  ok('  the offer and the ask are there', /Instagram posts/.test(a.text) && /Looking for a local partner\./.test(a.text));
  ok('  the track record: the brand and posts delivered, never an amount', /Corner Cafe/.test(a.text) && /POSTS DELIVERED/i.test(a.text));
  ok('  the agency\'s logo is the first mark, its name as typed, and the button names it', a.logo === PNG && /apex sports group/i.test(a.text) && /Contact apex sports group/.test(a.btn), { logo: !!a.logo, btn: a.btn });
  ok('  "Powered by NILDash" once, at the foot, a counted link', (a.text.match(/Powered by NILDash/g) || []).length === 1 && a.footer === '/go/kit-footer/maya', a.footer);
  ok('  the school colour is the ground when it is dark enough to carry white type', a.pri.toLowerCase() === '#8b0000', a.pri);
  ok('  the page does not scroll sideways on a phone', a.sideScroll === false);
  const thin = await visit({ athlete_name: 'Sam Lee', sport: 'Golf', school: 'Mercer University', position: '', theme: 'nildash', audience: [], instagram_detail: null, track_record: null, record: {}, agency: { name: 'Solo Agent', contactEmail: 's@x.test', showPoweredBy: false } });
  ok('a kit with almost nothing shows only the name and the contact: no empty block, no zero, no dash', thin.program && thin.kicks.length === 0 && /SAM/.test(thin.text) && /Work with Sam/i.test(thin.text) && !/\b0\b|undefined|null|NaN|—/.test(thin.text) && !thin.errors.length, { kicks: thin.kicks, t: thin.text.slice(0, 200), e: thin.errors });
  ok('  and no footer credit when the account turned it off', !/Powered by/.test(thin.text));
  const shot = await visit({ ...full, audience: [{ platform: 'instagram', followers: 900, state: 'screenshot', fetchedAt: '2026-12-01T12:00:00Z' }], instagram_detail: { source: 'screenshot', asOf: '2026-12-01T12:00:00Z', topCities: [{ label: 'Macon, Georgia', pct: 30 }], ages: null, gender: null, local: null } });
  ok('numbers from a screenshot say so, and cities show as a list when there is no share for the school\'s city', /From a screenshot, /.test(shot.text) && /Maya's screenshot of Instagram Insights/.test(shot.text) && /Top cities/.test(shot.text) && !shot.kicks.includes('LOCAL REACH'), shot.kicks);
  const xss = await visit({ ...full, athlete_name: 'Maya <img src=x onerror=alert(1)>', bio: '<script>alert(1)</script>', deliverables: ['<b>x</b>'] });
  ok('what an agent typed is shown as text, never run', xss.scripts === 0 && !xss.errors.length && /<script>alert\(1\)<\/script>/.test(xss.text), { n: xss.scripts, e: xss.errors });
  const light = await visit({ ...full, primary_color: '#FFD700', secondary_color: '#FFFFFF' });
  ok('colours too light to carry white type: the main one is made darker, never swapped for navy', light.pri.toLowerCase() !== '#0f2247' && light.pri.toLowerCase() !== '#ffd700', light.pri);
  const mercer = await visit({ ...full, primary_color: '#FF7F29', secondary_color: '#080808' });
  ok('a bright school color still shows: Mercer is black with orange, not navy', mercer.pri.toLowerCase() === '#080808' && mercer.acc.toLowerCase() === '#ff7f29', [mercer.pri, mercer.acc]);
  const classic = await visit(full, '?classic=1');
  ok('?classic=1 still shows the old layout', classic.classic && !classic.program && !classic.errors.length, classic.errors);
  const s = a.stats;
  ok('stats: "54 rec, 812 yds, 7 TD (2024)" reads as three lines for 2024', s && s[0] && s[0].season === 2024 && s[0].lines.map((x) => x.n + ' ' + x.label).join('|') === '54 receptions|812 yards|7 touchdowns', s && s[0]);
  ok('  two seasons: the newest one only', s[1] && s[1].season === 2025 && s[1].lines.length === 2 && s[1].lines[0].n === '847', s[1]);
  ok('  text with no numbers is not turned into stats', s[2] === null && s[3] && s[3].lines[0].label === 'points per game', [s[2], s[3]]);
  await browser.close();
  console.log(`\n${N - F}/${N} passed`);
  process.exit(F ? 1 : 0);
})().catch((e) => { console.error('THREW', e); process.exit(1); });
