'use strict';
// ── PITCHES WRITTEN WHILE THE WRITER WAS DOWN, WRITTEN AGAIN (Dec 17 2026) ───
//
// The night of Dec 16-17 the DeepSeek balance ran out partway through. Every
// pitch written after that came from the backup template (no angle), the
// morning's automatic send refused them ("it was written without the pitch
// writer, so it needs your eyes", services/stillTrue) and skipLeftovers took
// them off the queue: 47 found, verified businesses thrown away.
//
// This puts those cards back: the same business, the same person, the same
// slot, written again by the pitch writer (the agent's script when there is
// one), and the card queued again so the next send takes it. A card whose
// slot was filled since, or whose draft was approved or sent, is left alone.
// -> { cards, restored, kept: [{ brand, why }] }
async function run(pool, opts = {}, deps = {}) {
  const job = require('../jobs/outreachQueue');
  const ai = require('../ai');
  const PW = require('./pitchWriter');
  const AgentName = require('./agentName');
  const AS = require('./agentScript');
  const since = opts.since || new Date(Date.now() - 36 * 3600000);
  const rows = (await pool.query(
    `SELECT q.id, q.state, q.agent_id, q.athlete_id, q.slot, q.brand_name, q.contact_name, q.business_category, q.outreach_log_id, q.lane
       FROM outreach_queue q JOIN outreach_logs l ON l.id = q.outreach_log_id
      WHERE q.channel = 'email' AND q.updated_at >= $1 AND ($2::text IS NULL OR q.agent_id = $2)
        AND ( (q.state = 'skipped' AND q.skip_source = 'auto-send' AND q.skip_reason LIKE 'it was written without the pitch writer%')
              -- Dec 17 2026: the same drafts on an account that approves by
              -- hand (MET) were never skipped; they sit queued with the
              -- backup template's two lines, no angle, waiting for approval.
              OR (q.state = 'queued' AND l.status = 'draft' AND COALESCE(l.angle, '') = '' AND l.source = 'nightly-queue') )
        AND l.sent_at IS NULL AND l.approved_at IS NULL
      ORDER BY q.agent_id, q.athlete_id, q.slot`, [since, opts.agentId || null])).rows;
  const out = { cards: rows.length, restored: 0, kept: [] };
  const oneShot = deps.oneShot || ((p2, sys, mt) => ai.oneShot(p2, sys, mt, ai.MODEL_GEN, { prose: true }));
  const ath = new Map();
  const scripts = new Map();
  for (const r of rows) {
    const key = r.agent_id + '|' + r.athlete_id;
    let a = ath.get(key);
    if (a === undefined) {
      a = null;
      try {
        const qa = deps.athlete ? await deps.athlete(r) : (await job.loadAthletesForQueue(pool, r.agent_id, r.athlete_id))[0];
        if (qa) {
          const lc = deps.athlete ? { profile: qa.profile } : await job.localContextFor(qa);
          a = { profile: lc.profile || { name: qa.name }, row: qa.data || {},
            first: AgentName.pitchSignOffName({ name: qa.agent_name, email: qa.agent_email, sign_first_name: qa.agent_sign_first_name }) };
        }
      } catch (e) { console.error('[rescue] athlete ' + r.athlete_id + ': ' + e.message); }
      ath.set(key, a);
    }
    if (!a || !a.first) { out.kept.push({ brand: r.brand_name, why: 'the athlete or the agent name could not be read' }); continue; }
    if (!scripts.has(r.agent_id)) scripts.set(r.agent_id, deps.athlete ? null : await AS.forAgent(pool, r.agent_id).catch(() => null));
    const script = AS.forAthlete(a.row) || scripts.get(r.agent_id) || null;
    const greet = PW.firstNameOf(r.contact_name || '') || null;
    if (!greet) { out.kept.push({ brand: r.brand_name, why: 'no first name to greet' }); continue; }
    // The slot is still free (nothing queued in it since).
    const taken = r.state === 'queued' ? 0 : (await pool.query(`SELECT 1 FROM outreach_queue WHERE athlete_id = $1 AND slot = $2 AND state = 'queued' AND id <> $3 LIMIT 1`,
      [r.athlete_id, r.slot, r.id])).rows.length;
    if (taken) { out.kept.push({ brand: r.brand_name, why: 'the slot was filled since' }); continue; }
    if (!opts.apply) { out.restored++; continue; }
    let pitch = null;
    try {
      pitch = await (deps.writePitch || PW.writePitch)({
        business: { name: r.brand_name, category: r.business_category || null, ownerName: r.contact_name, greetFirstName: greet,
          isLocal: !r.lane || r.lane === 'local' || r.lane === 'hometown' },
        athlete: { ...a.profile, partnershipCount: 0, partnerships: a.row.partnerships || a.profile.partnerships || null, creator: !!a.row.creator,
          instagramHandle: a.row.instagramHandle || null, athleteBrands: a.row.athleteBrands || null },
        agentFirstName: a.first, channel: 'email', agentScript: script || undefined,
        agentFacts: deps.writePitch ? null : await require('./agentFacts').get(pool, r.agent_id).catch(() => null),
      }, { oneShot });
    } catch (e) { pitch = { skipped: true, reason: e.message }; }
    if (!pitch || pitch.skipped || !pitch.message || !pitch.angle) {
      out.kept.push({ brand: r.brand_name, why: (pitch && pitch.reason) || 'the writer returned no pitch' }); continue;
    }
    const up = await pool.query(
      `UPDATE outreach_logs SET body_html = $2, angle = $3, subject = COALESCE($4, subject),
              cadence_stopped_at = NULL, cadence_stop_reason = NULL, updated_at = NOW()
        WHERE id = $1 AND status = 'draft' AND approved_at IS NULL AND sent_at IS NULL`,
      [r.outreach_log_id, job.textToParagraphs(pitch.message), pitch.angle,
        a.profile.name ? require('./pitchSubject').firstTouchSubject(r.brand_name, { framedFor: a.profile.name }) : null]);
    if (!up.rowCount) { out.kept.push({ brand: r.brand_name, why: 'the draft was approved or sent meanwhile' }); continue; }
    await pool.query(`UPDATE outreach_queue SET state = 'queued', skip_reason = NULL, skip_source = NULL, updated_at = NOW()
                       WHERE id = $1 AND state = 'skipped'`, [r.id]);
    out.restored++;
  }
  return out;
}

function format(r, apply) {
  const lines = [`${apply ? 'RESTORED' : 'DRY RUN (add apply=1)'}: ${r.restored} of ${r.cards} cards written again by the pitch writer and queued`];
  const why = new Map();
  for (const k of r.kept) why.set(k.why, (why.get(k.why) || 0) + 1);
  for (const [w, n] of why) lines.push(`  kept ${n}: ${w}`);
  return lines.join('\n');
}

module.exports = { run, format };
