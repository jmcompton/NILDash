'use strict';
// ── THE ONE REASON TO EMAIL AN AGENT ─────────────────────────────────────────
//
// New pitches are ready. That is it. One agent with no athletes received 29
// daily reports in a month; another got a report, a weekly digest and a
// deliverable reminder about the same quiet week. Every recurring agent email
// except the nightly digest is off, here, in one place, and the nightly digest
// goes out only on a night that placed at least one new card.
//
// NOT ENV FLAGS. A switch an operator can flip back on in Railway is a switch
// that gets flipped; these are decisions about how the product behaves. Turning
// one back on is a code change with a reason in the commit.
//
// Untouched by this file, because they are not "email to an agent about their
// work": password reset, account verification and the welcome or account-ready
// emails (the person just asked for them), the brand-inquiry forward (a
// business writing to the agent), the athlete's weekly report (the agent
// chooses to send it to a family), the growth sequence (prospects, not agents),
// and the prospecting briefs (the founder's own tools).
const SENDS = Object.freeze({
  nightlyDigest: true,        // "3 pitches ready, Fri Sep 18" -- only when cards were placed
  shiftReport: false,         // the daily report: off for everyone
  weeklyDigest: false,        // off
  deliverableDigest: false,   // off; the pinned overdue block on Home carries this
  mediaKitOpened: false,      // off; the open shows on the media kit page
  // The Monday report of the agent's week (Dec 15 2026): JohnMark called it
  // crucial. Only to agents who sent at least one email that week (jobs/weeklyReport).
  // On Dec 15 2026, after he read Zane's preview: "give both the ok".
  weeklyReport: true,
  // Pitch a brand is done (services/brandRequest.notify, Dec 21 2026): the
  // agent asked for it and waits on it, so they hear once, when it is ready or
  // when no email could be confirmed (with who to reach on LinkedIn).
  brandRequestDone: true,
  // ONCE A WEEK, NOT EVERY DAY (Dec 21 2026). JohnMark: "I just want to do it
  // once a week, not every single day". An account that sends by itself got
  // "NILDash sent 25 pitches and 33 follow-ups this morning" every weekday,
  // and a nightly "pitches ready" it had nothing to do with. Both are off for
  // those accounts; the Monday report (weeklyReport) is their one email about
  // the work. A reply from a business still reaches them the moment it lands.
  autoSendNote: false,
  nightlyDigestForAuto: false,
});

function enabled(kind) { return SENDS[kind] === true; }

// For the settings page and the admin: what still sends and why.
const STILL_SENDS = [
  { kind: 'nightlyDigest', label: 'Nightly digest', trigger: 'the overnight fill placed at least one new card for one of your athletes; one email per night, never on an empty night' },
  { kind: 'weeklyReport', label: 'Your week', trigger: 'Monday morning, when NILDash sent at least one email for you the week before: what went out, who wrote back, and a link per athlete to forward' },
];

module.exports = { SENDS, enabled, STILL_SENDS };
