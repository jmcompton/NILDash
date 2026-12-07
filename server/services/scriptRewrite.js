'use strict';
// ── THE CARDS ALREADY WAITING, REWRITTEN IN THE AGENT'S SCRIPT ───────────────
// Nov 30 2026: Zane Hampton's script was saved minutes after his athletes were
// added, so every card already drafted was in the house voice and none was in
// his. A script change only reached tomorrow's cards. Now the email drafts
// still waiting (never approved, never sent) are written again around the
// agent's opening and close, for the same business and the same person. A
// draft the writer cannot redo is left exactly as it was.
// -> { ok, rewritten, kept: [{ brand, why }], total } | { ok: false, why }
// opts.athleteId: only that athlete's drafts (their own pitch was just saved).
async function rewriteWaitingInScript(pool, agentId, deps = {}, opts = {}) {
  const job = require('../jobs/outreachQueue');
  const ai = require('../ai');
  const PW = require('./pitchWriter');
  const AgentName = require('./agentName');
  const AS = require('./agentScript');
  // The agent's script, and (Dec 1 2026) an athlete's own pitch ahead of it.
  const agentWide = await AS.forAgent(pool, agentId);
  const only = opts.athleteId ? String(opts.athleteId) : null;
  const rows = (await pool.query(
    `SELECT q.id, q.athlete_id, q.brand_name, q.contact_name, q.business_category, q.outreach_log_id, q.lane
       FROM outreach_queue q JOIN outreach_logs l ON l.id = q.outreach_log_id
      WHERE q.agent_id = $1 AND q.state = 'queued' AND q.sent_at IS NULL AND q.channel = 'email'
        AND l.status = 'draft' AND l.approved_at IS NULL AND l.sent_at IS NULL
        AND ($2::text IS NULL OR q.athlete_id = $2)
      ORDER BY q.athlete_id, q.slot`, [agentId, only])).rows;
  const oneShot = deps.oneShot || ((p2, sys, mt) => ai.oneShot(p2, sys, mt, ai.MODEL_GEN, { prose: true }));
  const byAthlete = new Map();
  let rewritten = 0; const kept = [];
  for (const r of rows) {
    let a = byAthlete.get(r.athlete_id);
    if (a === undefined) {
      a = null;
      try {
        const qa = (await job.loadAthletesForQueue(pool, agentId, r.athlete_id))[0];
        if (qa) {
          const lc = await job.localContextFor(qa);
          a = { profile: lc.profile || { name: qa.name }, row: qa.data || {},
            first: AgentName.pitchSignOffName({ name: qa.agent_name, email: qa.agent_email, sign_first_name: qa.agent_sign_first_name }) };
        }
      } catch (e) { console.error('[queue/rewrite] athlete ' + r.athlete_id + ': ' + e.message); }
      byAthlete.set(r.athlete_id, a);
    }
    if (!a || !a.first) { kept.push({ brand: r.brand_name, why: 'the athlete or the agent name could not be read' }); continue; }
    const script = AS.forAthlete(a.row) || agentWide;
    if (!script || !AS.frame(script)) { kept.push({ brand: r.brand_name, why: 'no script with a fixed opening and close on file' }); continue; }
    const greet = PW.firstNameOf(r.contact_name || '') || null;
    if (!greet) { kept.push({ brand: r.brand_name, why: 'no first name to greet' }); continue; }
    let pitch = null;
    try {
      pitch = await PW.writePitch({
        business: { name: r.brand_name, category: r.business_category || null, ownerName: r.contact_name, greetFirstName: greet,
          isLocal: !r.lane || r.lane === 'local' || r.lane === 'hometown' },
        athlete: { ...a.profile, partnershipCount: 0, partnerships: a.row.partnerships || a.profile.partnerships || null, creator: !!a.row.creator,
          instagramHandle: a.row.instagramHandle || null, athleteBrands: a.row.athleteBrands || null },
        agentFirstName: a.first, channel: 'email', agentScript: script,
        agentFacts: await require('./agentFacts').get(pool, agentId),
      }, { oneShot });
    } catch (e) { pitch = { skipped: true, reason: e.message }; }
    if (!pitch || pitch.skipped || !pitch.message) { kept.push({ brand: r.brand_name, why: (pitch && pitch.reason) || 'the writer returned nothing' }); continue; }
    const up = await pool.query(
      `UPDATE outreach_logs SET body_html = $2, angle = COALESCE($3, angle), subject = COALESCE($4, subject), updated_at = NOW()
        WHERE id = $1 AND status = 'draft' AND approved_at IS NULL AND sent_at IS NULL`,
      [r.outreach_log_id, job.textToParagraphs(pitch.message), pitch.angle || null,
        a.profile.name ? require('./pitchSubject').firstTouchSubject(r.brand_name, { framedFor: a.profile.name }) : null]);
    if (up.rowCount) rewritten++; else kept.push({ brand: r.brand_name, why: 'the draft was approved or sent while this ran' });
  }
  console.log(`[queue/rewrite] agent=${agentId}: ${rewritten} of ${rows.length} waiting drafts rewritten in the agent's script; ${kept.length} kept`);
  return { ok: true, rewritten, kept, total: rows.length };
}

module.exports = { rewriteWaitingInScript };
