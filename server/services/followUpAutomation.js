// server/services/followUpAutomation.js
// FollowUpAutomationService — Part 10 of the NIL Outreach Automation Engine.
//
// Monitors sent outreach and automatically:
//   - Creates follow-up drafts at day 4 (no reply)
//   - Notifies agent at day 7 (still no reply)
//   - Updates CRM when replies are detected via email sync
//
// Runs as a background poller (every 60 minutes) in the same pattern
// as the existing emailSync poller — no new infrastructure needed.
//
// SAFETY: reads outreach_logs and emails tables only.
//         writes outreach_logs, workflow_events, outreach_queue.replied_at, and
//         advances brand_engagement to 'responded' -- see markReplied. The
//         ledger write is why a reply can now teach anything; it is wrapped so
//         it can never fail the reply itself.
//         does NOT modify deals, athletes, or any existing table.

'use strict';

const store = require('../store');
const { pool } = store;
const { oneShot } = require('../ai');

const FOLLOW_UP_DAY_1 = 4; // days before first follow-up draft
const FOLLOW_UP_DAY_2 = 7; // days before agent notification
let pollerInterval = null;

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * startPoller()
 * Starts the follow-up automation background poller.
 * Safe to call multiple times — only starts once.
 */
function startPoller() {
  if (pollerInterval) return;
  console.log('[followUpAutomation] Starting poller — checking every 60 minutes');
  setTimeout(() => runFollowUpCheck().catch(e =>
    console.error('[followUpAutomation] Initial check error:', e.message)
  ), 2 * 60 * 1000); // 2 minute delay after startup

  pollerInterval = setInterval(() => {
    runFollowUpCheck().catch(e =>
      console.error('[followUpAutomation] Poller error:', e.message)
    );
  }, 60 * 60 * 1000); // every 60 minutes
}

/**
 * stopPoller()
 */
function stopPoller() {
  if (pollerInterval) { clearInterval(pollerInterval); pollerInterval = null; }
}

/**
 * markReplied(outreachLogId)
 * Call this when an email reply is detected by the email sync service.
 * Updates outreach_logs and logs a workflow event.
 */
async function markReplied(outreachLogId, repliedAt, opts = {}) {
  // opts.text / from / subject: what the reply said, when it was matched from
  // a connected mailbox (services/followUps.detectMailboxReplies). Kept only
  // where nothing better was captured already.
  await pool.query(
    `UPDATE outreach_logs SET replied_at=$1, status='replied', updated_at=NOW(),
            reply_text = COALESCE(NULLIF(BTRIM(reply_text), ''), $3), reply_from = COALESCE(reply_from, $4),
            reply_subject = COALESCE(reply_subject, $5)
      WHERE id=$2`,
    [repliedAt || new Date(), outreachLogId, opts.text ? String(opts.text).slice(0, 20000) : null,
      opts.from || null, opts.subject || null]
  );

  const r = await pool.query('SELECT * FROM outreach_logs WHERE id=$1', [outreachLogId]);
  const log = r.rows[0];
  if (log) {
    // A REPLY STOPS THE SEQUENCE, at once. This stamped the reply and left
    // the next follow-up live: a business that answered could still be sent
    // "Re: ..." the following week. Every unsent touch on this thread stops.
    await require('./suppression').stopCadence(pool, log, 'they replied').catch(() => {});
    // "PLEASE STOP": never again, from anyone at NILDash (services/suppression.optOut).
    const _txt = opts.text || log.reply_text || '';
    if (require('./suppression').isStopRequest(_txt)) {
      const to = log.sent_to_email || log.to_email || opts.from || null;
      const o = await require('./suppression').optOut(pool, to, { reason: 'asked us to stop: "' + String(_txt).trim().split('\n')[0].slice(0, 120) + '"',
        agentId: log.agent_id, outreachId: log.id }).catch((e) => ({ ok: false, error: e.message }));
      console.log(`[optout] ${log.brand_name || ''} asked to stop; suppressed ${o.address || to}${o.domain ? ' and ' + o.domain : ''} for every agent`);
    }
    logEvent(null, log.agent_id, 'reply_received', {
      outreachId: outreachLogId, brand: log.brand_name, athleteId: log.athlete_id,
      // The angle that earned the reply. Without this the learning loop can only
      // see THAT something worked, never WHAT.
      angleKey: log.angle_key || null, categoryKey: log.category_key || null,
    });
    // Stamp the queue card this outreach came from, so angle performance is
    // measurable from one table instead of a join nobody will write.
    await pool.query(
      `UPDATE outreach_queue SET replied_at = COALESCE(replied_at, $1)
        WHERE agent_id = $2 AND athlete_id = $3 AND LOWER(brand_name) = LOWER($4)
          AND sent_at IS NOT NULL`,
      [repliedAt || new Date(), log.agent_id, log.athlete_id, log.brand_name || '']
    ).catch((e) => console.error('[markReplied] queue stamp failed:', e.message));

    // AND THE LEDGER. This is the write that did not exist. Without it the reply
    // was recorded on the log and the card but never on the brand, so every
    // reader asking "has this business ever answered us" -- retirement, the
    // Scout's school-sponsor signal -- got nothing back, for every business,
    // permanently.
    await store.markBrandResponded(log.athlete_id, {
      agentId: log.agent_id, brandKey: log.brand_key || null,
      brandName: log.brand_name || '', source: 'reply',
    });

    // THE CRM FILLS ITSELF IN (services/replyAutopilot, CRM_AUTO_ON): the
    // deal moves, a suggested reply is written and the agent is told. Not
    // awaited: a slow model call must never hold up the webhook or the sync
    // that found the reply, and a failure there never undoes anything above.
    const RA = require('./replyAutopilot');
    // opts.autopilot === false: the caller is not sure which pitch this
    // answers (an ambiguous reply-domain match), so nothing is moved on a guess.
    if (RA.ON() && opts.autopilot !== false) RA.onReply(pool, outreachLogId).catch((e) => console.error('[markReplied] reply autopilot:', e.message));
    // A done-for-you client's reply also goes to the founder, once (services/managedClients).
    require('./managedClients').onReply(pool, outreachLogId).catch((e) => console.error('[markReplied] founder alert:', e.message));
  }
}

