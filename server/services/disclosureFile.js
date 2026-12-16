'use strict';
// ── THE NIL GO DISCLOSURE FILE (Dec 15 2026) ─────────────────────────────────
//
// JohnMark, the night the Protect College Sports Act passed the House: build
// the disclosure file, "very very well". The NIL Go tab already listed signed
// deals with their deadline. This is the file an agent hands NIL Go for one
// deal, built from what the College Sports Commission actually asks for:
//
//   CSC memo, Apr 7 2026 (Third-Party NIL Deals): deals of $600 or more are
//   reported within 5 business days of execution. The written documentation
//   must "clearly and accurately identify the Sponsor, Facilitator (if
//   applicable), obligations, time period, and compensation", and the entered
//   data must match it. The Sponsor is the source of the money and the
//   business that benefits; a Facilitator is whoever actually pays the athlete
//   (a collective, an agency, a marketplace), and its money must originate
//   from the Sponsor. Associated-entity deals need obligations with
//   "reasonable specificity" and are checked against the range paid to
//   comparable athletes; associated deals of $600 to $2,500 are not reviewed
//   until the athlete passes $15,000 of associated deals in an academic year.
//   The CSC is reviewing cleared deals where the athlete never performed.
//
//   CSC guidance (July 2025): a valid business purpose means the Sponsor uses
//   the athlete's NIL to "sell a good or service to the public for profit". An
//   entity whose purpose is paying athletes (a collective) cannot be the
//   Sponsor; it can be the Facilitator for a real business.
//
// So the file is: the deal in NIL Go's order, every field marked ready or
// missing, the business purpose written from facts on file (never invented),
// the checks NIL Go will run (purpose, association, range, aggregation, late),
// what the athlete has delivered with proof, and the agent fee under the
// PCSA's 5% cap. NIL Go takes no outside submissions: the agent copies it in.
// Not legal advice.

const NG = require('./nilGo');
const DAY = 86400000;
const THRESHOLD = 600;
const ASSOC_REVIEW_FLOOR = 2500;      // associated deals up to this are not reviewed...
const ASSOC_YEAR_CAP = 15000;         // ...until associated deals pass this in an academic year
const MIN_COMPARABLES = 3;

// Who is behind the money. 'collective' and 'fund' cannot be the Sponsor.
const SPONSOR_TYPES = {
  business: 'A business selling to the public',
  booster_business: 'A business owned by a booster or donor',
  school_partner: 'A school sponsor or media rights partner',
  collective: 'A collective',
  other: 'Something else',
};
const DELIVERABLE_TYPES = ['Instagram post', 'Instagram story', 'TikTok video', 'X post', 'Appearance', 'Autograph signing', 'Camp or lesson', 'Ad or commercial', 'Photo or video shoot', 'Use of name and image in ads', 'Other'];

async function ensureColumns(pool) {
  await NG.ensureColumns(pool);
  for (const c of ['nil_go_sponsor_type TEXT', 'nil_go_sponsor_sells TEXT', 'nil_go_sponsor_site TEXT', 'nil_go_facilitator TEXT',
    'nil_go_end_date DATE', 'nil_go_payment_schedule TEXT', 'nil_go_paid_at DATE', 'nil_go_purpose TEXT', 'nil_go_deliverables JSONB',
    'fee_pct NUMERIC', 'fee_amount NUMERIC', 'nil_go_contract TEXT']) {
    await pool.query(`ALTER TABLE athlete_self_deals ADD COLUMN IF NOT EXISTS ${c}`).catch(() => {});
  }
}

