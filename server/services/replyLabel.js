'use strict';
// ── WHAT A REPLY WANTS, IN TWO WORDS (Dec 21 2026) ───────────────────────────
// Today lists each reply with a short label so the agent knows what to do
// before opening it: Wants media kit, Asking for dates, Wants a call, Has a
// question, Interested, Not now. Read by plain word rules, free and instant:
// no AI call per reply. The rules only read the business's own words (the
// quoted pitch under a reply is dropped first, so the pitch's own words about
// a media kit or a call never label the reply).
//
// Order matters: a "no" wins over everything, then the specific asks, then
// a question, then interest. Nothing matched is labelled "Replied".

const { ownWords } = require('./replyAutopilot');

const RULES = [
  { key: 'not_now', label: 'Not now', rank: 9,
    re: /\b(not interested|no thanks|no thank you|not at this time|not right now|not the right time|not a (good )?fit|pass on this|we('ll| will) pass|we have to pass|please (stop|remove)|unsubscribe|remove (me|us)|stop (emailing|contacting)|no budget|don'?t have (the |a )?budget|not (in a position|able) to|decline)\b/i },
  { key: 'media_kit', label: 'Wants media kit', rank: 1,
    re: /\b(media ?kit|press ?kit|one[- ]?pager|rate ?card|deck|his (stats|numbers|analytics)|her (stats|numbers|analytics)|audience (data|numbers|demographics)|send (over )?(more )?(info|information|details))\b/i },
  { key: 'dates', label: 'Asking for dates', rank: 2,
    re: /\b(what dates?|which dates?|dates? (work|that work)|when (is|would|could|can) (he|she|they)|availability|available (on|in|for|this|next)|schedule (an?|the) (appearance|event|shoot|visit)|what day)\b/i },
  { key: 'call', label: 'Wants a call', rank: 3,
    re: /\b(call|phone|zoom|teams meeting|google meet|hop on|jump on|chat (this|next|tomorrow|soon)|set up a (time|meeting)|meet (up|with)|calendly|my (cell|number) is|reach me at)\b/i },
  { key: 'question', label: 'Has a question', rank: 4, re: /\?/ },
  { key: 'interested', label: 'Interested', rank: 5,
    re: /\b(interested|love to|would love|sounds (great|good)|let'?s (do|talk|connect)|count us in|we'?re in|happy to|open to|excited|tell me more|learn more|more about)\b/i },
];

// -> { key, label, rank }. rank orders the list: asks first, "Not now" last.
function labelOf(text) {
  const own = ownWords(text || '');
  const t = own.replace(/\s+/g, ' ').trim();
  if (!t) return { key: 'replied', label: 'Replied', rank: 6 };
  for (const r of RULES) if (r.re.test(t)) return { key: r.key, label: r.label, rank: r.rank };
  return { key: 'replied', label: 'Replied', rank: 6 };
}

// The reply's first sentence or two in the business's own words, for a one-line
// preview. Greetings alone ("Hi Zane,") are skipped.
function previewOf(text, max = 160) {
  const own = ownWords(text || '').split(/\n+/).map((l) => l.trim())
    .filter((l) => l && !/^(hi|hey|hello|good (morning|afternoon|evening)|dear)\b[^.!?]{0,40}[,!]?$/i.test(l));
  const s = own.join(' ').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : s;
}

// The business's web address from the reply's sender, for its logo. Free mail
// (gmail, outlook...) says nothing about the business, so it gives none.
const FREE = /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|aol|icloud|me|mac|proton|protonmail|pm|gmx|mail|zoho|comcast|att|sbcglobal|verizon|bellsouth|cox|charter|earthlink)\./i;
function domainOf(from) {
  const m = String(from || '').match(/@([a-z0-9.-]+\.[a-z]{2,})/i);
  if (!m) return null;
  const d = m[1].toLowerCase().replace(/^(mail|email|e|info|mx|send|reply|replies|em)\./, '');
  return FREE.test(d) ? null : d;
}

module.exports = { labelOf, previewOf, domainOf, RULES };
