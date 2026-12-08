'use strict';
// THE MORNING OUTREACH QUEUE: what goes on a card, and what never does.
//
// Three slots an athlete. A nightly job fills EMPTY slots only, so an agent who
// does not act costs nothing, and a slot freed today waits for tonight's run
// rather than triggering a lookup the moment it is freed.
//
// THE CARD IS SHAPED BY THE MEASUREMENT, not by what a CRM usually shows. Across
// twenty Birmingham businesses: a named owner nearly always, an Instagram handle
// about nine times in ten, a phone essentially always but almost always the shop
// line, and a personal email approximately never. So:
//
//   email   -> an EMAIL card, which writes an outreach_logs draft and sends
//              itself once approved
//   no email, a handle -> a DM card, with the message already written
//   neither -> a call card, "ask for Bryan" on the main line
//
// EMAIL WAS "NEVER SHOWN", AND THAT WAS RIGHT UNTIL IT WASN'T. The original
// note here read: "An email box that is empty 100% of the time makes the product
// look broken and teaches an agent to ignore the card." That was measured on
// twenty Birmingham businesses where a PERSONAL email was approximately never
// found -- and it stayed true of personal mailboxes. What changed is that the
// contact ladder now finds GENERAL inboxes, passesBar has counted one as
// reachable for a long time, and buildCard was still throwing the address away
// on the floor between the two. An empty box teaches an agent to ignore a card;
// a box we filled in and then deleted is worse.
//
// The order is about what the agent's morning costs. An email is approved and
// sends itself; a DM is a copy, a tab and a paste; a call is several minutes and
// a person. Cheapest actionable channel wins, and the others stay on the card.
//
// TIER 2 COUNTS. The affiliation check demotes a contact to Tier 2 when the source
// names them for the business but states no tie to the address -- which is what
// every chamber and directory listing looks like, and chamber is the highest-yield
// source there is (24 people across 14 of 20 businesses). Requiring Tier 1 would
// leave the queue empty, so a Tier 2 contact is queued WITH its honest source note
// rather than silently promoted or silently dropped.
//
// A NATIONAL BRAND ACCOUNT IS NEVER A DM. Rally House Fayetteville resolves to
// @rally_house: 135k followers, corporate social, no idea this store exists. The
// handle is still shown and labelled, and the card routes to the phone.
//
// Pure: no SQL, no network, no store. The job supplies the data, this decides.

// ── THE NIGHTLY CAP ──────────────────────────────────────────────────────────
// $0.50 bought EIGHT lookups a night for a whole roster, because the budget
// charges the worst-case ceiling ($0.06) per uncached lookup. Six athletes
// wanting three candidates each is eighteen lookups against eight affordable,
// which is why the last athlete processed was told "budget cap reached
// ($0.48 of $0.50)" -- $0.48 is exactly eight lookups.
//
// $8.00 buys roughly 130 lookups at the ceiling, and far more in practice:
// cached lookups are free and most businesses resolve from cache after the first
// pass. It was $3.00, which a five-slot roster of 45 athletes can exhaust before
// the last athletes are reached -- and an athlete who gets nothing because the
// roster ran out of money before their turn is indistinguishable, from the page,
// from an athlete whose market is empty.
//
// It is still a CAP, not a target. A slot that cannot be filled inside it stays
// empty and says which limit stopped it.
const DEFAULT_AGENT_NIGHTLY_USD = parseFloat(process.env.OUTREACH_QUEUE_AGENT_CAP_USD) || 8.00;

// ── A CARD NOBODY WORKED IS NOT WORK ────────────────────────────────────────
//
// uq_outreach_queue_open holds one queued row per (athlete, slot), so a card the
// agent never touched holds its slot forever. Five untouched cards is a
// permanently full queue and a nightly run that reports "all 5 slots already
// hold work you have not actioned" every morning -- correct, and useless.
//
// After this many days a queued card is EXPIRED. It keeps every field it had;
// only the state changes, so the record of what was offered survives.
const EXPIRE_AFTER_DAYS = parseInt(process.env.OUTREACH_QUEUE_EXPIRE_DAYS, 10) || 7;

// ── AND IT DOES NOT COME BACK TOMORROW ──────────────────────────────────────
//
// Expiring a card frees the slot, and the slate's prior-exclusion only looks at
// QUEUED cards and contacted brands -- so without a cooldown the same business
// would be re-offered to the same athlete on the very next run, re-paid for, and
// expire again seven days later. A treadmill that costs money.
//
// Thirty days is long enough that the market has moved and short enough that a
// business is not written off for a quarter because nobody got to it in a week.
const EXPIRE_COOLDOWN_DAYS = parseInt(process.env.OUTREACH_QUEUE_COOLDOWN_DAYS, 10) || 30;
// A slot must not burn the whole cap on candidates that all fail the bar.
const MAX_ATTEMPTS_PER_SLOT = 3;

// Five per athlete per night, and five means five WORTH SENDING. The filler
// runs out long before the slots do, so a night that produces two strong
// pitches writes two: the shift report saying "wrote two, both strong" beats
// five with three pieces of filler in it, and the writer is allowed to refuse.
const SLOTS_PER_ATHLETE = 5;
const WAITING_AFTER_DAYS = 3;
// What happened after a card went out, as the agent marks it on Home:
//   replied   they answered
//   declined  they answered no (a reply, and an outcome)
//   closed    a deal was signed -- set by services/dealLog, which asks the value
//   no_reply  nothing came back
//   dead      the agent stops it: no more follow-ups, the business is done
const OUTCOMES = ['no_reply', 'replied', 'declined', 'closed', 'dead'];

// ── FIVE A NIGHT, AS INTENDED ────────────────────────────────────────────────
// This was 1, and it was the whole reason a night produced one card per athlete.
// The slate size is derived from it -- limit = openSlots * MAX_ATTEMPTS_PER_SLOT
// -- so one slot meant the Scout was only ever ASKED for three businesses, no
// matter how many it had. The audit's "3 businesses tried" was this number,
// multiplied by three, not a shortage of supply.
//
// It was 1 to stop the night spending on cards nobody opens. That reasoning has
// been overtaken twice: the cap is now $8.00 rather than $0.50, and it is
// allocated per athlete rather than raced for, so five slots cannot let the
// first athlete eat the roster's budget.
const NIGHTLY_SLOTS = 5;
// Per athlete per DAY, not per open: an agent flipping between athletes all
// morning must not re-trigger a fill each time they come back.
const DEFAULT_ONDEMAND_USD = 0.15;

// ── Back off instead of retrying forever ─────────────────────────────────────
// slotsToFill returns every empty slot every night, so an athlete whose
// businesses keep failing the bar was re-attempted nightly, indefinitely, at
// full price. After this many consecutive nights that spent money and placed
// nothing, stop attempting and SAY SO on the page -- a queue that quietly
// spends forever on an athlete it cannot fill is the worst of both.
const BACKOFF_NIGHTS = 3;

// ── AND THEN COME BACK ──────────────────────────────────────────────────────
//
// The pause had NO EXIT. Exactly one statement in the codebase cleared
// paused_at -- inside recordAttempt, on its filled > 0 branch -- and fillAthlete
// returned before ever reaching recordAttempt when an athlete was paused. Both
// call sites also guard on `!r.paused`. So a paused athlete could not place a
// card, and only placing a card could unpause them: an athlete removed from the
// product permanently, three thin nights after signing up, with the page showing
// a reason and no way to act on it.
//
// Two exits now, and the automatic one is the one that matters, because it does
// not depend on anyone noticing.
const PAUSE_RETRY_DAYS = parseInt(process.env.OUTREACH_QUEUE_PAUSE_RETRY_DAYS, 10) || 7;

// Should this paused athlete be tried again tonight? A market is not a fixed
// object -- businesses open, a scan widens, the social index grows -- so a pause
// is a "not now", never a verdict.
function pauseRelease(state, opts = {}) {
  const days = Number(opts.retryDays) || PAUSE_RETRY_DAYS;
  const now = opts.now ? new Date(opts.now).getTime() : Date.now();
  if (!state || !state.paused_at) return { paused: false, retry: false, days: 0, nextRetryAt: null };
  // pg hands back a Date; Date.parse takes a string. Getting this wrong is what
  // sorted email cards above queue cards in the Home ladder, so it is spelled out.
  const at = state.paused_at instanceof Date ? state.paused_at.getTime()
    : Date.parse(state.paused_at);
  if (!isFinite(at)) {
    // An unreadable timestamp must not mean "paused forever". Retry, and say so.
    return { paused: true, retry: true, days: 0, nextRetryAt: null, unreadable: true };
  }
  const heldDays = Math.floor((now - at) / 86400000);
  const nextRetryAt = new Date(at + days * 86400000);
  return { paused: true, retry: heldDays >= days, days: heldDays, nextRetryAt, retryDays: days };
}

function pausedNote(failures) {
  return 'paused after ' + (failures || BACKOFF_NIGHTS) + ' nights where nothing passed the bar. '
    + 'Nothing is being spent on this athlete until their market has something new — '
    + 'we try again automatically in ' + PAUSE_RETRY_DAYS + ' days, or resume them now to try tonight.';
}

