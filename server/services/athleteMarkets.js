'use strict';
// ── WHICH BRANDS SUIT THIS ATHLETE (Dec 21 2026) ────────────────────────────
//
// JohnMark: "The database needs to have judgement. For instance we can't have
// beauty brands for male athletes, that doesn't make sense. The database needs
// to study the athlete and understand what markets."
//
// The brand library (services/brandLibrary) handed any reachable brand to any
// athlete. This reads the athlete's record (sport, gender, what the agent
// wrote about them, what they post about and want) and rules on each brand
// before it is offered. No AI and no lookups: rules, so it costs nothing and
// gives the same answer every night.
//
//   refuse()  a brand that does not make sense for this athlete:
//             - beauty and cosmetics, unless the record says the athlete is a
//               woman (an unstated gender is not assumed);
//             - a brand built around ANOTHER sport (a golf brand for a
//               football player, a lacrosse brand for a swimmer);
//             - a women's brand for a man, a men's brand for a woman.
//   score()   how well the rest fit, highest first: the athlete's own sport
//             in the brand's name, a kind of brand their record points to
//             (what they post about, what they want), then the kinds every
//             athlete can credibly promote (gear, fitness, food and drink,
//             apparel) ahead of the rest.

const fold = (s) => String(s || '').toLowerCase();
// A sport a brand's own name is built around -> the sports it suits.
const SPORT_WORDS = [
  [/\bgolf(ing|er)?s?\b|\bputt(er|ing)\b|\bfairway\b/, ['golf']],
  [/\btennis\b|\bpickleball\b|\bpadel\b|\bracquet\b/, ['tennis']],
  [/\blacrosse\b|\blax\b/, ['lacrosse']],
  [/\bhockey\b/, ['hockey']],
  [/\bsoccer\b|\bfutbol\b/, ['soccer']],
  [/\bbaseball\b/, ['baseball', 'softball']],
  [/\bsoftball\b|\bfastpitch\b/, ['softball']],
  [/\bbasketball\b|\bhoops?\b/, ['basketball']],
  [/\bfootball\b|\bgridiron\b/, ['football']],
  [/\bvolleyball\b/, ['volleyball']],
  [/\bswim(ming|wear)?\b|\baquatics?\b/, ['swim', 'diving', 'water polo']],
  [/\bwrestl(ing|er)\b/, ['wrestling']],
  [/\bgymnast(ics)?\b|\bcheer(leading)?\b/, ['gymnastics', 'cheer']],
  [/\brunn(ing|ers?)\b|\bmarathon\b/, ['track', 'cross country', 'running']],
  [/\bcycl(ing|ist)\b|\bbik(e|es|ing)\b/, ['cycling']],
  [/\bsurf(ing|board)?\b|\bskat(e|ing|eboard)\b|\bsnowboard\w*\b|\bski(s|ing)?\b/, ['surf', 'skate', 'ski', 'snowboard']],
  [/\bfish(ing)?\b|\bangl(er|ing)\b|\bhunt(ing)?\b|\barchery\b/, ['fishing', 'bass', 'archery', 'rifle']],
  [/\bequestrian\b|\bhorse\b|\brodeo\b/, ['equestrian', 'rodeo']],
  [/\byoga\b|\bpilates\b|\bbarre\b/, ['__women']],
];
const BEAUTY = /\b(beauty|cosmetics?|makeup|make-up|skincare|skin care|lash(es)?|brows?|nail polish|lip (gloss|oil|balm)|hair extensions?)\b/;
const FOR_WOMEN = /\bwomen'?s\b|\bladies\b|\bfor her\b|\bgirls?\b|\bbridal\b|\blingerie\b|\bmaternity\b/;
const FOR_MEN = /\bmen'?s\b|\bfor him\b|\bbeard\b|\bbarber\b/;

