'use strict';
// HOME IS ONE JOB: APPROVE TODAY'S OUTREACH.
//
// Athlete tabs, that athlete's cards, one approve. A card is three lines --
// the business, the person, and one sentence on why this pairing. Everything
// else that used to live on Home moved or went: the shift-report headline,
// coverage counts, the ready-to-send list, the weekly floor, the admin
// dropdown, the fill button. The rule they went by: if an agent who has never
// seen the codebase cannot understand it in three seconds, it does not belong.
//
// ── THE WHY SENTENCE IS DERIVED, NEVER GENERATED ────────────────────────────
//
// There is no model call anywhere in this file, and that is a decision rather
// than an optimisation. Two reasons:
//
//   PAYING TWICE. The reasoning already exists. brand_match_scores.reasoning is
//   why the Scout paired this brand with this athlete; outreach_queue.why is why
//   the card was built; the pitch body is that reasoning already written out for
//   a human. Asking a model to summarise them buys nothing we do not hold.
//
//   DRIFT. A generated summary is a second, independent statement about the
//   pairing. It can disagree with the pitch it sits above -- and the agent
//   approves on the strength of the summary while the business receives the
//   pitch. A derived sentence cannot drift from its source because it IS its
//   source, trimmed.
//
// PREFERENCE ORDER, richest first:
//   1. the pitch's opening line   -- what the business will actually read
//   2. the stored match reasoning -- why the pairing was made
//   3. the card's own `why`       -- why the card was built
// Two and three are combined when neither is substantial alone. Nothing is
// invented: a card with no usable source shows two lines, not a filled-in one.

// ── TWO TABLES, ONE QUEUE ───────────────────────────────────────────────────
// Home used to read outreach_logs and nothing else, so it showed the 18% of a
// night's work that is emailable and hid the rest. The nightly job writes call
// and DM cards into outreach_queue and has no email branch at all. Which table a
// card came from is not a fact about the agent's morning; it is an accident of
// which code path produced it.
//
// Everything about WHICH cards count, in what order, and which business wins
// when both tables hold one, lives in ./actionable -- shared with the shift
// report so the page and the email cannot print different numbers for one pile.
const A = require('./actionable');
const SG = require('./sendGate');

// Home shows five cards per athlete and no more, whatever the channel. The cap
// of five that already existed is on outreach_queue -- the RESEARCH pile --
// while drafts live in outreach_logs with no cap at all, so a roster nobody
// worked for a fortnight arrived at Home with 14 and 63 cards on two athletes.
// A page carrying 63 decisions is not a page carrying one.
const SHOWN_MAX = parseInt(process.env.HOME_CARDS_PER_ATHLETE, 10) || 5;

// OVER-FETCH, WITH A CEILING. The gate below throws cards away -- no address, a
// bounced one, one the verifier called undeliverable -- so fetching exactly five
// would hand back three. Fetching to backfill is right; fetching without a
// ceiling is how one athlete's page starts addressing and verifying a pile of
// sixty. Three slates is the compromise: enough that a normal night still fills
// the page, few enough that the worst case is bounded and knowable.
const FETCH_MAX = Math.min(
  parseInt(process.env.HOME_FETCH_MULTIPLIER, 10) || 3, 6) * SHOWN_MAX;

// A page load, not a batch job. The whole addressing pass gets this long and
// then reports what it has.
const ATTACH_DEADLINE_MS = parseInt(process.env.HOME_ATTACH_DEADLINE_MS, 10) || 2500;

// ── HOW LONG AGO THAT RUN WAS ───────────────────────────────────────────────
// "Last night" is a claim about a date, and the last run row is not always last
// night: a paused athlete's roster can go days between rows, and after an outage
// the newest row is whenever the job last completed. Six athletes once read one
// empty page for nine consecutive days. Saying "last night" over a nine-day-old
// row would have been the product lying about how stale its own answer is.
//
// run_date is a DATE, which node-postgres hands back as a Date at local midnight
// or as 'YYYY-MM-DD'. Both are compared as calendar days, never as instants.
function runAgeNote(runDate, now) {
  if (!runDate) return null;
  const day = (v) => {
    if (v instanceof Date) return Date.UTC(v.getFullYear(), v.getMonth(), v.getDate());
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : NaN;
  };
  const a = day(runDate), b = day(now || new Date());
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  const days = Math.round((b - a) / 86400000);
  if (days <= 0) return 'Tonight’s run';
  if (days === 1) return 'Last night';
  return days + ' nights ago';
}

// Three states, three different sentences, and only one of them is entitled to
// say anything about the business's mail server.
function verifyNote(v) {
  if (!v) return 'Not checked yet';
  if (v.result === 'valid') return 'Mailbox confirmed';
  if (v.result === 'unknown' && v.source === 'hunter') {
    return 'Not confirmed — this domain accepts all mail, so no check can tell';
  }
  return 'Not checked yet';
}

const MIN_USEFUL = 40;       // shorter than this says nothing an agent can act on
const MAX_LEN = 220;         // longer than this is not a three-second read

// Openers that are throat-clearing rather than a reason. If the first sentence
// is one of these the next one is taken instead.
const FILLER_RE = /^(hi|hey|hello|dear|good (morning|afternoon|evening))\b|^i hope\b|^hope (you|this)\b|^my name is\b|^i'?m reaching out\b|^just reaching out\b|^i wanted to reach\b/i;