// What the page says while an athlete is held. Names the date, because "paused"
// with no end is indistinguishable from broken.
function pausedUntilNote(rel) {
  if (!rel || !rel.paused) return null;
  if (!rel.nextRetryAt) return 'we will try again on the next run';
  const d = rel.nextRetryAt;
  if (rel.retry) return 'due to be retried on tonight\'s run';
  return 'we try again automatically on '
    + d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

// ── Predict failure before paying for it ─────────────────────────────────────
// About one in five deep lookups returns nothing usable and costs full price.
// Places is already fetched (and cached 30 days) for the phone number on every
// lookup, so these signals are FREE at this point -- the question is only
// whether they are worth acting on.
//
// HOW MUCH EACH SIGNAL IS ACTUALLY WORTH, stated honestly rather than tuned to
// a number nobody measured:
//   businessStatus != OPERATIONAL  near-certain failure, and a closed business
//                                  is a bad pitch regardless. HARD SKIP.
//   no website                     the strongest of the soft signals: site is
//                                  one of the two top-yield sources, and a
//                                  business with no site tends to have thin web
//                                  presence generally. FLAGGED, not skipped.
//   not found in Places at all     same shape of signal, same treatment.
//   rating / userRatingCount       directional at best. RECORDED ONLY.
// Everything here is recorded on the tried entry (see placesFacts) so the real
// predictive rate is measurable in a few weeks instead of asserted today.
function prescreen(place) {
  if (!place) {
    return { skip: false, risk: 'high', reason: 'not found in Places — thin web presence is likely' };
  }
  const status = place.businessStatus || null;
  if (status && status !== 'OPERATIONAL') {
    return { skip: true, risk: 'certain', reason: 'Places says this business is ' + String(status).toLowerCase().replace(/_/g, ' ') };
  }
  if (!place.website) {
    return { skip: false, risk: 'high', reason: 'no website on file — site is a top-yield source and it has nothing to read' };
  }
  return { skip: false, risk: 'normal', reason: null };
}

// The Places fields worth keeping next to every attempt, so failure prediction
// can be calibrated against what actually happened rather than guessed at.
function placesFacts(place) {
  if (!place) return { found: false };
  return {
    found: true,
    businessStatus: place.businessStatus || null,
    hasWebsite: !!place.website,
    hasPhone: !!place.phone,
    primaryType: place.primaryType || null,
    rating: place.rating != null ? place.rating : null,
    userRatingCount: place.userRatingCount != null ? place.userRatingCount : null,
  };
}

// Every named row the ladder is willing to show, Tier 1 or Tier 2. Tier 3 is
// business channels and never a person.
function namedRows(ladder) {
  const out = [];
  for (const t of (ladder && ladder.tiers) || []) {
    if (t.tier === 3) continue;
    for (const r of (t.rows || [])) if (r && r.name) out.push(r);
  }
  return out;
}

// Can we name someone AND reach them? The two halves are separate: a name with no
// channel is research, not a card, and a channel with no name is a cold inbox.
// A REASON, NOT A COUNT. "no named person" tells an agent nothing about whether
// the business is a dead end or simply has an owner who is not published
// anywhere. Every rejection says what the lookup DID come back with, because
// that is the difference between "try a different business" and "this ledger is
// stale".
function _whatWeGot(ladder, ig) {
  const bits = [];
  const t3 = ((ladder && ladder.tiers) || []).find((t) => t.tier === 3);
  const has = (title) => (t3 && (t3.rows || []).some((r) => new RegExp(title, 'i').test(r.title || '')));
  if (ladder && ladder.mainLine && ladder.mainLine.phone) bits.push('a main line');
  if (has('general inbox')) bits.push('a general inbox');
  if (has('named mailbox')) bits.push('a named mailbox');
  if (ig && ig.instagram) bits.push('an Instagram handle (' + ig.instagramScope + ')');
  const unreachable = (ladder && ladder.unreachable) || [];
  if (unreachable.length) bits.push('names with no way through (' + unreachable.join(', ') + ')');
  return bits;
}

// ── THE BAR ──────────────────────────────────────────────────────────────────
//
// It used to require a NAMED person before anything else, and that was the
// largest rejection group on the audit: 11 businesses, four of which had an
// Instagram handle, three a main line and two a general inbox. All eleven were
// reachable. We threw them away because nobody had published the owner's name.
//
// THE REASON THAT RULE EXISTED IS GONE. It was there because a pitch opening
// "Hi Dana," to a general inbox is worse than no pitch, and at the time nothing
// stopped the writer greeting an unnamed contact by a guessed first name. The
// greeting guard now refuses to greet anyone we cannot name -- so an unnamed
// business gets "Hi," and the failure mode the rule protected against cannot
// happen any more.
//
// So the bar is now what it always meant: CAN WE REACH THEM. A named decision
// maker is better and still ranks higher, but a shop with a real inbox and no
// published owner is a business worth pitching, not a dead end.
//
// What still fails: nothing reachable at all, and a name with no channel behind
// it (which is research, not a card).
function passesBar(ladder, ig) {
  const rows = namedRows(ladder);
  const got = _whatWeGot(ladder, ig);
  const handle = ig && ig.instagram ? ig.instagram : null;
  const phone = (ladder && ladder.mainLine && ladder.mainLine.phone)
    || rows.map((r) => r.phone).find(Boolean) || null;

  // AN ADDRESS ON ANY TIER IS A WAY IN. This looked at tier 3 alone, the same
  // defect inboxOf had: a business whose only contact was a named owner with a
  // published address and no phone was declared unreachable and thrown away,
  // while we were holding the one thing that reaches them. Same function as the
  // channel decision, so the bar and the routing cannot disagree about whether
  // we have an address.
  const inbox = emailRowsOf(ladder).length > 0
    // The title test stays: tier 3's floor row and some older shapes announce a
    // mailbox in words without carrying the address itself. A row whose
    // address was checked and found undeliverable is not a way in, whatever
    // its title says.
    || (((ladder && ladder.tiers) || []).find((t) => t.tier === 3) || { rows: [] })
      .rows.some((r) => r && /inbox|mailbox|email/i.test(r.title || '') && !(r.emailCheck && r.emailCheck.ok === false)
        // A generic mailbox is not a way in any more (Tier 4).
        && !(r.email && _tierOf(r, ladder) === 4) && !(!r.email && /general inbox/i.test(r.title || '')));

  const reachable = !!(handle || phone || inbox);
  if (!reachable) {
    const generic = genericRowsOf(ladder);
    return {
      ok: false,
      named: rows.length > 0,
      // DROPPED FOR TIER 4, said in those words so the report can count it and
      // an agent reading the run can see it was a rule, not a miss.
      tier4Only: generic.length > 0,
      reason: generic.length
        ? `only a generic mailbox (${generic.map((g) => g.email).join(', ')}), which is never emailed, and no phone or Instagram to route to instead`
        : rows.length
        ? 'found ' + rows.map((r) => r.name).join(', ') + ' but no way to reach them — no phone, no inbox, no handle'
        : (got.length
          ? 'nothing reachable — found only ' + got.join(', ')
          : 'nothing found at all: no name, no phone, no inbox, no handle'),
    };
  }
  // Reachable. Whether we can NAME anyone decides how the pitch opens, and the
  // greeting guard is what enforces that downstream.
  // SAME ORDER AS channelFor. This read handle -> phone -> inbox, so a business
  // with an address AND a phone was reported as reached by phone while the card
  // it produced was an email. The bar and the channel now answer in the same
  // order, because they are describing one decision.
  return { ok: true, reason: null, named: rows.length > 0,
    greeting: rows.length ? 'named' : 'generic',
    via: emailRowsOf(ladder).length ? 'inbox' : handle ? 'handle' : phone ? 'phone' : 'inbox' };
}

// ── THE NAME WE ARE ALLOWED TO GREET ────────────────────────────────────────
// One function, so the prompt's instruction and the guard's enforcement cannot
// drift apart. Returns '' when nobody on the ladder is verified enough to name,
// which is the case the bare "Hi," exists for.
//
// The guard's own rules decide -- corroborated by two sources, or named by the
// business's own website, with a real role title and not model-invented. This
// does not relax any of them; it just asks the question in one place.
function greetNameOf(ladder) {
  const row = greetRowOf(ladder);
  try { return row ? require('./greetingGuard').salutationName(row.name) : ''; } catch (_) { return ''; }
}

// The ROW behind that name: the first person on the ladder the guard would
// open with. The writer is told about THIS person and the card names THIS
// person, so "Person to write to" and "open with Hi X" can never disagree.
// They used to: the writer was handed the top-ranked named row (which could
// be someone the guard refuses) beside a greeting name from a different row,
// and a model shown two people opened with neither.
function greetRowOf(ladder) {
  try {
    const GG = require('./greetingGuard');
    const rows = namedRows(ladder);
    // ANOTHER DECISION MAKER, CHOSEN BY THE EMAIL FINDER (services/emailFinder):
    // the first person's address could not be verified and this one's could.
    // Honoured only while the guard would greet them and they are on the ladder.
    const pref = ladder && ladder.greetPreferred;
    if (pref && rows.includes(pref) && GG.greetableContacts([pref]).length) return pref;
    const ok = GG.greetableContacts(rows);
    return ok.length ? ok[0] : null;
  } catch (_) { return null; }
}

// ── THE GREETING, CHECKED AFTER THE WRITER, NOT ONLY ASKED FOR BEFORE ───────
//
// The prompt told the model to open with the verified name and nothing read
// what it wrote back. A message that opened "Hi," or "Hi there," under a
// verified owner shipped as-is, which is how a card for a business whose
// owner we had named still greeted nobody. This is the enforcement: the
// first greeting line must address the verified person, and when it does
// not it is rewritten to "Hi <name>," (or one is put in front of a message
// that has no greeting at all). Returns { message, repaired, was }.
//
// With no verified name there is nothing to enforce and nothing to write to:
// the job never lets such a business reach the writer (NAME_REQUIRED), and
// this says so with missingName rather than inventing a greeting.
function ensureGreeting(message, greetName) {
  const name = String(greetName || '').trim();
  const text = String(message == null ? '' : message);
  if (!name) return { message: text, repaired: false, was: null, missingName: true };
  const GG = require('./greetingGuard');
  const want = `Hi ${name},`;
  const lines = text.split('\n');
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  if (i >= lines.length) return { message: want, repaired: true, was: '' };
  const who = GG.addresseeOf(lines[i]);
  const allowed = GG.allowedGreetingNames([{ name }]);
  const norm = (s) => String(s || '').trim().toLowerCase().replace(/[‘’ʼ]/g, "'");
  if (who !== null && who !== '' && !GG.isHonorificOnly(who) && allowed.has(norm(who))) {
    return { message: text, repaired: false, was: null };
  }
  if (who === null) {
    // No greeting line at all: the message opens on prose. Put one in front.
    lines.splice(i, 0, want, '');
    return { message: lines.join('\n'), repaired: true, was: null };
  }
  const was = lines[i].trim();
  lines[i] = want;
  return { message: lines.join('\n'), repaired: true, was };
}

// ── NO NAME, NO CARD: THE ONE RULE, IN ONE PLACE ────────────────────────────
//
// A card for Legion Hair Studio reached an agent saying "Hi," to nobody. The
// nightly job had a name check before the writer and another after it, the
// seed script had none, and an edited DM had none: three doors, three rules.
// Now there is one rule and it sits where the card is SAVED
// (jobs/outreachQueue.insertCard calls this first; the DM edit route calls it
// on the edited card; the audits and the spend report call it on live rows).
//
//   cardNameProblem(card) -> null, or one sentence saying why the card must
//                            not be saved
//
// A card passes only when BOTH hold:
//   - contact_name is a real person: not blank, not a role ("Owner",
//     "Marketing Director", "Team"), not an honorific alone, not the business
//     name, and it yields a name to open with
//   - the message it carries (dm_text for a DM or program card, the email body
//     for an email card) opens by greeting that person: "Hi <first name>,".
//     "Hi," "Hi there," "Hello," a message with no greeting line, or a
//     greeting to someone else all fail. A call card carries no message, so
//     only the name is checked.
// Reads either the builder's camelCase card or a database row.
const ROLE_NAMES = new RegExp('^(the\\s+)?(owner|owners|co-?owner|proprietor|manager|management|team|staff|crew|front\\s*desk|reception|receptionist|'
  + 'hiring\\s+manager|marketing|marketing\\s+(director|manager|team|lead)|general\\s+manager|gm|director|coach|coaches|coaching\\s+staff|admin|'
  + 'administrator|office|info|sales|support|customer\\s+service|hello|hi|hey|there|everyone|all|whom\\s+it\\s+may\\s+concern|sir|madam|sir/madam|'
  + 'friend|friends|folks|guys|business|company|store|shop|salon|studio|restaurant|bar|gym|clinic|office|department|dept|n/?a|none|unknown|tbd|test)$', 'i');
const NOT_A_PERSON = /\b(team|staff|department|dept|office|desk|inbox|support|sales|info|hiring|hr|customer|service|group|llc|inc|corp|company|studio|salon|shop|store)\b/i;
function personNameProblem(name, brandName) {
  const GG = require('./greetingGuard');
  const n = String(name || '').trim().replace(/\s+/g, ' ');
  if (!n) return 'no contact name on the card';
  if (!/[a-z]/i.test(n)) return `contact name "${n}" has no letters`;
  if (GG.isHonorificOnly(n)) return `contact name "${n}" is an honorific with no name`;
  const bare = n.replace(/^(dr|mr|mrs|ms|miss|prof|professor|doctor|coach)\.?\s+/i, '').trim();
  if (!bare) return `contact name "${n}" is an honorific with no name`;
  if (ROLE_NAMES.test(bare)) return `contact name "${n}" is a role, not a person`;
  if (NOT_A_PERSON.test(bare)) return `contact name "${n}" is not a person`;
  const fold = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (brandName && fold(bare) === fold(brandName)) return `contact name "${n}" is the business name`;
  if (!GG.salutationName(n)) return `contact name "${n}" gives no name to open with`;
  // ── ONE PERSON'S NAME, AND NOTHING ELSE ──────────────────────────────────
  // Everything above asks "is this a role, an organisation, greetable". None
  // of it asked "is this ONE PERSON" or "is this a NAME rather than prose", so
  // a research sentence reached a card and then the greeting of a cold email:
  // "The practice is led by Dr. Sarah Wilson, Dr. James Vetter, Dr. Amy Chen,
  // Dr. Mark Ross and Dr. Lisa Kim" was the owner of Wilvet South.
  const own = require('./ownerName').problem(n, brandName);
  if (own) return `contact name "${n.length > 50 ? n.slice(0, 47) + '…' : n}" ${own}`;
  return null;
}
// One person's name off whatever the ladder handed us: a title stripped, a
// label stripped, and null when the value is a sentence rather than a name.
// Pure, and it never invents: see services/ownerName.
function _ownerName(raw, brandName) {
  try { return require('./ownerName').clean(raw, brandName); } catch (_) { return raw || null; }
}

const _htmlToText = (html) => String(html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>|<\/div>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
// The greeting at the head of the first line, whether it stands alone ("Hi
// Dana,") or runs into the sentence ("Hi Dana, I work with..."). null when the
// line is not a greeting at all; '' when it greets nobody ("Hi," "Hi there,").
const GREETING_WORD = '(hi|hello|hey|dear|good\\s+(?:morning|afternoon|evening))';
const GREETING_BARE = new RegExp('^' + GREETING_WORD + '\\s*(?:[,!?:;—–-]|\\.\\s|\\.$|$)', 'i');            // "Hi," "Hello." "Hey"
const GREETING_TO_COMMA = new RegExp('^' + GREETING_WORD + '\\s+([^,!?:;\\n—–-]{1,60}?)\\s*[,!?:;—–-]', 'i'); // "Hi Dr. Park," "Hi Dana, I work"
const GREETING_TO_STOP = new RegExp('^' + GREETING_WORD + '\\s+([^,.!?:;\\n—–-]{1,60}?)\\s*(?:\\.\\s|\\.$|$)', 'i'); // "Hi Dana. I work"
function greetingWho(line) {
  const s = String(line || '').trim();
  if (GREETING_BARE.test(s)) return '';
  const m = s.match(GREETING_TO_COMMA) || s.match(GREETING_TO_STOP);
  if (!m) return null;
  const who = String(m[2] || '').trim();
  if (/^(there|all|everyone|team|folks|friends?|guys|y'all|you)$/i.test(who)) return '';
  return who;
}
function greetingProblem(text, contactName) {
  const GG = require('./greetingGuard');
  const line = String(text || '').split('\n').map((x) => x.trim()).find(Boolean) || '';
  if (!line) return 'the card carries no message';
  const who = greetingWho(line);
  if (who === null) return `the message has no greeting line (opens "${line.slice(0, 40)}")`;
  if (who === '' || GG.isHonorificOnly(who)) return `the message greets nobody ("${line.slice(0, 40)}")`;
  const norm = (s) => String(s || '').trim().toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/\./g, '').replace(/\s+/g, ' ');
  const allowed = new Set([...GG.allowedGreetingNames([{ name: contactName }])].map(norm));
  allowed.add(norm(GG.salutationName(contactName)));   // "Dr. Park" for "Dr. Lee Park"
  if (!allowed.has(norm(who))) return `the message greets "${who}", not the contact on the card (${contactName})`;
  return null;
}
function cardNameProblem(card) {
  const c = card || {};
  const name = c.contactName !== undefined ? c.contactName : c.contact_name;
  const brand = c.brandName !== undefined ? c.brandName : c.brand_name;
  const p = personNameProblem(name, brand);
  if (p) return p;
  const channel = String(c.channel || '');
  if (channel === 'email') {
    const body = c.emailBody !== undefined && c.emailBody !== null ? c.emailBody : _htmlToText(c.draft_body !== undefined ? c.draft_body : c.body_html);
    return greetingProblem(body, name);
  }
  if (channel === 'call') return null;
  const text = c.dmText !== undefined ? c.dmText : c.dm_text;
  return greetingProblem(text, name);
}

// Who to ask for on a shared line. Mirrors askName in contactLadder: keep an
// honorific with the surname, otherwise the first name.
function askFirstName(fullName) {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '';
  const hon = /^(dr|mr|mrs|ms|prof|doctor)\.?$/i;
  if (parts.length > 1 && hon.test(parts[0])) {
    const h = parts[0].replace(/\.?$/, '.');
    return h.charAt(0).toUpperCase() + h.slice(1) + ' ' + parts[parts.length - 1];
  }
  return parts[0];
}

// THE FALLBACK ONLY. The real writer is services/pitchWriter.js, which reads the
// business and the athlete and reasons about the angle before it writes a word.
// This exists for one case: the model was unreachable and we still owe the agent
// a card. It is deliberately plain rather than dressed up, because a bland
// message an agent will rewrite is honest, and a fake-specific one is not.
//
// Anything this produces is marked angle=null, so the shift report and the
// reply-learning never mistake a fallback for a reasoned pitch.
function writeDm(athleteName, brandName, why, greetName) {
  // NO STAND-IN ATHLETE. This used to say "a college athlete I work with".
  // Without the athlete's name there is no message: null, which the card
  // carries as no text. fillAthlete refuses a nameless athlete before this.
  const who = String(athleteName || '').trim();
  if (!who) return null;
  const angle = String(why || '').trim().replace(/\s+/g, ' ');
  const first = angle ? angle.split(/(?<=[.!?])\s/)[0] : '';
  // The fallback opened "Hi," even when the ladder had named the owner. Only a
  // name the greeting guard cleared reaches this, so an unverified one still
  // gets the bare greeting rather than a guess.
  const hi = greetName ? `Hi ${greetName},` : 'Hi,';
  return `${hi} I work with ${who} on the NIL side and had an idea for ${brandName}`
    + (first ? `, ${first.charAt(0).toLowerCase()}${first.slice(1).replace(/\.$/, '')}` : '')
    + `. Worth a quick conversation?`;
}

// ── EVERY TIER HOLDS ADDRESSES, NOT JUST THE LAST ONE ───────────────────────
//
// This searched TIER 3 ONLY, and tier 3 is "Business channels" -- the unattached
// mailboxes: personalInbox, the address off the website, genericInbox. A NAMED
// PERSON'S OWN ADDRESS lives on their row in tier 1 or tier 2, and every one of
// those was invisible.
//
// So the best address we hold was the one we could not see. A night of 31 cards
// produced ZERO email cards while the ladder was holding
// ronda@trevssportsbar.com, rebennett@downtownac.com and jeffassadi@yahoo.com --
// all three attached to a named owner, all three in tier 2, all three queued as
// call cards for an agent to dial by hand.
//
// The tiers are ALREADY in preference order, best first, and tier 3's rows are
// already ordered personalInbox -> website -> generic. So walking them in order
// and taking the first address is exactly the right precedence with no new
// ranking: the owner's own mailbox beats an unattached personal-looking one,
// which beats the address on the website, which beats info@.
//
// ── WHICH KINDS MAY CARRY A CARD ────────────────────────────────────────────
//
// Tier 3 rows are hardcoded emailKind 'published'. Tier 1 and 2 rows are not:
// they carry whatever the source was, and two of those are a model's word.
// 'searched' is a claim with a citation and 'unverified' means we do not know
// where it came from, so neither becomes a send -- an invented address is a
// bounce against the AGENT'S OWN sending domain, which is not a cost worth
// paying to save a phone call. They stay ON the card as fallbacks, the same way
// every other channel does.
//
// An allow-list, not a default, for the same reason emailKind itself is one.
const SENDABLE_EMAIL_KINDS = new Set([
  'published',   // a source found it printed for this person or business
  'hunter',      // paid domain lookup: a real mailbox, matched by surname
  'bio',         // off an Instagram profile; a real address, weaker provenance
  'pattern',     // BUILT from the domain's pattern and the owner's name: Tier 2
]);

// ── TIER 4 IS NEVER THE EMAIL ───────────────────────────────────────────────
// info@, contact@, hello@ and the rest (services/emailTier). A pitch to a desk
// reads as a mail merge and lands with whoever empties the inbox. No email card
// is built from one: the business becomes a DM or a call if it has a handle or
// a number, and is dropped otherwise so discovery fills the slot with a
// business we can actually write to. The address stays on the ladder so the
// card can say why it was not used.
const ET = require('./emailTier');
function _tierOf(row, ladder) { return ET.tierOfRow(row, ladder && ladder.businessDomain); }

// Every Tier 4 address on the ladder, for the explanation and the report.
function genericRowsOf(ladder) {
  const out = [];
  for (const t of ((ladder && ladder.tiers) || [])) {
    for (const r of (t.rows || [])) {
      if (r && r.email && !(r.emailCheck && r.emailCheck.ok === false) && _tierOf(r, ladder) === 4) {
        out.push({ email: String(r.email).trim().toLowerCase(), tier: 4, row: r });
      }
    }
  }
  return out;
}

// Every row on the ladder that carries an address we would send to, best first.
function emailRowsOf(ladder) {
  const out = [];
  for (const t of ((ladder && ladder.tiers) || [])) {
    for (const r of (t.rows || [])) {
      if (!r || !r.email) continue;
      // null kind means an older row shape that predates emailKind. Tier 3 sets
      // it explicitly, so in practice this is only tier 1/2 rows built before
      // the field existed -- treated as published, which is what they were.
      const kind = r.emailKind || 'published';
      if (!SENDABLE_EMAIL_KINDS.has(kind)) continue;
      // UNDELIVERABLE IS NOT OFFERED. services/emailValidation marked the row:
      // bad syntax, no mail exchanger, or a domain that does not exist. The
      // address stays on the row so the card can say why; it never becomes
      // the channel. An unchecked or unverified address (ok null) still is.
      if (r.emailCheck && r.emailCheck.ok === false) continue;
      // FAILED THE MAILBOX CHECK (services/emailFinder, rule 4): invalid, a
      // catch-all guess, or a check that could not run. Never the email.
      if (r.emailVerify && r.emailVerify.pass === false) continue;
      // THE PLATFORM'S ADDRESS IS NEVER THE BUSINESS'S: ce@squareup.com for a
      // salon that books through Square (services/websiteValidation).
      if (require('./websiteValidation').isPlatformDomain(r.email)) continue;
      // A GENERIC MAILBOX IS NOT OFFERED EITHER. See genericRowsOf.
      const emailTier = _tierOf(r, ladder);
      if (emailTier === 4) continue;
      out.push({ email: String(r.email).trim().toLowerCase(), kind, tier: t.tier, row: r,
        emailTier, emailSourceUrl: r.emailSourceUrl || r.sourceUrl || null,
        emailTierReason: r.emailTierReason || null });
    }
  }
  return out;
}

// ── WHAT THE CARD SAYS ABOUT EMAIL, IN ONE LINE ─────────────────────────────
// Read by the agent on Home: why this business is a DM or a call rather than
// an email, or that the address it carries was checked. Null when the ladder
// holds no address at all (nothing to explain). Every address on the ladder
// is considered, not only the sendable kinds, so an address that was refused
// for provenance is explained too.
function emailNoteOf(ladder) {
  const all = [];
  for (const t of ((ladder && ladder.tiers) || [])) {
    for (const r of (t.rows || [])) {
      if (!r || !r.email) continue;
      all.push({ email: String(r.email).trim().toLowerCase(), kind: r.emailKind || 'published', check: r.emailCheck || null, verify: r.emailVerify || null });
    }
  }
  if (!all.length) return null;
  const offered = emailRowsOf(ladder)[0] || null;
  if (offered) {
    const c = offered.row.emailCheck;
    const vf = offered.row.emailVerify;
    // An implicit-MX address (RFC 5321: no MX record, but the domain resolves)
    // carries its line word for word from services/emailValidation.
    const head = vf && vf.pass && vf.unconfirmed ? `Email found, not confirmed: ${offered.email} (the email finder found this address for them; the company's mail server will not confirm any address)`
      : vf && vf.pass ? `Email verified: ${offered.email} (${vf.verdict === 'catch-all' ? 'catch-all domain, built from its confirmed pattern' : 'the verifier confirmed the mailbox'})`
      : c && c.ok === true ? `Email checked: ${offered.email} (${c.reason})`
      : c && c.ok === null && c.note ? c.note
      : c && c.ok === null ? `Email unverified: ${offered.email} (${c.reason})`
      : `Email: ${offered.email} (not checked)`;
    const bad = all.filter((a) => a.check && a.check.ok === false);
    return head + (bad.length ? `; ${bad.length} other address${bad.length === 1 ? '' : 'es'} undeliverable` : '');
  }
  const parts = [];
  for (const a of all) {
    if (require('./websiteValidation').isPlatformDomain(a.email)) parts.push(`${a.email} is the platform's address, not the business's`);
    else if (a.verify && a.verify.pass === false) parts.push(`${a.email} did not pass verification (${a.verify.why || a.verify.verdict})`);
    else if (a.check && a.check.ok === false) parts.push(`${a.email} is undeliverable (${a.check.reason})`);
    else if (ET.isGeneric(a.email)) parts.push(`${a.email} is a generic mailbox (Tier 4), and we only email a named person`);
    else if (!SENDABLE_EMAIL_KINDS.has(a.kind)) parts.push(`${a.email} was not published by a source we send to (${a.kind})`);
    else parts.push(`${a.email} could not be used`);
  }
  return 'Email not offered: ' + parts.join('; ');
}

// ── THE ADDRESS HAS TO BE THE PERSON'S ─────────────────────────────────────
// The card names the person the pitch opens to (greetRowOf) and used to take
// the FIRST sendable address on the ladder, whoever it belonged to. A Domino's
// card read "Greg Neichter, owner" with austin.mitchell@dominos.com: a name
// from one source and somebody else's mailbox from another, stitched into one
// contact. An email to Austin opening "Hi Greg" is wrong twice.
//
// So the address is accepted only when it is that person's: on their own row,
// on a row with the same name, or an address that carries their first or last
// name (a published or pattern-built "gneichter@"). An address that names
// nobody, or names someone else, is not attributed to them; the card goes to a
// DM or a call instead, or is dropped.
function _nameTokens(name) {
  return String(name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z\s'-]/g, ' ').split(/[\s'-]+/).filter((t) => t.length >= 3);
}
function _sameName(a, b) {
  const ta = _nameTokens(a), tb = _nameTokens(b);
  if (!ta.length || !tb.length) return false;
  return ta[0] === tb[0] && ta[ta.length - 1] === tb[tb.length - 1];
}
function addressIsTheirs(email, name) {
  const local = String(email || '').toLowerCase().split('@')[0].replace(/[^a-z]/g, '');
  const toks = _nameTokens(name);
  if (!local || !toks.length) return false;
  return toks.some((t) => local.includes(t));
}
// What an address that is NOT the named person's is instead.
//   'theirs'        it carries their name
//   'other-person'  clearly another human's mailbox: first.last / f.last shaped,
//                   not a role or desk word, not the business's own name
//   'generic'       a shop or role inbox, or anything not clearly a person
function addressKind(email, name, brand) {
  if (addressIsTheirs(email, name)) return 'theirs';
  const ET = require('./emailTier');
  if (ET.isGeneric(email) || ET.isRoleMailbox(email)) return 'generic';
  const local = String(email || '').toLowerCase().split('@')[0];
  const brandToks = String(brand || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((t) => t.length >= 3);
  const parts = local.split(/[._-]+/).filter(Boolean);
  if (parts.some((p) => brandToks.some((b) => p.includes(b) || b.includes(p)))) return 'generic';
  if (parts.length === 2 && parts.every((p) => /^[a-z]+$/.test(p)) && parts[1].length >= 2 && (parts[0].length >= 2 || parts[1].length >= 3)) return 'other-person';
  return 'generic';
}
function inboxOf(ladder) {
  const rows = emailRowsOf(ladder);
  const person = greetRowOf(ladder) || namedRows(ladder)[0] || null;
  const hit = !rows.length ? null : !person
    ? rows[0]
    : rows.find((r) => r.row === person
        || (r.row && r.row.name && _sameName(r.row.name, person.name))
        || addressIsTheirs(r.email, person.name));
  if (!hit) {
    // ── THE GENERAL INBOX (services/emailFinder, EMAIL_SMART_PICK) ─────────
    // Set only by the email finder, only after no named person's address
    // verified, only for a business of about five or fewer people, only
    // info@ / hello@ / contact@ VERIFIED VALID, greeting the owner by name.
    const g = ladder && ladder.generalInbox;
    if (g && g.email && g.verdict === 'valid' && person && !require('./websiteValidation').isPlatformDomain(g.email)) {
      return { email: g.email, kind: 'published', emailTier: 4, sourceUrl: g.sourceUrl || null,
        tierReason: 'a general inbox, verified; no named person\'s address could be verified', general: true };
    }
    return null;
  }
  // `kind` is the PROVENANCE now, not a label. It used to read
  // `row.kind || row.label`, neither of which tier 3 sets, so every email card
  // ever built recorded emailKind null.
  return { email: hit.email, kind: hit.kind, emailTier: hit.emailTier, sourceUrl: hit.emailSourceUrl, tierReason: hit.emailTierReason };
}

// ── EMAIL, THEN DM, THEN CALL ───────────────────────────────────────────────
//
// The order is about what the agent's morning costs them, not about which
// channel we like. An email card is approved and sends itself: the send window,
// the cadence, the media kit and the reply capture are all automatic. A DM is a
// copy, a tab and a paste. A call is a person and several minutes. So the
// cheapest actionable channel wins, and the others stay ON the card as fallbacks
// rather than being discarded.
//
// A brand-scoped handle is not a route to this location, so it never becomes the
// DM -- it is shown and labelled. That rule predates this and is unchanged.
function channelFor(ladder, ig) {
  if (inboxOf(ladder)) return 'email';
  const handle = (ig && ig.instagram) || null;
  if (handle && (ig && ig.instagramScope) !== 'brand') return 'dm';
  return 'call';
}

// ── WHAT THE ADDRESS TIER DID TO THIS BUSINESS ──────────────────────────────
// For the run record and the nightly report: the tier of the address the card
// uses, or -- when the only address was Tier 4 -- where the business went
// instead: a DM, a call, or dropped. Same inputs as channelFor and passesBar,
// so the three cannot disagree.
//   { emailTier: 1|2|3|4|null, route: 'email'|'dm'|'call'|'dropped'|null, tier4Only }
function routeOf(ladder, ig) {
  const inbox = inboxOf(ladder);
  if (inbox) return { emailTier: inbox.emailTier || null, route: 'email', tier4Only: false };
  const tier4 = genericRowsOf(ladder).length > 0;
  if (!tier4) return { emailTier: null, route: null, tier4Only: false };
  const bar = passesBar(ladder, ig);
  return { emailTier: 4, route: bar.ok ? channelFor(ladder, ig) : 'dropped', tier4Only: true };
}

// A plain subject, built rather than written. writePitch returns a message and
// an angle and has never returned a subject; asking it for one means changing a
// contract the DM and programme lanes share. "NIL opportunity for {Business}"
// (services/pitchSubject), "Endorsement opportunity" for a pro athlete.
function subjectFor(brandName, opts = {}) {
  return require('./pitchSubject').firstTouchSubject(brandName, opts);
}

// One card. `cand` is the scan candidate, `ladder` the built contact ladder, `ig`
// the Instagram record ({ instagram, instagramScope }).
function buildCard(cand, ladder, ig) {
  const c = cand || {};
  const rows = namedRows(ladder);
  // THE PERSON THE PITCH OPENS TO IS THE PERSON ON THE CARD. The top-ranked
  // named row wins only when nobody on the ladder is greetable, which the job
  // no longer lets through to a card at all.
  const top = greetRowOf(ladder) || rows[0] || {};
  const handle = (ig && ig.instagram) || null;
  const scope = (ig && ig.instagramScope) || null;
  // A brand account is a real channel but it is not a route to this location, so
  // it never becomes the DM. The handle is kept and labelled.
  const dmable = !!handle && scope !== 'brand';
  // The name we are allowed to open with, or ''. Computed once here so the card,
  // the DM fallback and the email fallback all greet the same person -- or all
  // greet nobody.
  const _greet = greetNameOf(ladder);
  const inbox = inboxOf(ladder);
  // The generic mailbox the card was routed away from, if that is all there was.
  const _generic = inbox ? null : (genericRowsOf(ladder)[0] || null);
  const channel = channelFor(ladder, ig);
  const phone = (ladder && ladder.mainLine && ladder.mainLine.phone)
    || rows.map((r) => r.phone).find(Boolean) || null;

  return {
    brandKey: c.brandKey || null,
    brandName: c.brand || c.brandName || null,
    why: c.rationale || null,
    // NORMALISED, NOT JUST CHECKED. "Dana Whitfield, Owner" is a good
    // contact with a title stuck on the end; refusing it would lose a real
    // person, so the title comes off here and the name goes on the card.
    // A value that is prose rather than a name cleans to null and the card
    // is then refused by cardNameProblem, which is the correct outcome.
    contactName: _ownerName(top.name, c.brand || c.brandName),
    contactTitle: top.title || null,
    // Carried so the card can say, in words, why an owner is only Tier 2.
    sourceNote: top.sourceNote || null,
    affiliationScope: top.affiliationScope || null,
    // EVERY CHANNEL WE HOLD, ON EVERY CARD. Only one of them decides the
    // `channel`; the rest stay so an agent whose email bounces has the handle
    // and the number in front of them rather than a dead card.
    instagram: handle,
    instagramScope: scope,
    phone,
    phoneAskFor: top.name ? askFirstName(top.name) : null,
    // Empty when nobody on the ladder was verified enough to name. The card
    // records WHO the pitch opens to, so "Hi," is visibly a decision rather than
    // a missing field.
    greetName: _greet || null,
    email: inbox ? inbox.email : null,
    emailKind: inbox ? inbox.kind : null,
    // THE ADDRESS TIER AND WHERE IT WAS STATED (services/emailTier). On a DM
    // or call card routed away from a generic mailbox, the tier is 4 and the
    // address is not carried: the card must not offer what the rule refused.
    emailTier: inbox ? (inbox.emailTier || null) : (_generic ? 4 : null),
    emailSourceUrl: inbox ? (inbox.sourceUrl || null)
      : (_generic ? (_generic.row.emailSourceUrl || _generic.row.sourceUrl || null) : null),
    // Why email was or was not offered, for the agent (services/emailValidation).
    emailNote: inbox && inbox.general
      ? `General inbox: ${inbox.email} (verified). No named person's address could be verified, so this goes to the shop's inbox, greeting ${top.name || 'the owner'} by name.`
      : emailNoteOf(ladder),
    // Said on the card beside the address: "General inbox" (EMAIL_SMART_PICK).
    emailLabel: inbox && inbox.general ? 'General inbox' : ((greetRowOf(ladder) || {}).emailVerify || {}).unconfirmed ? 'Found, not confirmed' : null,
    subject: channel === 'email' ? subjectFor(c.brand || c.brandName, { pro: !!c.pro, framedFor: (c.pitch && c.pitch.framed && c.athleteName) || null }) : null,
    channel,
    // Only written when it can actually be sent. A DM drafted for a corporate
    // account is a message nobody should paste.
    //
    // c.pitch is what services/pitchWriter.js produced for this pairing. When it
    // is present the card carries the reasoned message AND the angle behind it;
    // when it is absent (model unreachable) the plain fallback is used and the
    // angle stays null, so nothing downstream can mistake one for the other.
    dmText: dmable && channel === 'dm' ? (c.pitch && c.pitch.message
      ? c.pitch.message
      : writeDm(c.athleteName, c.brand || c.brandName, c.rationale, _greet)) : null,
    // THE SAME PITCH, ADDRESSED DIFFERENTLY. An email card's body is what the
    // writer produced for this pairing; it becomes the outreach_logs draft that
    // actually sends. Kept under its own name so nothing that reads dm_text --
    // the Outreach tab's copy button, the shift report's "DM scripts written" --
    // starts counting emails as DMs.
    emailBody: channel === 'email' ? (c.pitch && c.pitch.message
      ? c.pitch.message
      : writeDm(c.athleteName, c.brand || c.brandName, c.rationale, _greet)) : null,
    angle: (c.pitch && c.pitch.angle) || null,
    angleKey: (c.pitch && c.pitch.angleKey) || null,
    categoryKey: (c.pitch && c.pitch.categoryKey) || null,
    ask: (c.pitch && c.pitch.ask) || null,
  };
}

// ── THE PROGRAM LANE (social, DTC, national) ─────────────────────────────────
// These brands are not reached the way a local business is. There is no owner to
// name, no main line to call, and a Places lookup on them resolves to whichever
// storefront happens to be nearby -- the exact mistake store.findNationalBrand
// exists to prevent.
//
// A NON-LOCAL BRAND IS REACHABLE TWO WAYS, AND WE ONLY EVER COUNTED ONE.
// The bar used to be: no athlete-program page, no card. That dropped every brand
// whose entire presence IS its Instagram -- GoNutre, RYZE, CWENCH, most of the
// social index. Those brands were never un-pitchable; they were un-pitchable BY
// FORM. With a handle we can verify, they are a DM, exactly like a local business
// whose address we could not find -- and a DM outranks a form anyway, because a
// DM is a conversation with someone and a form is homework.
function passesProgramBar(cand, ig) {
  const c = cand || {};
  const handle = (ig && ig.handle) ? ig.handle : null;
  // The page wins when there is one: a brand running a real athlete program has
  // told us how it wants to be approached, and that is not by DM.
  // ONLY A REAL APPLICATION PAGE IS A PROGRAM CARD (services/dealMix): the
  // brand's own site or a creator platform, on an ambassador / athlete /
  // creator / affiliate / apply path. Nov 13: with the deal mix off, a
  // brand's website or a product page ("/collections/coconut-vanilla") went
  // out as the "application". A page that is not one is dropped here, so the
  // brand falls to its handle (a DM) or is skipped, never sent as a form.
  if (c.programUrl) {
    const v = require('./applyPacket').linkOk(c.programUrl, c.website || null);
    if (v.ok) return { ok: true, reason: null, channel: 'program' };
    c.programUrlRejected = `${c.programUrl}: ${v.why}`;
    c.programUrl = null;
  }
  if (handle) return { ok: true, reason: null, channel: 'dm' };
  return { ok: false, channel: null,
    reason: 'they spend on NIL but we hold no athlete-program page for them and could '
      + 'not verify an Instagram account, so there is nowhere to send this' };
}

// ── HOW MANY FORMS ONE ATHLETE SHOULD BE HOLDING ─────────────────────────────
// One. 86 of 155 queued cards were program applications, because the national
// lane never runs out: it quietly backfilled every slot the local lane could not
// produce, and the agent opened a queue of five and found four forms. A program
// card is the weakest thing we make -- nobody is on the other end of it -- so it
// gets one slot out of five and the rest are LEFT EMPTY rather than filled with a
// second one. An empty slot is honest about a thin market. A second form is not.
const PROGRAM_SLOT_CAP = 1;
function programCapReached(held) { return (Number(held) || 0) >= PROGRAM_SLOT_CAP; }

// ── AND ONE BRAND IS NOT EVERY ATHLETE'S PROGRAM CARD ───────────────────────
//
// PROGRAM_SLOT_CAP is per athlete, so it says nothing about the roster. The
// social and national lanes are ranked almost identically for every athlete on
// a roster -- the index is the same, the fit scores barely move -- so the single
// highest-ranked brand with a program page wins the one program slot for
// EVERYBODY. On a nine-athlete roster that was Lenny & Larry's, nine times, on
// one night.
//
// The ceiling is about the RECIPIENT, not the roster, which is why it does not
// scale with athlete count: nine applications landing at one brand in one night
// from one agency reads as spam and burns the relationship for all nine. Two
// does not. A roster of 45 needs 23 distinct program brands to fill every slot,
// and if the index cannot supply them the later athletes get no program card --
// which is the right outcome. A program card is the weakest thing we make; an
// empty slot is honest, and a 45th application to one brand is not.
const PROGRAM_BRAND_NIGHTLY_MAX = parseInt(process.env.OUTREACH_PROGRAM_BRAND_MAX, 10) || 2;
function programBrandCapReached(placedForBrand) {
  return (Number(placedForBrand) || 0) >= PROGRAM_BRAND_NIGHTLY_MAX;
}
// The tally's key. Lowercased and squeezed so "Lenny & Larry's" and
// "Lenny and Larry's" cannot each spend the brand's whole allowance.
function programBrandKey(name) {
  return String(name || '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim() || null;
}

// `person` is the named decision maker the last door found for this brand
// (services/ownerNameSearch): the card names them and the DM opens with
// them. The job does not build this card without one (NAME_REQUIRED).
function buildProgramCard(cand, pitch, athleteName, ig, person) {
  const c = cand || {};
  const handle = (ig && ig.handle) ? ig.handle : null;
  const p = person && person.name ? person : null;
  const greet = p ? (() => { try { return require('./greetingGuard').salutationName(p.name); } catch (_) { return ''; } })() : '';
  return {
    brandKey: c.brand_key || null,
    brandName: c.brand_name || null,
    why: c.why || null,
    contactName: p ? _ownerName(p.name, c.brand_name) : null,
    contactTitle: p ? (p.title || null) : null,
    sourceNote: p
      ? `Named by a web search for "${p.query === 'owner' ? 'owner' : 'marketing director'}"${p.sourceUrl ? ' at ' + p.sourceUrl : ''}${c.offerSummary ? '. ' + c.offerSummary : ''}`
      : (c.offerSummary || null),
    affiliationScope: p ? 'search' : null,
    greetName: greet || null,
    // ON THE PROGRAM CARD TOO, not just on the ones the handle rescued. An agent
    // filling in a brand's form has nowhere to follow up; with the handle on the
    // card they can send the DM as well, from the same card, in the same minute.
    instagram: handle,
    instagramScope: handle ? (ig.scope || 'business') : null,
    phone: null,
    phoneAskFor: null,
    // A brand with a page is a form. A brand with only a handle is a DM. This is
    // the whole of the routing change -- everything else about the card is the same.
    channel: c.programUrl ? 'program' : 'dm',
    programUrl: c.programUrl || null,
    // Written the same way a DM is, by the same writer, under the same lint --
    // the ban on naming a price and the ban on inventing an athlete fact do not
    // relax because the lane changed.
    dmText: (pitch && pitch.message) ? pitch.message : writeDm(athleteName, c.brand_name, c.why, greet),
    angle: (pitch && pitch.angle) || null,
    angleKey: (pitch && pitch.angleKey) || null,
    categoryKey: (pitch && pitch.categoryKey) || null,
    ask: (pitch && pitch.ask) || null,
  };
}

// DM-able first: a card an agent can act on in ten seconds outranks one that
// needs a phone call, whatever else is true of it.
function sortCards(cards) {
  return (cards || []).slice().sort((a, b) => {
    const rank = (x) => (x && x.channel === 'dm' ? 0 : 1);
    return rank(a) - rank(b);
  });
}

// Which of the five slots are open. Only a QUEUED row holds a slot -- sent and
// skipped rows stay for outcome tracking but free their slot for the next run.
//
// opts.holds: which queued rows count against the five (EMAIL_FIVE_ON: only a
// verified email card). The rest stay on the agent's page and hold nothing, but
// their slot NUMBERS stay taken -- the unique index covers every queued row --
// so the open numbers returned skip them and may run past five
// (services/approvedBacklog already places cards above five the same way).
function slotsToFill(rows, opts = {}) {
  const queued = (rows || []).filter((r) => r && r.state === 'queued');
  const taken = new Set(queued.map((r) => Number(r.slot)));
  const out = [];
  if (typeof opts.holds !== 'function') {
    for (let s = 1; s <= SLOTS_PER_ATHLETE; s++) if (!taken.has(s)) out.push(s);
    return out;
  }
  const want = Math.max(0, SLOTS_PER_ATHLETE - queued.filter(opts.holds).length);
  for (let s = 1; out.length < want; s++) if (!taken.has(s)) out.push(s);
  return out;
}

// The cap, as an object rather than a number, so "can I afford this" is asked
// BEFORE the money is spent rather than discovered after.
function newBudget(capUsd, discoveryCapUsd, opts = {}) {
  const cap = typeof capUsd === 'number' ? capUsd : DEFAULT_AGENT_NIGHTLY_USD;
  let used = 0;
  // ── THE DISCOVERY POT IS SIZED BY THE ROSTER, AND SHARED LIKE THE OTHER ──
  //
  // A 30-athlete agent got 113 cards one night and 2 the next, and 28 of his
  // 30 athletes reported "0 tried". The lookup cap has had a per-athlete
  // share since the ordering bug was fixed (openFor, below); the discovery
  // pot shipped later WITHOUT one, as a flat $2 spent first-come. Two
  // athletes' cold-market scans drained it and the other twenty-eight were
  // told "the discovery pot is spent" before they were attempted at all.
  //
  // Two changes, and both are needed. The pot is sized from the roster, so a
  // 30-athlete agent is not handed a 3-athlete budget; and it is SHARED the
  // same way the lookup cap is, so the order of the roster query stops
  // deciding who gets a market. Every athlete on every roster is attempted.
  const rosterSize = Math.max(1, Number(opts.rosterSize) || 1);
  const discoveryCap = typeof discoveryCapUsd === 'number'
    ? discoveryCapUsd
    : Math.max(DISCOVERY_CAP_USD, rosterSize * DISCOVERY_PER_ATHLETE_USD);
  let discoveryUsed = 0;
  // ── THE WIDEN HAS ITS OWN ALLOWANCE ────────────────────────────────────────
  // A widen is estimated at $0.25. It used to come out of the athlete's SHARE
  // of the discovery pot, and the share is pot / roster: past eight athletes
  // it is under $0.25, so a 30-athlete roster never widened once, and the log
  // said "the discovery pot is spent" when the pot was nearly full. The widen
  // runs at most once per athlete per night, so it is budgeted per athlete,
  // outside the share: WIDEN_PER_ATHLETE_USD times the roster, a hard cap.
  const widenCap = typeof opts.widenCapUsd === 'number' ? opts.widenCapUsd : rosterSize * WIDEN_PER_ATHLETE_USD;
  let widenUsed = 0;
  let discoveryShare = Infinity;
  let discoveryShareUsed = 0;
  // Per-athlete share, so the ordering of the roster stops deciding who eats.
  let share = Infinity;
  let sharedUsed = 0;
  const b = {
    cap: () => cap,
    spent: () => used,
    remaining: () => Math.max(0, cap - used),
    spend: (amount) => { used += (amount || 0); sharedUsed += (amount || 0); return used; },

    // ── ALLOCATED, NOT FIRST-COME-FIRST-SERVED ─────────────────────────────
    // The first athletes processed used to spend the whole cap and the last ones
    // got "budget cap reached" -- which is not a budget, it is a race decided by
    // the ORDER BY on the roster query. Each athlete now gets a share of what is
    // left, computed from how many are still to come.
    //
    // It is a SHARE, NOT A RESERVATION: an athlete who needs less leaves the rest
    // in the pot, because the next call recomputes against the true remaining.
    // So a cheap night for the first three genuinely funds the last three.
    openFor: (athletesRemaining) => {
      const n = Math.max(1, Number(athletesRemaining) || 1);
      share = Math.max(0, cap - used) / n;
      sharedUsed = 0;
      // The discovery pot is shared on exactly the same terms, and for the
      // same reason: whoever the roster query happens to return first must
      // not be able to spend the night's discovery on their own market.
      discoveryShare = Math.max(0, discoveryCap - discoveryUsed) / n;
      discoveryShareUsed = 0;
      return share;
    },
    shareLeft: () => Math.max(0, share - sharedUsed),
    shareOf: () => share,
    // Affordable against BOTH the agent's cap and this athlete's share.
    canSpend: (amount) => {
      const a = amount || 0;
      if (used + a > cap + 1e-9) return false;
      return sharedUsed + a <= share + 1e-9;
    },
    // The cap is a hard stop; a share is not. When the roster is nearly done and
    // money is left over, the last athlete should be allowed to use it rather
    // than leave it unspent on principle.
    canSpendFromPot: (amount) => used + (amount || 0) <= cap + 1e-9,

    // ── DISCOVERY IS A SEPARATE POT ──────────────────────────────────────────
    // Cold-market scans and widens come out of DISCOVERY_CAP_USD, not the
    // lookup cap and not the athlete's share. Finding businesses must never
    // compete with reaching the ones already found -- and a widen that quietly
    // ate the share was how one athlete's thin market emptied the next one's
    // morning. Booked, so it is on the run row and the shift report.
    discoveryCap: () => discoveryCap,
    discoverySpent: () => discoveryUsed,
    discoveryShareLeft: () => Math.max(0, discoveryShare - discoveryShareUsed),
    // Affordable against BOTH the night's pot and THIS athlete's share of it.
    // A share is not a reservation: an athlete who scans cheaply leaves the
    // rest in the pot, and the next openFor recomputes against what is really
    // left, so a thin first half genuinely funds the second.
    canSpendDiscovery: (amount) => {
      const a = amount || 0;
      if (discoveryUsed + a > discoveryCap + 1e-9) return false;
      return discoveryShareUsed + a <= discoveryShare + 1e-9;
    },
    // The pot is a hard stop; the share is not. The last athletes may use what
    // the roster left behind rather than leave it unspent on principle.
    canSpendDiscoveryFromPot: (amount) => discoveryUsed + (amount || 0) <= discoveryCap + 1e-9,
    spendDiscovery: (amount) => { discoveryUsed += (amount || 0); discoveryShareUsed += (amount || 0); return discoveryUsed; },
    // Why canSpendDiscovery said no, in words that are true: the athlete's
    // share, or the night's pot. Never "the pot is spent" when it is not.
    discoveryRefusal: (amount) => {
      const a = amount || 0;
      if (discoveryUsed + a > discoveryCap + 1e-9) return `the night's discovery pot is spent ($${discoveryUsed.toFixed(2)} of $${discoveryCap.toFixed(2)})`;
      return `this athlete's discovery share is $${Math.max(0, discoveryShare - discoveryShareUsed).toFixed(2)} and this costs about $${a.toFixed(2)} `
        + `(pot $${discoveryUsed.toFixed(2)} of $${discoveryCap.toFixed(2)} used)`;
    },
    // The widen's own allowance (see widenCap above).
    widenCap: () => widenCap,
    widenSpent: () => widenUsed,
    canSpendWiden: (amount) => widenUsed + (amount || 0) <= widenCap + 1e-9,
    spendWiden: (amount) => { widenUsed += (amount || 0); return widenUsed; },

    // ── ONE ATHLETE'S VIEW, FOR ATHLETES RUN SIDE BY SIDE ──────────────────
    // openFor() keeps ONE current share on the budget: right while athletes
    // run one at a time, wrong when several run at once (each would reset the
    // others' share). lane(n) gives one athlete its OWN share of what is left
    // -- the pot less what the athletes already running still hold, divided by
    // the athletes not yet started, this one included -- with its own
    // counters, charging the same pot. Everything about the pot (cap, spent,
    // remaining, discovery and widen pots) is the pot's. close() hands back
    // what the lane did not use, for the athletes still to start.
    lane: (athletesRemaining) => {
      const n = Math.max(1, Number(athletesRemaining) || 1);
      const lShare = Math.max(0, cap - used - held.lookup) / n;
      const lDisc = Math.max(0, discoveryCap - discoveryUsed - held.discovery) / n;
      let lUsed = 0, lDiscUsed = 0, open = true;
      held.lookup += lShare; held.discovery += lDisc;
      const L = {
        ...b,
        openFor: () => lShare,
        spend: (amount) => { const a = amount || 0; used += a; lUsed += a; if (open) held.lookup = Math.max(0, held.lookup - a); return used; },
        mine: () => lUsed,
        shareLeft: () => Math.max(0, lShare - lUsed),
        shareOf: () => lShare,
        canSpend: (amount) => {
          const a = amount || 0;
          if (used + a > cap + 1e-9) return false;
          return lUsed + a <= lShare + 1e-9;
        },
        discoveryShareLeft: () => Math.max(0, lDisc - lDiscUsed),
        canSpendDiscovery: (amount) => {
          const a = amount || 0;
          if (discoveryUsed + a > discoveryCap + 1e-9) return false;
          return lDiscUsed + a <= lDisc + 1e-9;
        },
        spendDiscovery: (amount) => { const a = amount || 0; discoveryUsed += a; lDiscUsed += a; if (open) held.discovery = Math.max(0, held.discovery - a); return discoveryUsed; },
        discoveryRefusal: (amount) => {
          const a = amount || 0;
          if (discoveryUsed + a > discoveryCap + 1e-9) return `the night's discovery pot is spent ($${discoveryUsed.toFixed(2)} of $${discoveryCap.toFixed(2)})`;
          return `this athlete's discovery share is $${Math.max(0, lDisc - lDiscUsed).toFixed(2)} and this costs about $${a.toFixed(2)} `
            + `(pot $${discoveryUsed.toFixed(2)} of $${discoveryCap.toFixed(2)} used)`;
        },
        close: () => {
          if (!open) return;
          open = false;
          held.lookup = Math.max(0, held.lookup - Math.max(0, lShare - lUsed));
          held.discovery = Math.max(0, held.discovery - Math.max(0, lDisc - lDiscUsed));
        },
      };
      return L;
    },
    held: () => ({ ...held }),
  };
  // What the lanes still running hold of the pot, unspent (see lane()).
  const held = { lookup: 0, discovery: 0 };
  return b;
}

// ── WHAT A LOOKUP ACTUALLY COST ──────────────────────────────────────────────
// Priced from what the lookup really did, not from a flat ceiling.
//
//   web search   $10 per 1,000 searches, so $0.01 each. This dominates.
//   model call   Haiku with a small prompt and a short structured answer. At
//                Haiku 4.5 rates and the sizes this path sends, a few tenths of
//                a cent; $0.003 is a deliberate over-estimate so the figure
//                never flatters itself.
//
// It is an ESTIMATE FROM REAL COUNTS, which is a different thing from both a
// measured invoice and a guess: the counts are exact, the unit prices are the
// published rates. Anyone reconciling against a bill should expect it to be
// slightly high rather than slightly low.
const USD_PER_WEB_SEARCH = 0.01;
const USD_PER_AI_CALL = 0.003;
// Google Places Nearby Search, list price. Places was never metered anywhere --
// not on the Deal Scan COST line, not against the nightly cap -- so a cold
// market build (1 geocode + 8 types x up to 3 pages) was invisible money. It
// is now a named rate on the meter, so it appears on the log line and is
// booked against the discovery ceiling like the searches are.
const USD_PER_PLACES_REQUEST = parseFloat(process.env.USD_PER_PLACES_REQUEST) || 0.032;

function priceOf(meter) {
  if (!meter) return 0;
  const web = Number(meter.webSearches) || 0;
  const ai = Number(meter.aiCalls) || 0;
  const places = Number(meter.placesCalls) || 0;
  return Math.round((web * USD_PER_WEB_SEARCH + ai * USD_PER_AI_CALL + places * USD_PER_PLACES_REQUEST) * 10000) / 10000;
}

// ── FIVE EVERY MORNING ───────────────────────────────────────────────────────
//
// THE HONEST STOP. When the ladder is exhausted short of five, the athlete's
// note is a sentence with counts -- how many tried this week, how many were
// reachable, how many widens -- and what to do next. Not "none passed the bar".
//
// ── THE OUTCOME-DRIVEN FILL: FIVE, OR A CEILING ─────────────────────────────
// The fill runs until the athlete holds SLOTS_PER_ATHLETE approvable cards. It
// stops for one of three things only, and says which:
//   time   ATHLETE_TIME_CEILING_MS spent on this athlete tonight
//   cost   ATHLETE_COST_CEILING_USD spent on this athlete's lookups and scans
//   ladder every rung of LADDER tried and nothing new came back
// There is NO candidate-count stop and NO pass-rate stop (passRateStop is
// gone): a rejection pulls a replacement, and a rung is left only when it
// has nothing new. The agent's nightly cap is sized to the roster times this
// ceiling, so it never binds before an athlete's own ceiling does.
// THE COST CEILING. The best night on record was 187 cards for $7.73, about
// 4 cents a card all-in (rejections included), so five cards is ~$0.21 at
// that night's pass rate. A thin market costs more: at 1 in 12 reachable the
// loop chews ~50 candidates, ~$1.50-$2.00 of lookups. $2.50 reaches five in a
// market that thin with room to spare; it is a ceiling, not a spend -- an
// athlete stops the moment they hold five.
const ATHLETE_TIME_CEILING_MS = parseInt(process.env.OUTREACH_ATHLETE_TIME_CEILING_MS, 10) || 8 * 60 * 1000;
const ATHLETE_COST_CEILING_USD = parseFloat(process.env.OUTREACH_ATHLETE_COST_CEILING_USD) || 2.50;
// EMAIL_FIVE_ON: 25 minutes, not 8 (jobs/outreachQueue fillAthlete). The cost
// ceiling above is the same either way. Was 15: on Nov 30 2026 five athletes
// stopped short of five on this limit with half of the night's Hunter
// allowance (243 of 500) unspent. Time was the binding limit, not credits.
const FIVE_TIME_CEILING_MS = parseInt(process.env.OUTREACH_FIVE_TIME_CEILING_MS, 10) || 25 * 60 * 1000;
// Where the replacements come from, in order. The bar never moves; only the
// place the next candidate is drawn from does.
//   local          the athlete's market pool at the normal radius (the slate, re-drawn)
//   local-wide     the market refill and the widen into neighbouring towns
//   places-refresh a fresh Places build of the market at the next ring
//   social         social / DTC brands matched to the athlete's reach
//   national       national brands with disclosed NIL deals
//   hometown       the athlete's hometown market
const LADDER = ['local', 'local-wide', 'places-refresh', 'social', 'national', 'hometown'];

// The three-nights-then-pause backoff stays as the outer stop, unchanged.
// A separate pot for DISCOVERY -- cold-market scans and widens -- so finding
// businesses never competes with reaching them. Per agent per night, alongside
// the $8 lookup cap, not inside it.
const DISCOVERY_CAP_USD = parseFloat(process.env.OUTREACH_QUEUE_DISCOVERY_USD) || 2.00;
// What one athlete is guaranteed to be able to spend finding a market. The
// night's pot is the larger of the flat cap and this times the roster, so a
// big roster is not handed a small roster's budget -- which is what left 28
// of 30 athletes untried on a single night.
const DISCOVERY_PER_ATHLETE_USD = parseFloat(process.env.OUTREACH_QUEUE_DISCOVERY_PER_ATHLETE_USD) || 0.12;
// The widen's allowance per athlete per night (one widen, estimated $0.25),
// outside the discovery share so it runs at any roster size.
const WIDEN_PER_ATHLETE_USD = parseFloat(process.env.OUTREACH_QUEUE_WIDEN_PER_ATHLETE_USD) || 0.30;

// The sentence an agent reads on an empty tab when a market is genuinely worked
// out. Counts, a place, and a next step -- because "none passed the bar" tells
// them nothing they can act on.
function workedOutNote({ athleteName, market, triedWeek, reachableWeek, widenedWeek, filled, wanted } = {}) {
  const who = athleteName || 'this athlete';
  const where = market ? `${market} is worked out for ${who}` : `${who}'s local market is worked out`;
  const tried = Number(triedWeek) || 0, reach = Number(reachableWeek) || 0, wid = Number(widenedWeek) || 0;
  const parts = [`${where}: ${tried} business${tried === 1 ? '' : 'es'} tried this week`];
  parts.push(reach ? `${reach} reachable, all pitched` : 'none reachable');
  if (wid) parts.push(`widened ${wid} time${wid === 1 ? '' : 's'}`);
  const got = Number(filled) || 0, want = Number(wanted) || 0;
  const tonight = want ? (got ? ` ${got} of ${want} slots filled tonight.` : ` Nothing new tonight.`) : '';
  return parts.join(', ') + '.' + tonight
    + ' Next: add a hometown, or a brand they already know, and the night has somewhere new to look.';
}

// Roll a night's lookups into the per-athlete figure the audit asked for.
//
// FREE MEANS COST NOTHING, NOT "the contacts boolean was true". `paid` used to
// filter on `x.cached`, a per-brand flag that was undefined on every row for as
// long as it existed -- so paidLookups equalled lookups, cachedLookups was
// always zero, and perPaidLookupUsd divided by the wrong denominator. A lookup
// that cost $0 is free whatever any flag says, and one that cost something is
// not free even if part of it was served from cache.
function costSummary(spendLogs) {
  const flat = [].concat(...(spendLogs || []).filter(Boolean));
  const paid = flat.filter((x) => x && Number(x.cost) > 0);
  const total = flat.reduce((n, x) => n + (Number(x.cost) || 0), 0);
  const athletes = (spendLogs || []).filter((l) => Array.isArray(l) && l.length).length;
  // The authoritative cache measurement: every read a lookup made, not one
  // boolean about one lane. A single lookup reads contacts, places, siteemail
  // and the ladder's rows, so these are counts rather than a yes/no.
  const hits = flat.reduce((n, x) => n + (Number(x.cacheHits) || 0), 0);
  const misses = flat.reduce((n, x) => n + (Number(x.cacheMisses) || 0), 0);
  const reads = hits + misses;
  // Lookups the meter could not measure at all, charged the ceiling. Reported
  // rather than folded in, because a ceiling charge is a failed measurement and
  // an average that hides them is flattering itself.
  const unmetered = flat.filter((x) => x && x.metered === false).length;
  return {
    lookups: flat.length,
    paidLookups: paid.length,
    // Cost nothing: every read it made was a hit.
    freeLookups: flat.length - paid.length,
    // Kept under the old name so nothing downstream breaks, now meaning the same
    // thing the name always claimed.
    cachedLookups: flat.length - paid.length,
    cacheReads: reads, cacheHits: hits, cacheMisses: misses,
    cacheHitPct: reads ? Math.round((hits / reads) * 1000) / 10 : null,
    unmeteredLookups: unmetered,
    totalUsd: Math.round(total * 10000) / 10000,
    perPaidLookupUsd: paid.length ? Math.round((total / paid.length) * 10000) / 10000 : 0,
    perAthleteUsd: athletes ? Math.round((total / athletes) * 10000) / 10000 : 0,
    athletes,
  };
}

function slotSkipReason(budget, projected) {
  // Says WHICH limit stopped it. "Budget cap reached" was reported when the
  // agent's whole cap was gone AND when this athlete had merely used their share,
  // which are different problems: the first needs a bigger cap, the second needs
  // nothing at all because the money is still there for whoever comes next.
  const capGone = !budget.canSpendFromPot || !budget.canSpendFromPot(projected || 0);
  if (capGone) {
    return 'left empty: the night\'s cap is spent ($' + budget.spent().toFixed(2)
      + ' of $' + budget.cap().toFixed(2) + ', next lookup ~$' + Number(projected || 0).toFixed(2) + ')';
  }
  return 'left empty: this athlete used their share of tonight\'s budget ($'
    + Number(budget.shareOf ? budget.shareOf() : 0).toFixed(2) + '), and the rest is held for the others';
}

// Sent more than three days ago and never answered. A card sent yesterday is not
// late, and one already answered is done.
function waitingOnYou(rows, nowMs) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const cutoff = now - WAITING_AFTER_DAYS * 86400000;
  return (rows || []).filter((r) => r && r.state === 'sent' && !r.outcome
    && r.sent_at && Date.parse(r.sent_at) <= cutoff);
}

// ── WHO IS BEING FILLED RIGHT NOW ────────────────────────────────────────────
// An on-demand fill runs for a minute or three. Until it lands, an athlete
// with no cards looks exactly like an athlete the night found nothing for, so
// the page shows "finding businesses" for the ones that are actually being
// worked. In-process state: the fill runs in this process, and a restart
// clears it along with the fill it was describing.
const _filling = new Map();
function markFilling(athleteId) { if (athleteId) _filling.set(String(athleteId), Date.now()); }
function unmarkFilling(athleteId) { _filling.delete(String(athleteId)); }
function isFilling(athleteId) { return _filling.has(String(athleteId)); }
function fillingIds() { return [..._filling.keys()]; }
function fillingSince(athleteId) { return _filling.get(String(athleteId)) || null; }

// ── NO CARD FOR A BUSINESS THE SEND WOULD STOP ─────────────────────────────
// The compliance gate ran only at SEND (closer -> compliance.evaluate). The
// nightly fill never asked, so a brewery became a card and sat in a college
// athlete's queue until someone pressed send: Sea Dog Brewing, Holy City
// Brewing, Connecticut Valley Brewing and Lolo Peak Brewery were on agents'
// screens. The name had always said brewing; nothing read it before the card.
//
// The same classifier and the same age rule as the send (compliance.
// classifyBusiness, ageFrom, severityFor), so the fill and the gate cannot
// disagree about what is restricted. Anything the send would BLOCK or HOLD for
// this athlete is not made into a card: a held card is one the agent cannot
// send without a compliance review, and a brewery is not a card to review.
// Returns null, or { key, label, severity, why }.
const RESTRICTED_AT_FILL = new Set(['alcohol', 'tobacco', 'cannabis', 'gambling', 'firearms', 'adult', 'collective', 'not-a-sponsor']);
// opts.defer: at the name check BEFORE the Places lookup, a collective hit
// that only lacks a category ("Blue Collective", no category yet) is left to
// the check after the lookup, where Google's type decides; if there is still
// no category then, it is a collective and it is refused.
function restrictedFor(brandName, place, athleteData, now, opts = {}) {
  const C = require('./compliance');
  const a = athleteData || {};
  const over18 = a.over18 === true || a.over18 === 'true' ? true : (a.over18 === false || a.over18 === 'false' ? false : undefined);
  const age = C.ageFrom(a.dob || null, now, { over18, pro: a.athleteType === 'pro' });
  const ev = place ? { types: place.types || [], primaryType: place.primaryType || null,
    primaryTypeDisplayName: place.primaryTypeDisplayName || null } : { types: [] };
  const { hits } = C.classifyBusiness(brandName, ev);
  for (const h of hits) {
    // Supplements are held by design for a person to decide (NCAA banned-
    // substance risk), not a restricted trade: they stay cards and the send
    // holds them for review, as before. Every other category is refused here.
    if (!RESTRICTED_AT_FILL.has(h.key)) continue;
    if (opts.defer && h.key === 'collective' && h.needsCategory) continue;
    const severity = C.severityFor(h.key, age);
    if (severity === 'block' || severity === 'hold') {
      return { key: h.key, label: h.label, severity, why: `${h.label} (${h.basis}); the send would ${severity} it for this athlete` };
    }
  }
  return null;
}

module.exports = {
  restrictedFor, RESTRICTED_AT_FILL,
  markFilling, unmarkFilling, isFilling, fillingIds, fillingSince,
  passesBar, _whatWeGot, buildCard, sortCards, slotsToFill, newBudget, slotSkipReason,
  inboxOf, emailRowsOf, SENDABLE_EMAIL_KINDS, addressIsTheirs, addressKind, channelFor, subjectFor, routeOf, genericRowsOf,
  priceOf, costSummary, USD_PER_WEB_SEARCH, USD_PER_AI_CALL, USD_PER_PLACES_REQUEST,
  workedOutNote, DISCOVERY_CAP_USD, DISCOVERY_PER_ATHLETE_USD, WIDEN_PER_ATHLETE_USD,
  ATHLETE_TIME_CEILING_MS, ATHLETE_COST_CEILING_USD, LADDER,
  passesProgramBar, buildProgramCard, programCapReached, PROGRAM_SLOT_CAP,
  programBrandCapReached, programBrandKey, PROGRAM_BRAND_NIGHTLY_MAX,
  waitingOnYou, writeDm, askFirstName, namedRows, greetNameOf, greetRowOf, ensureGreeting, emailNoteOf,
  cardNameProblem, personNameProblem, greetingProblem, greetingWho,
  pauseRelease, pausedUntilNote, PAUSE_RETRY_DAYS,
  prescreen, placesFacts, pausedNote,
  DEFAULT_AGENT_NIGHTLY_USD, MAX_ATTEMPTS_PER_SLOT, SLOTS_PER_ATHLETE,
  WAITING_AFTER_DAYS, OUTCOMES,
  NIGHTLY_SLOTS, DEFAULT_ONDEMAND_USD, BACKOFF_NIGHTS, FIVE_TIME_CEILING_MS,
  EXPIRE_AFTER_DAYS, EXPIRE_COOLDOWN_DAYS,
};