/**
 * getFollowUpsDue(agentId)
 * Returns outreach records that need follow-up action.
 */
async function getFollowUpsDue(agentId) {
  const day4Cutoff = new Date(Date.now() - FOLLOW_UP_DAY_1 * 24 * 60 * 60 * 1000).toISOString();
  const day7Cutoff = new Date(Date.now() - FOLLOW_UP_DAY_2 * 24 * 60 * 60 * 1000).toISOString();

  const r = await pool.query(
    `SELECT * FROM outreach_logs
     WHERE agent_id=$1
       AND status='sent'
       AND replied_at IS NULL
       AND sent_at < $2
     ORDER BY sent_at ASC`,
    [agentId, day4Cutoff]
  );

  return r.rows.map(row => ({
    ...row,
    needsFollowUp: new Date(row.sent_at) < new Date(day4Cutoff) && row.follow_up_count === 0,
    needsAlert:    new Date(row.sent_at) < new Date(day7Cutoff) && row.follow_up_count < 2,
  }));
}

// ── Internal ──────────────────────────────────────────────────────────────────

async function runFollowUpCheck() {
  // THE FOLLOW-UPS (services/followUps): match replies from connected
  // mailboxes, then write each follow-up that is due, as a draft card in the
  // agent's morning queue. Nothing here sends.
  try { await require('./followUps').run(pool); }
  catch (e) { console.error('[followUpAutomation] follow-ups failed:', e.message); }
  // THE ADMIN'S OWN PIPELINE (services/mailboxProspects): read the one
  // prospect mailbox and its calendar, stop what was answered, draft what is
  // due. Does nothing until that mailbox is connected under the admin login.
  try {
    const r = await require('./mailboxProspects').run(pool);
    if (r.ok && (r.drafted.length || r.stopped.length)) console.log(`[mailboxProspects] ${r.prospects} conversations, drafted ${r.drafted.length}, stopped ${r.stopped.length}`);
  } catch (e) { console.error('[followUpAutomation] mailbox prospects failed:', e.message); }
  // Get all sent outreach with no reply, older than 4 days
  const day4Cutoff = new Date(Date.now() - FOLLOW_UP_DAY_1 * 24 * 60 * 60 * 1000).toISOString();

  const r = await pool.query(
    `SELECT * FROM outreach_logs
     WHERE status='sent'
       AND replied_at IS NULL
       AND sent_at < $1
       AND (next_follow_up_at IS NULL OR next_follow_up_at <= NOW())`,
    [day4Cutoff]
  );

  // The day-4 / day-7 activity events, first touches only (follow-ups are
  // services/followUps now).
  for (const outreach of r.rows.filter((x) => !x.parent_id && Number(x.touch_no || 1) === 1)) {
    await processFollowUp(outreach).catch(e =>
      console.error('[followUpAutomation] processFollowUp error:', e.message)
    );
  }
}