function websiteOf(email) {
  const m = /@([a-z0-9.-]+\.[a-z]{2,})$/i.exec(String(email || '').trim());
  if (!m) return null;
  try { if (require('./emailTier').isFreeMail(email)) return null; } catch (_) { return null; }
  return 'https://' + m[1].toLowerCase().replace(/^www\./, '');
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&rsquo;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

// Split on sentence ends, but not on the dot in "Liquid I.V." or "Mr. Horn".
function sentences(text) {
  return String(text || '')
    .split(/(?<![A-Z])(?<!\b[A-Z][a-z])(?<=[.!?])\s+(?=[A-Z0-9"'])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function tidy(s) {
  let out = String(s || '').replace(/\s+/g, ' ').trim();
  if (!out) return null;
  if (out.length > MAX_LEN) {
    // Cut at the last sentence end inside the limit, else the last word. Never
    // mid-word, and never with an ellipsis pretending there is more to read.
    const slice = out.slice(0, MAX_LEN);
    const stop = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('? '), slice.lastIndexOf('! '));
    out = stop > MIN_USEFUL ? slice.slice(0, stop + 1) : slice.slice(0, slice.lastIndexOf(' ')) + '…';
  }
  if (!/[.!?…]$/.test(out)) out += '.';
  return out;
}

// The first sentence of the pitch that is actually about the business.
//
// LINES FIRST, THEN SENTENCES. A greeting ends in a COMMA, not a full stop, so
// splitting the pitch on sentence punctuation alone glues "Hi Chris," onto the
// first real sentence -- the whole thing then trips the filler test and a
// perfectly good pitch line falls through to the weaker stored `why`. stripHtml
// already turns each <p> into its own line, which is exactly the boundary a
// greeting sits on.
function fromPitch(bodyHtml) {
  const text = stripHtml(bodyHtml);
  if (!text) return null;
  const units = text.split('\n').flatMap((line) => sentences(line));
  for (const s of units.slice(0, 6)) {
    if (s.length < MIN_USEFUL) continue;
    if (FILLER_RE.test(s)) continue;
    return tidy(s);
  }
  return null;
}

// why + reasoning, whichever carries more. Combined only when neither stands up
// on its own, and only when they are not saying the same thing twice.
function fromStored(why, reasoning) {
  const a = tidy(why), b = tidy(reasoning);
  if (a && b) {
    const overlap = a.toLowerCase().slice(0, 30) === b.toLowerCase().slice(0, 30);
    if (overlap) return a.length >= b.length ? a : b;
    if (Math.max(a.length, b.length) >= MIN_USEFUL * 2) return a.length >= b.length ? a : b;
    return tidy(a.replace(/[.!?]$/, '') + '. ' + b);
  }
  return a || b || null;
}

// { text, from } -- `from` names the source so a bad sentence is traceable to
// the row that produced it rather than guessed at.
function deriveWhy(card) {
  const c = card || {};
  const pitch = fromPitch(c.body_html);
  if (pitch) return { text: pitch, from: 'pitch' };
  const stored = fromStored(c.why, c.reasoning);
  if (stored) return { text: stored, from: c.why && c.reasoning ? 'why+match' : (c.why ? 'why' : 'match') };
  return { text: null, from: null };
}

// ── The payload Home renders ────────────────────────────────────────────────
// One query per concern, no per-card work. Athletes carry their own count so the
// tabs need nothing else; cards are only built for the athlete being shown.
async function buildHome(pool, agentId, opts = {}) {
  // A SWALLOWED QUERY MUST NOT LOOK LIKE AN EMPTY QUEUE. Every read here is
  // wrapped, and a wrapped read that throws returns [] -- which renders as
  // "nothing to approve today", the same thing a genuinely clear morning
  // renders. One typo in a column name and the agent is told there is no work.
  // Errors are collected and returned so the page can say the difference.
  const errs = [];
  const q = async (label, sql, params) => {
    try { return (await pool.query(sql, params)).rows; } catch (e) {
      console.error('[home] ' + label + ': ' + e.message);
      errs.push(label + ': ' + e.message);
      return [];
    }
  };

  const roster = await q('athletes',
    `SELECT a.id, a.data->>'name' AS name, a.data->>'school' AS school,
            a.data->>'dob' AS dob,
            -- The over-18 checkbox that replaced the date-of-birth requirement.
            -- Without it here, who.over18 is undefined and the blocker below
            -- fires for every athlete who answered the question the new way.
            a.data->>'over18' AS over18,
            -- A pro is an adult: the compliance gate already treats them so
            -- (compliance.ageFrom, pro). Dec 2 2026: Jamond Dubose's four NFL
            -- players were blocked here for "no age on file".
            COALESCE(a.data->>'athleteType', a.athlete_type) AS athlete_type,
            -- The teammate who works the athlete (services/teamSender).
            a.point_member_id AS worked_by
       FROM athletes a
      WHERE a.agent_id = $1
      ORDER BY a.created_at ASC`, [agentId]);

  // WHICH ATHLETE TO OPEN ON needs the same answer as the tab counts, and the
  // tab counts are no longer a COUNT(*) this file can write: an actionable card
  // is one that passed a channel-aware gate, and the count that ignored that gate
  // was the reason a tab said 63 over a page showing five. This is the one read
  // that decides both -- and the identical read the shift report makes.
  const roll = await A.countActionable(pool, agentId).catch((e) => {
    errs.push('counts: ' + e.message);
    return { total: 0, byChannel: {}, program: 0, perAthlete: new Map(), withheld: [], errors: [] };
  });
  for (const e of (roll.errors || [])) errs.push(e);
  const pendingOf = (id) => (roll.perAthlete.get(id) || {}).total || 0;

  // A TEAMMATE SEES THE ATHLETES THEY WORK FIRST (services/teamSender), and
  // opens on one of theirs; everyone else's follow in the usual order.
  const _me = opts.memberId ? String(opts.memberId) : null;
  const athletes0 = roster.map((a) => ({ ...a, pending: pendingOf(a.id), followUps: (roll.perAthlete.get(a.id) || {}).followUps || 0 }));
  const athletes = _me ? athletes0.filter((a) => String(a.worked_by || '') === _me).concat(athletes0.filter((a) => String(a.worked_by || '') !== _me)) : athletes0;

  const selected = opts.athleteId
    || (athletes.find((a) => a.pending > 0) || athletes[0] || {}).id
    || null;

  // ── ADDRESS THE DRAFTS BEFORE JUDGING THEM ────────────────────────────────
  //
  // THIS IS A WORKAROUND. It is not the fix, and it should not be allowed to
  // become one by sitting here quietly. See docs/known-issues.md, "Draft
  // addressing races the contact ladder".
  //
  // The root cause is ordering, not this file. draftPrewarm.draftOne calls
  // draftAddress.lookupOne AFTER its model call -- five to fifteen seconds in --
  // while ladderPrewarm.warmOne, the only thing that runs the deep lookup that
  // WRITES the siteemail row that lookupOne reads, takes about thirty. Both are
  // fired at the same moment after the scan response. So the draft reads the
  // cache before the ladder has written to it, and is born with no address. On
  // top of that ladderPrewarm only warms TOP_N = 3 cards per lane while
  // draftPrewarm drafts 12, so nine of every twelve never had an address source
  // created for them at all.
  //
  // IT RUNS FIRST, AND ONLY ON EMAIL DRAFTS. Before, because the gate below
  // rejects an addressless draft and attach is what supplies the address; only
  // on email, because a call card never wanted one and spending a verification
  // credit looking for it is spending the account's month on nothing.
  //
  // OLDEST FIRST. The budget is three lookups an athlete a day, so this chooses
  // which drafts get them. Oldest is the same tie-break the ranking uses and the
  // same intent as the starvation promotion: the pile's tail is what goes unseen.
  // Which of this agent's athletes are held, how long, and when the automatic
  // retry comes back. Read here so Home can offer the action rather than only
  // state a reason.
  let paused = [];
  try {
    const PQ = require('./outreachQueue');
    const pr = await pool.query(
      `SELECT s.athlete_id, s.consecutive_failures, s.paused_reason, s.paused_at,
              a.data->>'name' AS athlete_name
         FROM outreach_queue_athlete_state s
         JOIN athletes a ON a.id = s.athlete_id
        WHERE a.agent_id = $1 AND s.paused_at IS NOT NULL`, [agentId]);
    paused = (pr.rows || []).map((p) => {
      const rel = PQ.pauseRelease(p);
      return {
        athleteId: p.athlete_id, athleteName: p.athlete_name || null,
        reason: p.paused_reason || PQ.pausedNote(p.consecutive_failures),
        days: rel.days, nextRetryAt: rel.nextRetryAt,
        retryNote: PQ.pausedUntilNote(rel), canResume: true,
      };
    });
  } catch (e) { errs.push('paused: ' + e.message); }

  // ── WHY THIS ATHLETE HAS NOTHING ──────────────────────────────────────────
  //
  // outreach_queue only ever holds a row for a business that PASSED the bar. An
  // athlete the job worked all night and found nothing for leaves NO ROW THERE
  // AT ALL, so an empty page for them and an empty page for an athlete nobody
  // ran are indistinguishable from the queue alone. Both rendered as "slots
  // full", which is the one thing neither of them means.
  //
  // The answer already exists. fillAthlete computes the sentence -- "4
  // businesses tried, none passed the bar" -- and fillAgent persists it, per
  // athlete, in outreach_queue_runs.details. It was written every night and read
  // by nothing an agent can see. This reads it back.
  //
  // NEWEST ROW, NOT TODAY'S ROW. A run that has not happened yet must not blank
  // out the last thing we know; the age is reported alongside so a nine-day-old
  // answer cannot pass itself off as this morning's.
  let lastRun = null;
  if (selected) {
    try {
      const rr = await pool.query(
        `SELECT run_date, details, finished_at FROM outreach_queue_runs
          WHERE agent_id = $1 ORDER BY run_date DESC LIMIT 1`, [agentId]);
      const row = rr.rows[0];
      if (row) {
        const list = Array.isArray(row.details) ? row.details : [];
        const mine = list.find((x) => x && x.athleteId === selected) || null;
        lastRun = {
          date: row.run_date,
          when: runAgeNote(row.run_date, new Date()),
          finished: !!row.finished_at,
          // NULL WHEN THE ATHLETE IS NOT IN THAT RUN, which is its own fact: the
          // run happened and did not include them. Reported as `ran: false`
          // rather than as a missing reason, because they are not the same and
          // the page must not invent a cause for a night nobody worked.
          ran: !!mine,
          note: (mine && mine.note) || null,
          emptyReason: (mine && mine.emptyReason) || null,
          filled: (mine && mine.filled) || 0,
          tried: mine && Array.isArray(mine.tried) ? mine.tried.length : 0,
          // OUR failures, not this market's. A night that was all faults says
          // nothing about the businesses and the sentence has to admit that.
          faults: (mine && mine.faults) || 0,
        };
      }
    } catch (e) { errs.push('last run: ' + e.message); }
  }

  let verifyBudget = null;
  if (selected) {
    const unaddressed = await q('to-address',
      `SELECT l.id FROM outreach_logs l
        WHERE ${A.EMAIL_WHERE} AND l.athlete_id = $2
          AND (l.sent_to_email IS NULL OR l.sent_to_email = '')
        ORDER BY l.created_at ASC LIMIT $3`, [agentId, selected, FETCH_MAX]);
    if (unaddressed.length) {
      try {
        const DA = require('./draftAddress');
        const VB = require('./verifyBudget');
        const res = await DA.attach(pool, {
          agentId,
          ids: unaddressed.map((r) => r.id),
          athleteId: selected,
          budget: VB.PER_ATHLETE_DAY,
          // A PAGE LOAD, NOT A BATCH JOB. Past this the remaining addresses come
          // back `unknown`, which withholds the card and names it. An agent
          // staring at a spinner because a resolver is slow is a worse outcome
          // than a page that says what it does not know.
          deadlineMs: ATTACH_DEADLINE_MS,
        });
        // Surfaced on the payload, not just in a log. An account ceiling that
        // only announces itself in stdout is a ceiling nobody finds out about
        // until the cards quietly stop being verified.
        const acct = res && res.budget && res.budget.account;
        if (acct && (acct.low || acct.unknown)) verifyBudget = acct;
      } catch (e) {
        // An addressing pass that could not run must not empty the page. The
        // gate still holds; the cards simply arrive as they were.
        errs.push('addressing: ' + e.message);
      }
      // NO ADDRESS AFTER THAT, NO EMAIL CARD (services/draftChannel). A draft
      // with no address whose card has a phone or a handle becomes that call
      // or DM card, rather than being hidden as an email nobody can send.
      try { await require('./draftChannel').convert(pool, { agentId, athleteId: selected }); }
      catch (e) { errs.push('channels: ' + e.message); }
    }
  }

  // ── THE MIXED QUEUE ───────────────────────────────────────────────────────
  // Loaded AFTER attach, so anything the addressing pass just rescued is read
  // back from the database rather than patched in memory -- which is also what
  // keeps the shift report, reading the same rows a minute later, in agreement.
  let cards = [];
  let withheld = [];
  let pendingTotal = 0;
  if (selected) {
    const got = await A.load(pool, agentId, { athleteId: selected, full: true });
    for (const e of (got.errors || [])) errs.push(e);
    const all = got.byAthlete.get(selected) || [];
    // Already scoped to this athlete by the load, and already carrying a reason
    // per channel rather than one sentence about email addresses.
    withheld = got.withheld || [];
    pendingTotal = all.length;
    // FIVE, BY THE LADDER, WITH TWO HELD FOR EMAIL. See actionable.select.
    cards = A.select(all, { max: SHOWN_MAX });
  }


  // ── WHAT WILL ACTUALLY BE SENT ────────────────────────────────────────────
  // The media kit is appended at APPROVAL by closer.approveBatch, so the card
  // has to know the same answer or the preview shows one email and the business
  // receives another. Same two reads, same rule: the setting is on, and this
  // athlete has a kit built.
  let kitUrl = null;
  if (cards.length && selected) {
    const on = (await q('kit-setting', `SELECT COALESCE(attach_media_kit, false) AS on FROM users WHERE id = $1`, [agentId]))[0];
    if (on && on.on) {
      const k = (await q('kit-slug', `SELECT slug FROM media_kits WHERE athlete_id = $1 AND slug IS NOT NULL LIMIT 1`, [selected]))[0];
      if (k && k.slug) kitUrl = `${process.env.APP_URL || 'https://mynildash.com'}/kit/${k.slug}`;
    }
  }

  const who = athletes.find((a) => a.id === selected) || null;
  let sendFaults = { count: 0, rows: [] };
  try { sendFaults = await require('./sendFaults').forAgent(pool, agentId); }
  catch (e) { errs.push('send faults: ' + e.message); }
  // For a call card's talking points: who is calling, about whom.
  const athleteName = who ? who.name : null;
  const agentName = ((await pool.query(`SELECT name FROM users WHERE id = $1`, [agentId]).catch(() => ({ rows: [] }))).rows[0] || {}).name || null;

  // THE ONLY BLOCKING LINE ON THE PAGE, and only when it blocks. The compliance
  // gate needs a date of birth to decide anything, so without one nothing for
  // this athlete can be approved. Named as the thing to fix, not as a status.
  // ── AND THE CHECKBOX COUNTS ───────────────────────────────────────────────
  // This read `!who.dob` alone, which was correct until the date of birth stopped
  // being the only way to answer the age question. An agent who ticked "18 or
  // over" on Add Client still saw "no date of birth on file, so nothing can be
  // approved yet" -- a blocking line on the one page they read every morning,
  // about a question they had already answered.
  // jsonb ->> returns TEXT, so the checkbox arrives as 'true'/'false', never a
  // boolean. Comparing to === true would have made this fix do nothing at all.
  const ageKnown = !!(who && (who.dob || who.over18 === 'true' || who.over18 === 'false'
    || who.over18 === true || who.over18 === false || String(who.athlete_type || '').toLowerCase() === 'pro'));
  const blocked = !ageKnown && !!who;

  // ── WHAT WAS APPROVED, AND WHETHER IT HAS GONE ─────────────────────────
  // Approve means send, but not in the same second: the release queue spaces
  // one agent's emails 20 to 50 seconds apart. So an approved email stays on
  // the page as a row that says Sending until it has a sent_at, then Sent. And
  // one that is held says why, on the row, rather than sitting silently.
  //
  // This athlete only: every email approved and not yet gone, plus those sent
  // or stopped in the last day.
  const outboxRows = selected ? await q('outbox',
    `SELECT l.id, l.brand_name, l.sent_to_email, l.approved_at, l.sent_at, l.status,
            l.send_hold_reason, l.send_failures, l.cadence_stopped_at, l.cadence_stop_reason,
            to_jsonb(l)->>'bounced_at' AS bounced_at, qc.contact_name
       FROM outreach_logs l
       LEFT JOIN LATERAL (SELECT contact_name FROM outreach_queue q
                           WHERE q.outreach_log_id = l.id ORDER BY q.id DESC LIMIT 1) qc ON TRUE
      WHERE l.agent_id = $1 AND l.athlete_id = $2 AND l.approved_at IS NOT NULL
        AND (   (l.sent_at IS NULL AND l.status = 'approved' AND l.cadence_stopped_at IS NULL)
             OR l.sent_at > NOW() - INTERVAL '24 hours'
             OR (l.sent_at IS NULL AND l.cadence_stopped_at > NOW() - INTERVAL '24 hours'))
      ORDER BY l.approved_at DESC
      LIMIT 60`, [agentId, selected]) : [];
  const outbox = outboxRows.map((o) => ({
    id: 'email:' + o.id,
    business: o.brand_name || null,
    contact: o.contact_name || null,
    to: o.sent_to_email || null,
    // SENT only with a sent_at. Stopped means a send-time check refused it
    // for good (they replied first, a suppressed address, a repeated subject).
    status: o.sent_at ? 'sent' : (o.cadence_stopped_at ? 'not_sent' : 'sending'),
    approvedAt: o.approved_at || null,
    sentAt: o.sent_at || null,
    holdReason: o.sent_at ? null : (o.send_hold_reason || null),
    stopReason: o.sent_at ? null : (o.cadence_stop_reason || null),
    // A SEND THAT FAILED says so in those words, not "held": the provider
    // refused it, and the reason (reconnect the mailbox, a bad address) is
    // the agent's to act on. It is still retried on a backoff.
    failed: !o.sent_at && !o.cadence_stopped_at && (Number(o.send_failures) || 0) > 0,
    // "This bounced" (SEND_GATE_ON): the email's id for the button, and
    // whether the agent already said so.
    ...(SG.ON() && o.sent_at ? { bounceId: o.id, bounced: !!o.bounced_at } : {}),
  }));

  // ── SENT, AND WHAT HAPPENED ───────────────────────────────────────────────
  // Every card that went out for this athlete in the last 90 days, by any
  // channel, with what the agent has marked since: replied, not interested,
  // or a deal signed. This is the only place a sent card is still on the page
  // after its day, so it is where the outcome gets recorded -- a reply read in
  // the agent's own mailbox, a yes on the phone, a deal signed by text.
  const sentRows = selected ? await q('sent',
    `SELECT q.id, q.brand_name, q.brand_key, q.contact_name, q.channel, q.sent_via, q.outreach_log_id,
            COALESCE(l.parent_id, l.id) AS thread_root,
            COALESCE(q.sent_at, q.updated_at) AS sent_at, q.outcome, q.outcome_at,
            COALESCE(q.replied_at, l.replied_at) AS replied_at, d.id AS deal_id, d.deal_value,
            to_jsonb(l)->>'bounced_at' AS bounced_at,
            to_jsonb(q)->>'offer_amount' AS offer_amount, to_jsonb(q)->>'offer_kind' AS offer_kind
       FROM outreach_queue q
       LEFT JOIN outreach_logs l ON l.id = q.outreach_log_id
       LEFT JOIN LATERAL (SELECT o.id, o.deal_value FROM deal_outcomes o
                           WHERE o.agent_id = q.agent_id AND o.athlete_id = q.athlete_id
                             AND LOWER(TRIM(o.brand)) = LOWER(TRIM(q.brand_name))
                           ORDER BY o.id DESC LIMIT 1) d ON TRUE
      WHERE q.agent_id = $1 AND q.athlete_id = $2 AND q.state = 'sent'
        AND COALESCE(q.sent_at, q.updated_at) > NOW() - INTERVAL '90 days'
      ORDER BY COALESCE(q.sent_at, q.updated_at) DESC
      LIMIT 50`, [agentId, selected]) : [];
  const sent = sentRows.map((r) => ({
    id: r.id,
    business: r.brand_name || null,
    brandKey: r.brand_key || null,
    contact: r.contact_name || null,
    channel: r.sent_via || r.channel || null,
    sentAt: r.sent_at || null,
    // One word for the row: signed > declined > replied > waiting.
    outcome: r.deal_id || r.outcome === 'closed' ? 'signed'
      : r.outcome === 'declined' ? 'declined'
      : r.outcome === 'dead' ? 'dead'
      : (r.outcome === 'replied' || r.replied_at) ? 'replied'
      : r.outcome === 'no_reply' ? 'no_reply' : 'waiting',
    dealId: r.deal_id || null,
    dealValue: r.deal_value != null ? Number(r.deal_value) : null,
    threadRoot: r.thread_root || null,
    // The offer the pitch made (OFFER_ON), so "Deal signed" starts from it.
    ...(require('./offerSuggest').ON() && r.offer_amount ? { offer: { amount: Number(r.offer_amount), kind: r.offer_kind === 'product' ? 'product' : 'cash' } } : {}),
    history: [],
    ...(SG.ON() && r.outreach_log_id && (r.sent_via || r.channel) === 'email' ? { bounceId: r.outreach_log_id, bounced: !!r.bounced_at } : {}),
  }));

  // ── EVERY CARD CARRIES ITS HISTORY ────────────────────────────────────────
  // "Sent Sep 12 · no reply · Follow-up 1 sent Sep 16 · Replied Sep 18", for
  // the sent list and for every follow-up card on the page. One read for all
  // the threads on the page.
  const FUP = require('./followUps');
  const threadIds = new Set(sent.map((x) => x.threadRoot).filter(Boolean));
  for (const c of cards) if (c.touch > 1 && c.parentId) threadIds.add(c.parentId);
  const threads = new Map();
  if (threadIds.size) {
    const rows = await q('threads',
      `SELECT id, parent_id, touch_no, sent_at, replied_at, cadence_stopped_at, cadence_stop_reason, status
         FROM outreach_logs WHERE agent_id = $1 AND (id = ANY($2::text[]) OR parent_id = ANY($2::text[]))
        ORDER BY COALESCE(touch_no, 1)`, [agentId, [...threadIds]]);
    for (const row of rows) {
      const k = row.parent_id || row.id;
      if (!threads.has(k)) threads.set(k, []);
      threads.get(k).push(row);
    }
  }
  for (const x of sent) x.history = x.threadRoot && threads.has(x.threadRoot) ? FUP.historyOf(threads.get(x.threadRoot)) : [];
  const historyFor = (root) => (threads.has(root) ? FUP.historyOf(threads.get(root)) : []);

  // ── REPLIES GO TO THE TOP ─────────────────────────────────────────────────
  // Every reply this agent has not dealt with, across the whole roster, with
  // what they said. Not buried in an inbox tab: a reply is the only reason
  // anyone comes back, and two of them sat unnoticed. Cleared by "Handled"
  // (outreach_logs.reply_handled_at), by a deal, or by "Not interested".
  const replyRows = await q('replies',
    `SELECT l.id, l.athlete_id, l.brand_name, l.replied_at, l.reply_from, l.reply_subject, l.reply_text, l.reply_html,
            a.data->>'name' AS athlete_name, qc.id AS card_id, qc.outcome
       FROM outreach_logs l
       JOIN athletes a ON a.id = l.athlete_id
       LEFT JOIN LATERAL (SELECT q.id, q.outcome FROM outreach_queue q
                           WHERE q.agent_id = l.agent_id AND q.athlete_id = l.athlete_id
                             AND (q.outreach_log_id = l.id OR q.outreach_log_id = l.parent_id OR LOWER(q.brand_name) = LOWER(l.brand_name))
                           ORDER BY (q.outreach_log_id = COALESCE(l.parent_id, l.id)) DESC, q.id DESC LIMIT 1) qc ON TRUE
      WHERE l.agent_id = $1 AND l.replied_at IS NOT NULL AND l.reply_handled_at IS NULL
        AND COALESCE(qc.outcome, '') NOT IN ('closed', 'declined', 'dead')
      ORDER BY l.replied_at DESC LIMIT 20`, [agentId]);
  const RL = require('./replyLabel');
  const replies = replyRows.map((r) => {
    const text = (require('./replyWords').wordsOf({ text: r.reply_text, html: r.reply_html }).replace(/\r/g, '').trim().slice(0, 1200)) || null;
    // What the reply wants, a one-line preview and the business's web address
    // for its logo (services/replyLabel: word rules, no AI call).
    return {
      logId: r.id, cardId: r.card_id || null,
      athleteId: r.athlete_id, athlete: r.athlete_name || null,
      business: r.brand_name || null, from: r.reply_from || null, subject: r.reply_subject || null,
      text, repliedAt: r.replied_at,
      label: RL.labelOf(text), preview: RL.previewOf(text) || null, domain: RL.domainOf(r.reply_from),
    };
  });

  // ── SINCE YESTERDAY, PLAINLY ──────────────────────────────────────────────
  const since = (await q('since',
    `SELECT
       (SELECT COUNT(DISTINCT LOWER(brand_name))::int FROM outreach_logs WHERE agent_id = $1 AND replied_at > NOW() - INTERVAL '24 hours') AS replied,
       (SELECT COUNT(*)::int FROM outreach_logs WHERE agent_id = $1 AND sent_at > NOW() - INTERVAL '24 hours') AS sent,
       (SELECT COUNT(*)::int FROM outreach_logs l WHERE ${A.EMAIL_WHERE} AND COALESCE(l.touch_no, 1) > 1) AS followups_ready,
       (SELECT COUNT(*)::int FROM deal_outcomes WHERE agent_id = $1 AND closed_at > NOW() - INTERVAL '24 hours') AS signed,
       (SELECT COUNT(DISTINCT LOWER(brand_name))::int FROM outreach_logs WHERE agent_id = $1 AND replied_at > NOW() - INTERVAL '7 days') AS week_replied,
       (SELECT COUNT(DISTINCT LOWER(brand_name))::int FROM outreach_logs WHERE agent_id = $1 AND replied_at > NOW() - INTERVAL '14 days' AND replied_at <= NOW() - INTERVAL '7 days') AS prev_replied,
       (SELECT COUNT(*)::int FROM deal_outcomes WHERE agent_id = $1 AND closed_at > NOW() - INTERVAL '7 days') AS week_signed`,
    [agentId]))[0] || {};
  const sinceYesterday = {
    replied: Number(since.replied) || 0, sent: Number(since.sent) || 0,
    followUpsReady: Number(since.followups_ready) || 0, signed: Number(since.signed) || 0,
    unhandledReplies: replies.length,
  };
  // The last 7 days against the 7 before, for one line under the greeting.
  const week = { replies: Number(since.week_replied) || 0, prev: Number(since.prev_replied) || 0, signed: Number(since.week_signed) || 0 };

  // What every email card's From row shows: the mailbox it will actually send
  // from (emailStore.sendingMailbox, the send's own choice), or that there is
  // none. Never the login email.
  let from = null;
  try { from = await require('./emailStore').sendingMailbox(agentId); }
  catch (e) { from = { address: null, connected: false, why: 'the mailbox could not be read: ' + e.message }; }
  const home = {
    from,
    // Approved emails for this athlete: Sending until they have a sent_at.
    outbox,
    // Sent in the last 90 days, and what came of each (see above).
    sent,
    // Replies not yet dealt with, roster-wide, newest first; and the line at
    // the top of the morning.
    replies,
    sinceYesterday,
    week,
    // The tab count MATCHES THE SCREEN. Showing 63 on a tab that renders five
    // is the same defect as the shift report's two counts of one pile. The true
    // backlog is reported separately, per athlete, and said in words below the
    // name rather than as a second number competing with the first.
    athletes: athletes.map((a) => ({
      id: a.id, name: a.name,
      workedBy: a.worked_by || null, mine: !!_me && String(a.worked_by || '') === _me,
      count: Math.min(a.pending, SHOWN_MAX), pending: a.pending,
      // New businesses and follow-ups, apart: "1 new + 5 follow-ups".
      followUps: Math.min(a.followUps, a.pending), fresh: Math.max(0, a.pending - a.followUps),
    })),
    selected,
    athlete: who ? { id: who.id, name: who.name, school: who.school } : null,
    // Written without a pronoun. We do not hold one for an athlete, and a
    // blocking line on the one page an agent reads every morning is the last
    // place to guess at one.
    blocker: blocked
      ? { text: `${(who.name || 'This athlete').split(' ')[0]} has no age on file, `
          + 'so nothing can be approved yet. Tick "18 or over" on their profile, '
          + 'or add a date of birth.'
          // TWO ROWS, ONE NAME. The agent ticks the box on the copy the roster
          // shows first; Home blocks on the copy that holds the cards. Said
          // here, on the line they read, and the CTA below opens THIS row.
          + (athletes.filter((a) => (a.name || '').trim().toLowerCase() === (who.name || '').trim().toLowerCase()).length > 1
            ? ` There are ${athletes.filter((a) => (a.name || '').trim().toLowerCase() === (who.name || '').trim().toLowerCase()).length} athletes named ${who.name} on your roster; this is the one holding the cards, so use the link here rather than the roster.`
            : ''),
        cta: 'Fix it', href: '/?view=athletes',
        // The row this verdict is about, so the page opens the right form.
        athleteId: who.id }
      : null,
    // ── PAUSED ATHLETES, ON THE PAGE THAT WORKS CARDS ──────────────────────
    // This lived only on the Outreach tab's queue renderer, which is being
    // removed -- and it carries the ONLY Resume button in the product, the
    // manual exit from a pause that had no exit at all. Moved here rather than
    // deleted with the rest of that block.
    paused,
    // ── APPROVALS THAT DID NOT SEND (services/sendFaults) ──────────────────
    // At the top of Home, for every athlete: what was approved and did not
    // go out, why in plain words, and what to do. Until dismissed or fixed.
    sendFaults,
    // ── LAST NIGHT'S ANSWER FOR THIS ATHLETE ───────────────────────────────
    // Rendered only on an empty queue, where it is the difference between "we
    // have nothing for you" and "we tried four businesses and none of them
    // cleared the bar". Returned always, because a partial fill has a reason
    // worth reading too and the page can decide what to show.
    lastRun,
    cards: cards.map((c) => {
      // deriveWhy reads a card's own vocabulary; the normalised card uses one
      // name per concept across two schemas, so it is handed the three sources
      // by the names it knows.
      const w = deriveWhy({ body_html: c.bodyHtml, why: c.why, reasoning: c.reasoning });
      const card = {
        // NAMESPACED. `email:<uuid>` or `queue:<serial>`, because the two tables
        // have separate id spaces and a bare id in a mixed list cannot say which
        // one it belongs to. See actionable.parseId.
        id: c.id,
        // ON EVERY CARD, not only the ones that are not email. A badge that
        // appears on the exceptions teaches an agent that unbadged means normal;
        // a badge on all three teaches them to read it.
        channel: c.channel,
        business: c.brand_name,
        contact: c.contactName || null,
        role: c.contactTitle || null,
        why: w.text,
        whyFrom: w.from,
        // Why this one outranked the rest, in words. Queue-only: it is evidence
        // of a tie to the school, and it is the most useful line on the card
        // when we hold it.
        sponsorNote: c.sponsorNote || null,
        // Said in words why an owner is only a probable match, rather than
        // leaving the agent to wonder why a confident-looking card ranks low.
        sourceNote: (c.affiliationScope === 'unclear' && c.sourceNote) || null,
        // Why email was or was not offered for this business, on EVERY card:
        // a DM or call card explains the address it is not using, an email
        // card says the address was checked (services/emailValidation).
        emailNote: c.emailNote || null,
        // "General inbox": the card goes to the shop's verified info@ /
        // hello@ / contact@, greeting the owner by name (EMAIL_SMART_PICK).
        emailLabel: c.emailLabel || null,
        // ── AND WHEN IT IS A THIN ONE, THE CARD SAYS SO ────────────────────
        // A candidate with no marketing-activity evidence reaches a slot only
        // once the evidenced ones are gone (services/scout). The agent is the
        // one spending the morning on it, so the card tells them which kind of
        // find it is rather than presenting every card as an equal one.
        thin: c.thin === true,
        thinNote: c.thin === true ? (c.thinNote || null) : null,
        // THE SUGGESTED OFFER (services/offerSuggest, OFFER_ON): "$250", the
        // agent's to change, and a restaurant's menu item.
        offer: require('./offerSuggest').ON() ? (c.offer || null) : null,
        // THE BUSINESS'S WEBSITE, one tap to check the fit: the domain of the
        // address the pitch goes to, never a free mailbox (gmail.com is not
        // their website). Null when we hold no business domain.
        website: websiteOf(c.toEmail),
      };

      if (c.channel === 'email') {
        // ── THE EMAIL ITSELF ───────────────────────────────────────────────
        // Collapsed on the card, one click away, because approving something
        // you have not read is not approval. Sent as TEXT PARAGRAPHS rather
        // than the stored HTML: the page never injects markup it did not
        // build, and what a recipient reads is the words anyway.
        card.to = c.toEmail || null;
        card.subject = c.subject || null;
        card.body = stripHtml(c.bodyHtml).split('\n').map((s) => s.trim()).filter(Boolean);
        // The same words as one editable string. The card edits TEXT and posts
        // text; the server turns it back into paragraphs, so the page never
        // sends markup that ends up in an email a business reads.
        card.bodyText = card.body.join('\n\n');
        // Shown on the card so an agent can see at a glance which of these they
        // have already rewritten.
        card.edited = !!c.edited;
        // Shown because approveBatch will append it. If this said "no" and the
        // approval added one, the preview would be a different email.
        card.mediaKit = kitUrl;
        // PROCEED AND SAY WHAT WE DO NOT KNOW -- the same stance the compliance
        // gate and the domain gate take. 'valid' means a verifier confirmed the
        // mailbox; null or 'unknown' means it could not be confirmed, which for
        // a catch-all domain is the only answer any verifier can give. The card
        // says so and the agent decides. Verified-bad never gets this far.
        card.verified = (c.verified && c.verified.result) || null;
        // Said once, here, so the page cannot invent its own wording for a
        // state it does not fully understand.
        card.verifiedNote = verifyNote(c.verified);
        // ── THE OTHER WAYS IN, KEPT ON AN EMAIL CARD ──────────────────────
        // A local business with an inbox AND a handle is an email card, because
        // email is the only channel that sends itself. That is a routing choice,
        // not a reason to forget the handle: an address that bounces used to
        // leave the agent with a dead card and no second route.
        card.handle = c.instagram || null;
        card.handleIsBrand = c.instagramScope === 'brand';
        card.phone = c.phone || null;
        card.askFor = c.phoneAskFor || c.contactName || null;
        // EVERY WAY TO REACH THEM: an email card whose person has a handle
        // carries the DM as the second action -- the card's own DM, or the
        // email cut to two or three sentences, opening with their name.
        if (card.handle && !card.handleIsBrand) {
          card.dmText = c.dmText || require('./draftChannel').dmFromEmail(c.subject, c.bodyHtml, c.contactName);
        }
        // A FOLLOW-UP SAYS SO, with the thread so far (filled in below).
        if (c.touch > 1 && c.parentId) card.followUp = { n: c.touch - 1, of: 2, last: c.touch >= 3, history: historyFor(c.parentId) };
      } else if (c.channel === 'dm') {
        // The message, editable, and the handle the button opens. The same two
        // things the Outreach tab has had all along -- moved here so the agent
        // does not have to know there is a second page.
        card.dmText = c.dmText || '';
        card.handle = c.instagram || null;
        // A brand account is a real channel and it is NOT this storefront. Shown
        // and labelled rather than quietly used as though it were the owner.
        card.handleIsBrand = c.instagramScope === 'brand';
        // NO MEDIA KIT LINE ON A DM. approveBatch appends the kit to body_html
        // and a DM has none; appending it to the message instead would lengthen
        // something the agent is about to paste into a box with a limit.
        card.mediaKit = null;
      } else if (c.channel === 'call') {
        // A CALL CARD: who, the number, the best time to call, three talking
        // points (services/cardChannel: from the card's own reason, nothing
        // invented). No email body. Its button marks it called.
        const CHN = require('./cardChannel');
        card.phone = c.phone || null;
        card.askFor = c.phoneAskFor || c.contactName || null;
        card.mediaKit = null;
        card.bestTime = (() => { try { return require('./contactLadder').callWindowFor(c.businessCategory || c.business_category || ''); } catch (_) { return null; } })()
          || CHN.bestTime(c.businessCategory || c.brand_name);
        const ath = athleteName || 'the athlete';
        card.talkingPoints = CHN.talkingPoints({ who: agentName ? `${agentName}, ${ath}'s agent` : `${ath}'s agent`, subject: ath,
          business: c.brand_name, why: c.why || c.reasoning,
          ask: `would ${c.brand_name} work with ${ath} on a few posts or an appearance? If yes, set a 15-minute call; if this is not the right person, ask who decides on marketing.` });
        // A phone card whose person has a handle offers the DM too.
        card.handle = c.instagram || null;
        card.handleIsBrand = c.instagramScope === 'brand';
        if (card.handle && !card.handleIsBrand) {
          const first = String(c.contactName || '').trim().split(/\s+/)[0];
          card.dmText = c.dmText || (first
            ? `Hi ${first},\n\nI represent ${ath}. ${c.why ? String(c.why).replace(/\s+/g, ' ').trim().replace(/\.?$/, '.') + ' ' : ''}Would ${c.brand_name} be open to a few posts or an appearance together this season?`
            : null);
        }
      }
      return card;
    }),
    // Five is the ceiling; this is the pile behind it. Reported so the backlog
    // is visible on the page that can act on it, rather than only in a count
    // that silently grew.
    shown: cards.length, pending: pendingTotal,
    heldBack: Math.max(0, pendingTotal - cards.length),
    // WHAT THE FIVE ARE MADE OF, so the approve bar can say how many of them it
    // actually acts on. Approving does not clear this page any more: it schedules
    // the email cards and leaves the DM and call cards for the agent to work.
    mix: cards.reduce((m, c) => { m[c.channel] = (m[c.channel] || 0) + 1; return m; },
      { email: 0, dm: 0, call: 0 }),
    // Held back for a REASON, not just over the five-card line.
    withheld,
    // Excluded from this queue, NOT dropped: a programme application is not an
    // approach to a business and has no person on the other end. Counted so the
    // page can point at where they live rather than losing them.
    programs: roll.program || 0,
    // null unless the month's verification share is running out. The page shows
    // it because the alternative is finding out from a support ticket.
    verifyBudget,
    canApprove: !blocked && cards.some((c) => c.channel === 'email'),
    // Empty because there is nothing, or empty because a read failed. Never
    // the same thing on the page.
    errors: errs,
  };
  // SEND_GATE_ON: each email card's address beside its label, by the send
  // gate's own rule (a named person's, valid within 30 days), and why if not.
  // The cache only: nothing is spent loading Home.
  if (SG.ON()) {
    for (const card of home.cards) {
      if (card.channel !== 'email' || !card.to) continue;
      const p = await SG.peek(pool, card.to, card.contact, { brand: card.business }).catch(() => null);
      if (p) { card.toVerified = p.verified; card.toLabel = p.label; card.toWhy = p.why; }
    }
  }
  // ── THE AGENT'S CRM (services/crm, CRM_ON) ──────────────────────────────
  // Each sent row and each card carries its deal's stage and next step; the
  // page gets the words and the to-do list. Off: none of it is on the payload.
  const CRM = require('./crm');
  if (CRM.ON()) {
    try {
      await CRM.ensureColumns(pool);
      home.crm = CRM.vocab();
      home.todo = await CRM.todo(pool, agentId);
      const athleteIds = [...new Set([...(home.sent || []).map(() => selected), ...(home.cards || []).map((c) => c.athleteId || selected)].filter(Boolean))];
      const deals = athleteIds.length ? (await pool.query(
        `SELECT d.* FROM athlete_self_deals d JOIN athletes a ON a.id = d.athlete_id AND a.agent_id = $1
          WHERE d.athlete_id = ANY($2::text[])`, [agentId, athleteIds.map(String)])).rows : [];
      const byKey = new Map();
      for (const d of deals) { const k = d.athlete_id + '|' + String(d.brand_name || '').trim().toLowerCase(); if (!byKey.has(k)) byKey.set(k, d); }
      const dealOf = (athleteId, brand) => byKey.get(athleteId + '|' + String(brand || '').trim().toLowerCase()) || null;
      // The email's log id, for "Got a bounce email" (POST /api/agent/crm/bounced).
      const logOf = new Map((sentRows || []).map((x) => [x.id, (x.sent_via || x.channel) === 'email' ? x.outreach_log_id : null]));
      for (const r of home.sent || []) { r.crm = CRM.payloadOf(dealOf(selected, r.business)); r.logId = logOf.get(r.id) || null; }
      for (const c of home.cards || []) c.crm = CRM.payloadOf(dealOf(c.athleteId || selected, c.business));
    } catch (e) { errs.push('crm: ' + e.message); }
  }
  return home;
}

module.exports = { buildHome, deriveWhy, fromPitch, fromStored, stripHtml, sentences,
  runAgeNote, MAX_LEN, SHOWN_MAX };