const clean = (v, n = 300) => { const s = String(v == null ? '' : v).replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim(); return s ? s.slice(0, n) : null; };
const num = (v) => { if (v == null || v === '') return null; const n = Number(String(v).replace(/[$,\s]/g, '')); return Number.isFinite(n) ? n : null; };
const isoDay = (v) => { if (!v) return null; const d = v instanceof Date ? v : new Date(String(v).length === 10 ? v + 'T12:00:00Z' : v); return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10); };
const money = (n) => '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 });
const dayLabel = (s) => s ? new Date(s + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : null;
const academicYearOf = (d) => { const x = new Date(d); return x.getUTCMonth() >= 7 ? x.getUTCFullYear() : x.getUTCFullYear() - 1; };

// A deliverable, kept only when it says what it is. -> object | null
function cleanDeliverable(x) {
  if (!x || typeof x !== 'object') return null;
  const type = DELIVERABLE_TYPES.includes(x.type) ? x.type : clean(x.type, 60);
  if (!type) return null;
  const count = Math.max(1, Math.min(100, parseInt(x.count, 10) || 1));
  const proof = clean(x.proofUrl, 500);
  return {
    type, count, platform: clean(x.platform, 60), due: isoDay(x.due), detail: clean(x.detail, 300),
    doneAt: isoDay(x.doneAt), proofUrl: proof && /^https?:\/\//i.test(proof) ? proof : null,
  };
}
// Reasonable specificity: what, how many, and either where or when.
const specific = (d) => !!(d && d.type && d.count && (d.platform || d.due || d.detail));
const ONLINE = /^(instagram|tiktok|x|twitter|facebook|youtube|snapchat|linkedin|threads|twitch|the web|their website|website|online)$/i;
const describe = (d) => `${d.count} ${d.type}${d.count > 1 && !/s$/i.test(d.type) ? 's' : ''}${d.platform ? (ONLINE.test(d.platform) ? ' on ' : ' at ') + d.platform : ''}${d.due ? ' by ' + dayLabel(d.due) : ''}${d.detail ? ' (' + d.detail + ')' : ''}`;

// The business purpose, written only from facts on file. -> string | null
function draftPurpose({ sponsor, sells, athlete, deliverables, start, end }) {
  if (!sponsor || !sells || !deliverables.length) return null;
  const work = deliverables.map(describe).join('; ');
  const span = start && end ? ` between ${dayLabel(start)} and ${dayLabel(end)}` : start ? ` starting ${dayLabel(start)}` : '';
  return `${sponsor} sells ${sells.replace(/\.$/, '')} to the public. ${athlete} will promote ${sponsor} to customers through: ${work}${span}.`;
}

// Comparable deals NILDash has seen, any agent, same follower band. Named
// only by deliverable and value: no athlete or business is shown.
async function comparables(pool, { followerBand, excludeDealId }) {
  if (!followerBand) return null;
  const rows = (await pool.query(
    `SELECT deal_value::numeric AS v FROM deal_outcomes
      WHERE follower_band = $1 AND deal_value > 0 AND undone_at IS NULL AND COALESCE(deal_id, '') <> $2
        AND closed_at > NOW() - INTERVAL '24 months'`, [followerBand, String(excludeDealId || '')]).catch(() => ({ rows: [] }))).rows
    .map((r) => Number(r.v)).filter((n) => n > 0).sort((a, b) => a - b);
  if (rows.length < MIN_COMPARABLES) return { n: rows.length, band: followerBand };
  const q = (p) => rows[Math.min(rows.length - 1, Math.floor(p * (rows.length - 1)))];
  return { n: rows.length, band: followerBand, low: q(0.1), median: q(0.5), high: q(0.9) };
}

// Everything for one deal. -> { file } | null
async function build(pool, agentId, dealId, { now = new Date() } = {}) {
  await ensureColumns(pool);
  const listed = (await NG.list(pool, agentId, { now })).find((x) => String(x.id) === String(dealId));
  const d = (await pool.query(
    `SELECT d.*, a.data AS ath FROM athlete_self_deals d JOIN athletes a ON a.id = d.athlete_id AND a.agent_id = $1
      WHERE d.id = $2 AND d.agent_id = $1`, [String(agentId), Number(dealId) || 0])).rows[0];
  if (!d) return null;
  const ath = d.ath || {};
  const athlete = clean(ath.name, 120) || 'The athlete';
  const value = num(d.value) != null ? num(d.value) : (listed && listed.value);
  const start = isoDay(d.start_date), end = isoDay(d.nil_go_end_date);
  const signed = isoDay(d.nil_go_signed_at);
  const sponsorType = SPONSOR_TYPES[d.nil_go_sponsor_type] ? d.nil_go_sponsor_type : null;
  let deliverables = Array.isArray(d.nil_go_deliverables) ? d.nil_go_deliverables.map(cleanDeliverable).filter(Boolean) : [];
  const freeText = clean(d.deliverables || d.description, 600);
  const sells = clean(d.nil_go_sponsor_sells, 200);
  const purpose = clean(d.nil_go_purpose, 1200) || draftPurpose({ sponsor: d.brand_name, sells, athlete, deliverables, start, end });
  const associated = d.nil_go_associated || (sponsorType === 'booster_business' || sponsorType === 'school_partner' || sponsorType === 'collective' ? 'yes' : null);

  // ── The fields, in NIL Go's order ────────────────────────────────────────
  const F = (key, label, v, need, hint) => ({ key, label, value: v || null, need, hint: hint || null, ok: !!v || need === 'optional' });
  const fields = [
    F('athlete', 'Athlete', [athlete, [ath.school, ath.sport].filter(Boolean).join(', ')].filter(Boolean).join(' · '), 'required'),
    F('sponsor', 'Sponsor (who the money comes from and who benefits)', d.brand_name, 'required'),
    F('sponsorSells', 'What the Sponsor sells to the public', sells, 'required', 'Example: coffee and pastries, auto repair, legal services.'),
    F('sponsorSite', 'Sponsor website', clean(d.nil_go_sponsor_site, 300), 'optional'),
    F('contact', 'Sponsor contact', [d.contact_name, d.contact_email].filter(Boolean).join(', '), 'optional'),
    F('facilitator', 'Facilitator (who pays the athlete, if not the Sponsor)', clean(d.nil_go_facilitator, 200) || (sponsorType === 'collective' ? null : 'None: the Sponsor pays directly'),
      sponsorType === 'collective' ? 'required' : 'optional'),
    F('obligations', 'Obligations (what the athlete does)', deliverables.length ? deliverables.map(describe).join('\n') : null, 'required',
      freeText ? `On file as free text: "${freeText}". List each one with how many and where, so NIL Go can match it.` : 'List each post, appearance or other work, with how many and where or when.'),
    F('period', 'Time period', start && end ? `${dayLabel(start)} to ${dayLabel(end)}` : start ? `Starts ${dayLabel(start)}, no end date` : null, 'required'),
    F('compensation', 'Total compensation (bonuses and royalties included)', value != null ? money(value) : null, 'required'),
    F('schedule', 'Payment schedule', clean(d.nil_go_payment_schedule || d.timeline, 300), 'required', 'Example: $500 on signing, $500 after the second post.'),
    F('signed', 'Date signed', signed ? dayLabel(signed) : null, 'required'),
    F('purpose', 'Business purpose', purpose, 'required', 'Filled in once the Sponsor, what it sells and the obligations are on file.'),
    F('contract', 'Signed contract', d.nil_go_contract === 'yes' ? 'Signed copy on hand. Upload it to NIL Go.' : d.agreement_text || d.agreement_json ? 'Drafted in NILDash. Get it signed, then upload the signed copy to NIL Go.' : null,
      d.nil_go_contract === 'yes' ? 'required' : 'required', 'Upload the signed contract or written agreement to NIL Go. It must match these fields.'),
  ];
  for (const f of fields) if (f.need === 'optional' && !f.value) f.ok = true;
  // A contract drafted here is not a signed contract until the agent says so.
  const contractF = fields.find((f) => f.key === 'contract'); contractF.ok = d.nil_go_contract === 'yes';

  // ── The checks NIL Go will run ───────────────────────────────────────────
  const checks = [];
  const C = (key, level, text) => checks.push({ key, level, text });   // level: ok | warn | flag
  // Reporting and the deadline.
  const reportable = value == null ? null : value >= THRESHOLD;
  // Aggregation: smaller deals with the same Sponsor add up.
  const sameSponsor = (await pool.query(
    `SELECT COALESCE(SUM(value), 0)::numeric AS total, COUNT(*)::int AS n FROM athlete_self_deals
      WHERE athlete_id = $1 AND id <> $2 AND LOWER(TRIM(brand_name)) = LOWER(TRIM($3)) AND value > 0
        AND COALESCE(nil_go_signed_at, created_at) > NOW() - INTERVAL '12 months'`, [d.athlete_id, d.id, d.brand_name || ''])).rows[0];
  const sponsorTotal = (value || 0) + Number(sameSponsor.total || 0);
  if (value == null) C('report', 'flag', 'No amount on file, so whether NIL Go applies is unknown. Add the total, bonuses and royalties included.');
  else if (reportable) C('report', 'ok', `${money(value)} is $600 or more: this deal is reported to NIL Go.`);
  else if (sponsorTotal >= THRESHOLD) C('report', 'warn', `${money(value)} alone is under $600, but deals with ${d.brand_name} add up to ${money(sponsorTotal)} in 12 months. Smaller deals with the same business that add up to $600 are reported too.`);
  else C('report', 'ok', `${money(value)} is under $600 and nothing else from ${d.brand_name} adds it up, so NIL Go does not require it. The school may still ask.`);
  if (listed && (reportable || sponsorTotal >= THRESHOLD) && ['to_file', 'returned'].includes(listed.status)) {
    C('deadline', listed.overdue ? 'flag' : listed.dueSoon ? 'warn' : 'ok', listed.overdue
      ? `Due ${dayLabel(isoDay(listed.deadline))}: ${-listed.daysLeft} day${listed.daysLeft === -1 ? '' : 's'} late. File it now; late reports can cost eligibility.`
      : `Due ${dayLabel(isoDay(listed.deadline))}: 5 business days from signing (${listed.daysLeft} day${listed.daysLeft === 1 ? '' : 's'} left). Holidays are not counted out.`);
  }
  // Business purpose.
  if (sponsorType === 'collective') C('purpose', 'flag', 'A collective cannot be the Sponsor: its purpose is paying athletes, not selling to the public. Name the real business the athlete promotes as the Sponsor, and the collective as the Facilitator.');
  else if (!sells) C('purpose', 'warn', 'Add what the Sponsor sells to the public. A valid business purpose means the business uses the athlete to sell a product or service to the public for profit.');
  else if (!deliverables.length) C('purpose', 'flag', 'No promotional work is listed. A deal where the athlete does nothing to promote the business is not cleared.');
  else C('purpose', 'ok', `${d.brand_name} sells ${sells} and the athlete promotes it through ${deliverables.length} listed obligation${deliverables.length === 1 ? '' : 's'}.`);
  const vague = deliverables.filter((x) => !specific(x));
  if (vague.length) C('specific', associated === 'yes' ? 'flag' : 'warn', `${vague.length} obligation${vague.length === 1 ? ' says' : 's say'} what but not where or when. Deals tied to a school or booster need obligations with reasonable specificity.`);
  // Association and the range of pay.
  const band = require('./dealLog').followerBand((Number(ath.instagram) || 0) + (Number(ath.tiktok) || 0));
  const comp = await comparables(pool, { followerBand: (Number(ath.instagram) || 0) + (Number(ath.tiktok) || 0) ? band : null, excludeDealId: d.id });
  let assocYear = null;
  if (associated === 'yes') {
    const ay = academicYearOf(signed ? signed + 'T12:00:00Z' : now);
    const others = (await pool.query(
      `SELECT COALESCE(SUM(value), 0)::numeric AS t FROM athlete_self_deals
        WHERE athlete_id = $1 AND id <> $2 AND nil_go_associated = 'yes' AND value > 0 AND nil_go_signed_at IS NOT NULL
          AND nil_go_signed_at >= make_date($3, 8, 1) AND nil_go_signed_at < make_date($3 + 1, 8, 1)`, [d.athlete_id, d.id, ay])).rows[0];
    assocYear = { academicYear: `${ay}-${String(ay + 1).slice(2)}`, total: Number(others.t || 0) + (value || 0) };
    const reviewed = !(value != null && value <= ASSOC_REVIEW_FLOOR && assocYear.total <= ASSOC_YEAR_CAP);
    C('associated', 'warn', reviewed
      ? `Tied to the school, a booster or a collective: NIL Go checks the pay against what comparable athletes get. Associated deals this academic year: ${money(assocYear.total)}.`
      : `Tied to the school, a booster or a collective, but at ${money(value)} it is not reviewed for range until associated deals pass ${money(ASSOC_YEAR_CAP)} this academic year (now ${money(assocYear.total)}).`);
    if (comp && comp.median != null && value != null) {
      C('range', value > comp.high ? 'flag' : 'ok', value > comp.high
        ? `${money(value)} is above what NILDash has seen for athletes this size (${comp.n} deals, most between ${money(comp.low)} and ${money(comp.high)}). Expect NIL Go to question it; more obligations or a lower price help.`
        : `${money(value)} is within what NILDash has seen for athletes this size (${comp.n} deals, most between ${money(comp.low)} and ${money(comp.high)}).`);
    } else {
      C('range', 'warn', comp ? `NILDash has ${comp.n} comparable deal${comp.n === 1 ? '' : 's'} for athletes this size, too few to give a range. Price it like any business paying for the same posts and appearances.` : 'Add the athlete\'s follower counts to compare the pay with similar athletes.');
    }
  } else if (associated == null) {
    C('associated', 'warn', 'Answer whether the business is tied to the school, a booster or a collective. A business owned by a booster counts. NIL Go reviews those deals more closely.');
  } else if (associated === 'unsure') {
    C('associated', 'warn', 'Not sure if the business is tied to the school or a booster. Ask the owner whether they give to the athletic department or a collective before filing.');
  }
  // Proof of performance.
  const today = isoDay(now);
  const dueUndone = deliverables.filter((x) => x.due && x.due < today && !x.doneAt);
  const doneNoProof = deliverables.filter((x) => x.doneAt && !x.proofUrl);
  if (dueUndone.length) C('performed', 'flag', `${dueUndone.length} obligation${dueUndone.length === 1 ? ' is' : 's are'} past due and not marked done. NIL Go is reviewing cleared deals where the athlete never delivered.`);
  else if (doneNoProof.length) C('performed', 'warn', `${doneNoProof.length} obligation${doneNoProof.length === 1 ? ' is' : 's are'} done without a link. Add the post or event link so the proof is on file.`);
  else if (deliverables.length && deliverables.every((x) => x.doneAt)) C('performed', 'ok', 'Every obligation is done, with proof on file.');
  // Agent fee: the PCSA's 5% cap (a warning until it is law).
  if (value) {
    const P = require('./pcsa');
    const f = P.agentFee({ dealValue: value, feePct: num(d.fee_pct) || null, feeAmount: num(d.fee_amount) });
    C('fee', f.level === 'flag' ? 'warn' : f.level === 'unknown' ? 'ok' : f.level, f.text + (P.STATUS() === 'law' ? '' : ' (Protect College Sports Act, not law yet.)'));
  }

  const missing = fields.filter((f) => !f.ok).map((f) => f.label);
  const flags = checks.filter((c) => c.level === 'flag').length;
  const ready = !missing.length && !flags;
  return {
    id: d.id, athlete, brand: d.brand_name, value, status: listed ? listed.status : null, statusLabel: listed ? listed.statusLabel : null,
    deadline: listed ? listed.deadline : null, daysLeft: listed ? listed.daysLeft : null,
    sponsorType, sponsorTypes: SPONSOR_TYPES, deliverableTypes: DELIVERABLE_TYPES, associated,
    edit: {
      sponsorType, sponsorSells: sells, sponsorSite: clean(d.nil_go_sponsor_site, 300), facilitator: clean(d.nil_go_facilitator, 200),
      startDate: start, endDate: end, paymentSchedule: clean(d.nil_go_payment_schedule || d.timeline, 300), paidAt: isoDay(d.nil_go_paid_at),
      purpose: clean(d.nil_go_purpose, 1200), deliverables, feePct: num(d.fee_pct), feeAmount: num(d.fee_amount), contractSigned: d.nil_go_contract === 'yes',
      value, note: d.nil_go_note || null,
    },
    fields, checks, missing, ready, comparables: comp, associatedYear: assocYear,
    summary: ready ? 'Ready to file' : missing.length ? `${missing.length} thing${missing.length === 1 ? '' : 's'} to add` : `${flags} issue${flags === 1 ? '' : 's'} to fix before filing`,
    copyAll: fields.filter((f) => f.value).map((f) => `${f.label}: ${f.value}`).join('\n'),
    disclaimer: 'NILDash prepares this file; the athlete or the representative they name submits it in NIL Go. Not legal advice.',
  };
}

// The agent fills in the file. -> { ok, file } | { ok:false, status, error }
async function save(pool, agentId, dealId, b = {}) {
  await ensureColumns(pool);
  const d = (await pool.query(`SELECT d.id FROM athlete_self_deals d JOIN athletes a ON a.id = d.athlete_id AND a.agent_id = $1 WHERE d.id = $2 AND d.agent_id = $1`,
    [String(agentId), Number(dealId) || 0])).rows[0];
  if (!d) return { ok: false, status: 404, error: 'Deal not found.' };
  const sets = [], vals = [d.id];
  const put = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
  const bad = (m) => ({ ok: false, status: 400, error: m });
  if (b.sponsorType !== undefined) { if (b.sponsorType && !SPONSOR_TYPES[b.sponsorType]) return bad('Pick who the Sponsor is.'); put('nil_go_sponsor_type', b.sponsorType || null); }
  if (b.sponsorSells !== undefined) put('nil_go_sponsor_sells', clean(b.sponsorSells, 200));
  if (b.sponsorSite !== undefined) { const s = clean(b.sponsorSite, 300); if (s && !/^(https?:\/\/)?[\w.-]+\.[a-z]{2,}/i.test(s)) return bad('That website does not look right.'); put('nil_go_sponsor_site', s); }
  if (b.facilitator !== undefined) put('nil_go_facilitator', clean(b.facilitator, 200));
  for (const [k, col] of [['startDate', 'start_date'], ['endDate', 'nil_go_end_date'], ['paidAt', 'nil_go_paid_at']]) {
    if (b[k] === undefined) continue;
    const v = b[k] ? isoDay(b[k]) : null;
    if (b[k] && !v) return bad('Use a real date.');
    put(col, v);
  }
  if (b.startDate && b.endDate && isoDay(b.endDate) < isoDay(b.startDate)) return bad('The end date is before the start date.');
  if (b.paymentSchedule !== undefined) put('nil_go_payment_schedule', clean(b.paymentSchedule, 300));
  if (b.purpose !== undefined) put('nil_go_purpose', clean(b.purpose, 1200));
  if (b.contractSigned !== undefined) put('nil_go_contract', b.contractSigned ? 'yes' : null);
  if (b.deliverables !== undefined) {
    if (!Array.isArray(b.deliverables) || b.deliverables.length > 40) return bad('Up to 40 obligations.');
    put('nil_go_deliverables', JSON.stringify(b.deliverables.map(cleanDeliverable).filter(Boolean)));
  }
  if (b.feePct !== undefined) { const v = num(b.feePct); if (v != null && (v < 0 || v > 100)) return bad('Fee is a percent from 0 to 100.'); put('fee_pct', v); }
  if (b.feeAmount !== undefined) { const v = num(b.feeAmount); if (v != null && v < 0) return bad('Fee cannot be negative.'); put('fee_amount', v); }
  // A booster's business, a school partner or a collective is tied to the
  // school: answered for the agent unless they already answered.
  if (b.associated === undefined && ['booster_business', 'school_partner', 'collective'].includes(b.sponsorType)) {
    const cur = (await pool.query('SELECT nil_go_associated FROM athlete_self_deals WHERE id = $1', [d.id])).rows[0];
    if (!cur || !cur.nil_go_associated) b = { ...b, associated: 'yes' };
  }
  if (b.associated !== undefined || b.value !== undefined || b.status !== undefined || b.note !== undefined) {
    const r = await NG.update(pool, agentId, d.id, { associated: b.associated, value: b.value, status: b.status, note: b.note });
    if (!r.ok) return r;
  }
  if (sets.length) await pool.query(`UPDATE athlete_self_deals SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1`, vals);
  return { ok: true, file: await build(pool, agentId, d.id) };
}

module.exports = { build, save, ensureColumns, draftPurpose, cleanDeliverable, specific, describe, comparables, SPONSOR_TYPES, DELIVERABLE_TYPES, ASSOC_YEAR_CAP };