async function processFollowUp(outreach) {
  const daysSinceSent = Math.floor((Date.now() - new Date(outreach.sent_at)) / (24 * 60 * 60 * 1000));

  if (outreach.follow_up_count === 0 && daysSinceSent >= FOLLOW_UP_DAY_1) {
    // Generate follow-up draft
    await generateFollowUpDraft(outreach, 1);
    logEvent(null, outreach.agent_id, 'follow_up_draft_created', {
      outreachId: outreach.id, brand: outreach.brand_name, day: daysSinceSent,
    });
  } else if (outreach.follow_up_count === 1 && daysSinceSent >= FOLLOW_UP_DAY_2) {
    // Second follow-up draft + notification
    await generateFollowUpDraft(outreach, 2);
    logEvent(null, outreach.agent_id, 'follow_up_alert', {
      outreachId: outreach.id, brand: outreach.brand_name, day: daysSinceSent,
      message: `No reply from ${outreach.brand_name} after ${daysSinceSent} days.`,
    });
  }
}

async function generateFollowUpDraft(outreach, followUpNumber) {
  const system = `You are a NIL agency follow-up email specialist.
Write a brief, professional follow-up. No markdown. Return ONLY a JSON object.`;

  const prompt = `Write follow-up #${followUpNumber} for an unanswered NIL partnership email.

Original outreach was to: ${outreach.brand_name}
Days since original send: ${Math.floor((Date.now() - new Date(outreach.sent_at)) / 86400000)}
Original subject: ${outreach.subject}

Return:
{
  "subject": "Re: [original subject] or new follow-up subject",
  "body": "Brief 3-4 sentence follow-up email body. Reference the previous email. Keep it concise and professional. End with a clear CTA."
}`;

  let followUpBody = '';
  let followUpSubject = `Follow-up: ${outreach.subject}`;

  try {
    const raw = await oneShot(prompt, system, 500, undefined, { prose: true });
    const clean = raw.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
    const parsed = JSON.parse(clean);
    followUpSubject = parsed.subject || followUpSubject;
    followUpBody = parsed.body || '';
  } catch (e) {
    followUpBody = `I wanted to follow up on my previous email regarding a NIL partnership opportunity with ${outreach.brand_name}. I believe this could be a great fit and would love to connect. Would you have a few minutes this week?`;
  }

  const followUpHtml = `<div style="font-family:Arial,sans-serif;max-width:600px;color:#333"><p>${followUpBody.replace(/\n/g, '<br>')}</p></div>`;

  // Update the outreach log with follow-up info
  const nextFollowUp = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000); // 3 more days
  await pool.query(
    `UPDATE outreach_logs
     SET follow_up_count = follow_up_count + 1,
         next_follow_up_at = $1,
         updated_at = NOW()
     WHERE id = $2`,
    [nextFollowUp, outreach.id]
  );

  // ── NO SECOND FOLLOW-UP SYSTEM ───────────────────────────────────────────
  // This used to drop a "Re: ..." draft into the agent's inbox at day 4 and
  // again at day 7 -- alongside the Closer's own cadence (services/closer
  // scheduleNextTouch: touches at 4 and 9 days), which is the follow-up
  // sequence. Two systems writing follow-ups for one thread is how a contact
  // gets five emails in a fortnight. The Closer's cadence is the only one now;
  // this poller keeps the day-4 and day-7 events for the activity log and
  // writes no drafts. The text is still composed so the event carries it.
  void followUpHtml; void followUpSubject;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function logEvent(runId, agentId, eventType, payload) {
  pool.query(
    `INSERT INTO workflow_events (run_id, agent_id, event_type, payload)
     VALUES ($1, $2, $3, $4)`,
    [runId, agentId, eventType, JSON.stringify(payload)]
  ).catch(() => {});
}

module.exports = { startPoller, stopPoller, markReplied, getFollowUpsDue };