// 'f' | 'm' | null: what the record says, never a guess.
function genderOf(a) {
  const g = fold(a && a.gender).trim();
  if (g) return /^(f|female|woman|women|womens|women's|girl)$/.test(g) ? 'f' : /^(m|male|man|men|mens|men's|boy)$/.test(g) ? 'm' : null;
  const sp = fold(a && a.sport);
  if (/women|\bgirls?\b|softball/.test(sp)) return 'f';
  if (/\bmen'?s\b|\bfootball\b|\bbaseball\b|\bwrestling\b/.test(sp)) return 'm';
  return null;
}

// -> a plain reason this brand is not offered to this athlete, or null.
function refuse(athlete, brand) {
  const b = brand || {};
  const text = fold([b.brand_name || b.brand, b.category || b.business_category, b.sells].filter(Boolean).join(' '));
  const sport = fold(athlete && athlete.sport);
  const g = genderOf(athlete);
  if (BEAUTY.test(text) && g !== 'f') return g === 'm' ? 'a beauty brand does not fit a male athlete' : 'a beauty brand, and the record does not say the athlete is a woman';
  if (FOR_WOMEN.test(text) && g !== 'f') return 'a brand for women, and the record does not say the athlete is a woman';
  if (FOR_MEN.test(text) && g === 'f') return 'a brand for men does not fit a woman athlete';
  const name = fold(b.brand_name || b.brand);
  for (const [re, sports] of SPORT_WORDS) {
    if (!re.test(name)) continue;
    if (sports[0] === '__women') { if (g !== 'f') return 'a brand for women, and the record does not say the athlete is a woman'; continue; }
    if (!sport || !sports.some((s) => sport.includes(s))) return `a brand built around another sport (${name.match(re)[0]}), not ${sport || 'this athlete\'s'}`;
  }
  return null;
}

// What the record points to: the words the agent and the athlete used.
const INTERESTS = [
  ['fitness', /\b(fitness|gym|lifting|workout|training|recovery|supplement|protein|nutrition|wellness|health)\b/],
  ['food-drink', /\b(food|cooking|snack|coffee|drinks?|energy|hydration|meal)\b/],
  ['apparel', /\b(fashion|style|outfits?|clothing|apparel|streetwear|fits)\b/],
  ['footwear', /\b(sneakers?|shoes|kicks|cleats)\b/],
  ['gaming', /\b(gaming|gamer|twitch|esports|video games?|streaming)\b/],
  ['electronics', /\b(tech|gadgets?|headphones|audio|cameras?)\b/],
  ['accessories', /\b(jewelry|watches|chains?|accessories|sunglasses)\b/],
  ['cosmetics', /\b(beauty|makeup|skincare|skin care|hair)\b/],
  ['personal-care', /\b(grooming|skincare|skin care|self[- ]care|hygiene)\b/],
];
function interestsOf(athlete) {
  const a = athlete || {};
  const text = fold([a.contentNiche, a.productWants, a.notes, Array.isArray(a.contentThemes) ? a.contentThemes.join(' ') : a.contentThemes].filter(Boolean).join(' '));
  return text ? INTERESTS.filter(([, re]) => re.test(text)).map(([k]) => k) : [];
}
// The kinds any athlete can credibly promote, best first.
const BASE = { 'sporting-goods': 5, fitness: 5, 'food-drink': 4, apparel: 4, footwear: 4, 'personal-care': 2, electronics: 2, gaming: 2, accessories: 2, 'consumer-goods': 1, cosmetics: 1 };
function score(athlete, brand) {
  const b = brand || {};
  const sport = fold(athlete && athlete.sport);
  const name = fold(b.brand_name || b.brand);
  let s = BASE[b.segment] || 0;
  if (interestsOf(athlete).includes(b.segment)) s += 4;
  for (const [re, sports] of SPORT_WORDS) if (sports[0] !== '__women' && re.test(name) && sport && sports.some((x) => sport.includes(x))) s += 6;
  return s;
}

module.exports = { refuse, score, genderOf, interestsOf, SPORT_WORDS };
