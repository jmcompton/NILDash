'use strict';
const _gw = (g) => (/^(m|male)$/i.test(String(g || '')) ? "Plays a MEN'S sport: a business or brand built for women (tanning, nails, lashes, women's fashion) does not fit." : /^(f|female)$/i.test(String(g || '')) ? "Plays a WOMEN'S sport: a business or brand built for men does not fit." : null);
// ── IS THIS BUSINESS A GOOD FIT FOR WHO THIS ATHLETE IS? ────────────────────
//
// JohnMark, Nov 30 2026: "they also need to have judgment. And the judgment
// is this a good fit for who Cooper McDonald is?" The slate was ranked by
// what we could verify about a business (a real place, a reachable person),
// never by whether a fan of this athlete would see the two together. A Chiefs
// linebacker known as "Thor", partnered with Wrangler and Sitka, was offered a
// paving contractor ahead of a barbecue institution.
//
// One cheap model call per slate, before anything is spent on a business:
// each local business gets a 1 to 5 for THIS athlete, from the record only
// (sport, position, team or school, what they are known for, their partners,
// what they post about). The slate is then worked best fit first, and a 1 is
// dropped. Nothing else changes: every bar after this still applies.
//
// FAILS OPEN. No answer, a bad answer or an error leaves the slate exactly as
// it was. On in production, off in tests unless FIT_JUDGE_ON=1.

const ON = () => {
  const v = String(process.env.FIT_JUDGE_ON || '').trim();
  if (v === '1') return true;
  if (v === '0') return false;
  return !!(process.env.RAILWAY_GIT_COMMIT_SHA || process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT);
};
const MAX = 40;
// 1 and 2 are dropped (Zane Hampton, Nov 30 2026: no physical therapy clinic,
// no roofer, no plumber for his players). A 3 is kept, after the 4s and 5s.
const DROP_AT = 2;

const SYSTEM = `You are a sharp sports marketing agent deciding which local businesses to pitch one of your athletes to first. You judge fit the way a person would: would this business's customers care about THIS athlete, and does the business match who the athlete is?

Score each business 1 to 5:
5 = obvious. The business's customers are this athlete's fans, or the category matches who the athlete is (what they are known for, the brands they already work with, what they post about).
4 = strong. A consumer business fans actually visit, in the athlete's market: restaurants, barbecue, burgers, pizza and local food institutions, coffee shops and drive-thrus, gyms and training, apparel, boots and western wear, outdoor and hunting, auto dealers, barbers, sporting goods, entertainment.
3 = acceptable. Consumer-facing but with no particular link: a bank, a credit union, an insurer, a realtor.
2 = weak. A fan has no reason to connect them: a physical therapy or medical clinic, a chiropractor, a dentist, a roofer, a plumber, HVAC, a contractor, a law firm, a convenience store.
1 = no fit. Sells to other businesses, or would be awkward for this athlete (for example a women's beauty brand for a linebacker), or a product made for one ethnicity or skin type (you never know or guess an athlete's ethnicity).

For a college athlete, the best fits are the places students and fans in that college town actually go.
For a professional athlete, the best fits are well-known local institutions and businesses with real marketing budgets.

Use ONLY what is given about the athlete. Do not use anything you remember about them. Judge the business from its name and type.
If the agent's own approvals and skips are listed, they come first: a business like one they skipped is a 2 or lower, a business like one they approved is a 4 or 5.

Return ONLY JSON: [{"n": 1, "score": 4, "why": "eight words or fewer"}, ...] with one entry for every business, in order.`;

function athleteLines(a) {
  const L = [];
  const pro = String(a.athleteType || '').toLowerCase() === 'pro';
  L.push('Name: ' + (a.name || 'the athlete'));
  L.push((pro ? 'Professional ' : '') + [a.position, a.sport].filter(Boolean).join(', ') + (pro ? (a.team ? ' for the ' + a.team : '') : (a.school ? (a.inPortal ? ', most recently at ' : ' at ') + a.school : '')));
  if (_gw(a.gender)) L.push(_gw(a.gender));
  if (a.city || a.market) L.push('Market: ' + (a.city || a.market));
  if (a.stats) L.push('On the field: ' + String(a.stats).slice(0, 300));
  if (a.notes) L.push('Known for: ' + String(a.notes).slice(0, 300));
  const partners = (Array.isArray(a.partnerships) ? a.partnerships : []).map((p) => p && p.brand).filter(Boolean);
  if (partners.length) L.push('Current partners: ' + partners.join(', '));
  if (Array.isArray(a.contentNiche) && a.contentNiche.length) L.push('Posts about: ' + a.contentNiche.join(', '));
  if (a.productWants) L.push('Wants to work with: ' + String(a.productWants).slice(0, 200));
  // What the agent approved and skipped (services/decisionLessons), last.
  if (a._lessons) L.push('\n' + String(a._lessons).slice(0, 4000));
  return L.join('\n');
}

function parse(raw, n) {
  try {
    const s = String(raw || '').replace(/```json/gi, '').replace(/```/g, '');
    const a = s.indexOf('['), b = s.lastIndexOf(']');
    if (a < 0 || b <= a) return null;
    const arr = JSON.parse(s.slice(a, b + 1));
    if (!Array.isArray(arr)) return null;
    const out = new Map();
    for (const x of arr) {
      const i = Number(x && x.n), sc = Math.round(Number(x && x.score));
      if (Number.isInteger(i) && i >= 1 && i <= n && sc >= 1 && sc <= 5) out.set(i, { score: sc, why: String((x && x.why) || '').slice(0, 80) });
    }
    return out.size ? out : null;
  } catch (_) { return null; }
}

// picks: slate candidates ({ brand_name, lane, businessCategory|category }).
// -> { picks, dropped: [{ brand, why }], judged }. Only local picks are
// judged; brand picks keep their place at the front or back as they were.
async function rank(picks, athlete, { oneShot } = {}) {
  const all = Array.isArray(picks) ? picks : [];
  const isLocal = (c) => c && (!c.lane || c.lane === 'local' || c.lane === 'hometown');
  const local = all.filter(isLocal).slice(0, MAX);
  if (local.length < 2 || typeof oneShot !== 'function') return { picks: all, dropped: [], judged: 0 };
  let scores = null;
  try {
    const list = local.map((c, i) => `${i + 1}. ${c.brand_name}${(c.businessCategory || c.category) ? ' (' + (c.businessCategory || c.category) + ')' : ''}`).join('\n');
    scores = parse(await oneShot(`THE ATHLETE\n${athleteLines(athlete || {})}\n\nTHE BUSINESSES\n${list}`, SYSTEM, 1600), local.length);
  } catch (e) { console.warn('[fit-judge] ' + e.message); scores = null; }
  if (!scores) return { picks: all, dropped: [], judged: 0 };
  const dropped = [];
  const scored = local.map((c, i) => {
    const s = scores.get(i + 1);
    return { c: s ? { ...c, fitScore: s.score, fitWhy: s.why } : c, score: s ? s.score : 3, i };
  });
  const keep = scored.filter((x) => { if (x.score <= DROP_AT) { dropped.push({ brand: x.c.brand_name, why: x.c.fitWhy || 'no fit for this athlete' }); return false; } return true; })
    .sort((a, b) => (b.score - a.score) || (a.i - b.i)).map((x) => x.c);
  const judgedSet = new Set(local);
  const rest = all.filter((c) => !judgedSet.has(c));
  return { picks: keep.concat(rest), dropped, judged: scores.size };
}

module.exports = { ON, rank, athleteLines, parse, SYSTEM, DROP_AT, MAX };
