'use strict';
// ── THE AGENT'S WEEK, ON ONE PAGE (Dec 8 2026, sent every Monday from Dec 15) ─
//
// JohnMark: "we need to build out the weekly report", then "the weekly report
// is crucial". An agent pays for outreach they mostly never watch. This is the
// page that shows the work: for the week, per athlete, how many businesses were
// pitched, how many follow-ups went out, who wrote back and what they said,
// who is interested, and which deals are moving.
//
// Two versions of the same numbers:
//   - the agent's: every athlete, every reply with the business's own words.
//   - one athlete's: only that athlete, no reply text, no other athletes. The
//     agent forwards it to the athlete or the family with a signed link.
//
// THE NUMBERS ARE COUNTED TWICE. Emails sent are counted from outreach_logs
// (sent_at) and again from email_sends (the record written when a send
// actually left). When they disagree the founder's copy says so.

const crypto = require('crypto');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DAYS = 7;
const BASE = () => (process.env.APP_URL || 'https://mynildash.com').replace(/\/$/, '');
const secret = () => process.env.SESSION_SECRET || process.env.PORTAL_ALERT_SECRET || 'nildash-weekly';
// Deal stages that mean a deal is really moving (services/crm.js STAGES).
const DEAL_STAGES = ['proposal', 'contract_signed', 'filed_nil_go', 'cleared', 'paid'];
const SIGNED_STAGES = ['contract_signed', 'filed_nil_go', 'cleared', 'paid'];

// The window: the last `days` days, or an exact [from, to) when given (the
// Monday email covers last Monday 00:00 to this Monday 00:00 Central).
function windowSql(opts) {
  if (opts.from && opts.to) return { sql: `>= $2::timestamptz AND {col} < $3::timestamptz`, args: [new Date(opts.from).toISOString(), new Date(opts.to).toISOString()] };
  const d = String(Math.max(1, Math.min(31, parseInt(opts.days, 10) || DAYS)));
  return { sql: `> NOW() - ($2 || ' days')::interval`, args: [d] };
}
const within = (w, col) => `${col} ${w.sql.replace('{col}', col)}`;

// What a reply said, in the business's own words: the quoted pitch under it
// and any signature-length tail are left out.
function ownWords(text, html) {
  const R = require('./replyWords');
  const all = R.wordsOf({ text, html });
  try { return require('./replyAutopilot').ownWords(all); } catch (_) { return all; }
}
const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : t; };

const INTENT = {
  interested: 'is interested',
  question: 'asked a question',
  not_interested: 'said no thanks',
  unclear: 'wrote back',
};
const warm = (intent) => intent === 'interested' || intent === 'question';

async function gather(pool, agentId, opts = {}) {
  const w = windowSql(opts);
  const A = String(agentId);
  const agent = (await pool.query(`SELECT id, name, email, agency_name, sign_first_name FROM users WHERE id = $1`, [A])).rows[0];
  if (!agent) return null;
  const aths = (await pool.query(
    `SELECT id, data->>'name' AS name, COALESCE(data->>'outreachHold', 'false') = 'true' AS hold
       FROM athletes WHERE agent_id = $1 ORDER BY created_at ASC`, [A])).rows;
  const sent = (await pool.query(
    `SELECT l.id, l.athlete_id, l.brand_name, COALESCE(l.touch_no, 1) AS touch, l.sent_at
       FROM outreach_logs l WHERE l.agent_id = $1 AND ${within(w, 'l.sent_at')} ORDER BY l.sent_at DESC`, [A, ...w.args])).rows;
  await require('./replyAutopilot').ensureColumns(pool).catch(() => {});   // reply_intent
  // One reply per conversation (a reply stamped on the pitch and its follow-up
  // is one reply), and what it said.
  const replies = (await pool.query(
    `SELECT DISTINCT ON (COALESCE(l.parent_id, l.id)) l.id, l.athlete_id, l.brand_name, l.contact_name, l.replied_at,
            l.reply_intent, l.reply_text, l.reply_html
       FROM outreach_logs l WHERE l.agent_id = $1 AND ${within(w, 'l.replied_at')}
        AND COALESCE(l.last_inbound_kind, '') NOT IN ('bounce', 'auto_reply')
      ORDER BY COALESCE(l.parent_id, l.id), l.replied_at ASC`, [A, ...w.args])
    .catch(() => ({ rows: [] }))).rows.sort((x, y) => new Date(y.replied_at) - new Date(x.replied_at));
  // Deals that are really moving, whenever they started.
  const deals = (await pool.query(
    `SELECT athlete_id, brand_name, crm_stage FROM athlete_self_deals
      WHERE agent_id = $1 AND crm_stage = ANY($2::text[])`, [A, DEAL_STAGES]).catch(() => ({ rows: [] }))).rows;
  // The second count: what actually left, from the send records.
  let ledger = null;
  try {
    ledger = (await pool.query(`SELECT COUNT(*)::int AS n FROM email_sends WHERE agent_id = $1 AND ${within(w, 'sent_at')}
                                  AND ref_id IN (SELECT id FROM outreach_logs WHERE agent_id = $1)`, [A, ...w.args])).rows[0].n;
  } catch (_) { ledger = null; }

  const by = new Map(aths.map((a) => [a.id, { id: a.id, name: a.name || 'Unnamed', hold: !!a.hold, pitched: 0, followUps: 0, replies: 0, interested: 0, deals: 0, signed: 0, businesses: [] }]));
  // Removed athletes (Montorie moved agencies) are counted in the totals the
  // founder checks, never listed to the agent.
  let removed = 0;
  for (const s of sent) {
    const r = by.get(s.athlete_id);
    if (!r) { removed++; continue; }
    if (Number(s.touch) > 1) r.followUps++; else { r.pitched++; if (!r.businesses.includes(s.brand_name) && r.businesses.length < 40) r.businesses.push(s.brand_name); }
  }
  const reps = [];
  for (const p of replies) {
    const r = by.get(p.athlete_id); if (!r) continue;
    r.replies++; if (warm(p.reply_intent)) r.interested++;
    reps.push({ athleteId: p.athlete_id, athlete: r.name, brand: p.brand_name, contact: p.contact_name || null, at: p.replied_at,
      intent: p.reply_intent || null, said: clip(ownWords(p.reply_text, p.reply_html), 280) || null });
  }
  for (const d of deals) { const r = by.get(d.athlete_id); if (!r) continue; r.deals++; if (SIGNED_STAGES.includes(d.crm_stage)) r.signed++; }
  // An athlete on hold with nothing this week is left off; one with activity stays.
  const athletes = [...by.values()].filter((a) => !a.hold || a.pitched || a.followUps || a.replies || a.deals);
  const sum = (k) => athletes.reduce((s, a) => s + a[k], 0);
  const totals = { pitched: sum('pitched'), followUps: sum('followUps'), replies: reps.length, interested: sum('interested'),
    deals: sum('deals'), signed: sum('signed'), emails: sent.length - removed };
  return {
    agent: { id: agent.id, name: agent.name, email: agent.email, first: (agent.sign_first_name || String(agent.name || '').split(/\s+/)[0] || '').trim() || null, agency: agent.agency_name || null },
    days: opts.from ? Math.round((new Date(opts.to) - new Date(opts.from)) / 86400000) : Number(w.args[0]),
    from: opts.from || null, to: opts.to || null,
    athletes, totals, replies: reps,
    check: { fromLogs: sent.length, fromSendRecords: ledger, agree: ledger == null ? null : ledger === sent.length, removedAthleteEmails: removed },
  };
}

function headline(r) {
  const t = r.totals;
  const parts = [`${t.pitched} business${t.pitched === 1 ? '' : 'es'} pitched`];
  if (t.followUps) parts.push(`${t.followUps} follow-up${t.followUps === 1 ? '' : 's'}`);
  parts.push(`${t.replies} repl${t.replies === 1 ? 'y' : 'ies'}`);
  if (t.interested) parts.push(`${t.interested} interested`);
  return parts.join(', ');
}

// ── The athlete's own link: signed, no login, only that athlete. ────────────
const sig = (agentId, athleteId, weekKey) => crypto.createHmac('sha256', secret()).update(`weekly:${agentId}:${athleteId}:${weekKey}`).digest('hex').slice(0, 32);
function athleteLink(agentId, athleteId, weekKey) {
  return `${BASE()}/week/${encodeURIComponent(agentId)}/${encodeURIComponent(athleteId)}?w=${encodeURIComponent(weekKey)}&s=${sig(agentId, athleteId, weekKey)}`;
}
function checkLink(agentId, athleteId, weekKey, s) {
  const want = sig(agentId, athleteId, weekKey);
  return typeof s === 'string' && s.length === want.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(want));
}
// weekKey is the Monday the report was sent (YYYY-MM-DD); it covers the 7 days before.
function windowForWeek(weekKey) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(weekKey || ''));
  if (!m) return null;
  // Central midnight, either offset; the hour in between is a rounding the page can afford.
  const to = new Date(`${weekKey}T06:00:00Z`);
  return { from: new Date(to.getTime() - 7 * 86400000), to };
}

const STYLE = `body{margin:0;background:#f5f7f6;color:#14201a;font:15px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif}.w{max-width:680px;margin:0 auto;padding:24px 16px 60px}
h1{font-size:22px;margin:0 0 2px}h2{font-size:15px;margin:26px 0 8px}.m{color:#5c6b62;font-size:13px}
.k{width:100%;border-collapse:separate;border-spacing:8px 0;margin:16px -8px}.k td{background:#fff;border:1px solid #dfe6e2;border-radius:10px;padding:12px;vertical-align:top;font-size:13px;color:#5c6b62}
.k b{display:block;font-size:26px;line-height:1.1;color:#14201a}table.t{width:100%;border-collapse:collapse;background:#fff;border:1px solid #dfe6e2}
.t th,.t td{text-align:left;padding:9px 10px;border-bottom:1px solid #edf1ef;font-size:14px}.t th{font-size:12px;color:#5c6b62;font-weight:600}.n{text-align:right}
.rep,.who{background:#fff;border:1px solid #dfe6e2;border-radius:10px;padding:10px 12px;margin:6px 0}.q{color:#14201a;border-left:3px solid #4CC283;padding-left:10px;margin-top:6px;font-size:14px}
.hot{color:#1a7f4b;font-weight:700}.chk{margin-top:22px;font-size:12px;color:#5c6b62}.chk.bad{color:#b42318;font-weight:700}a{color:#1a7f4b}.tw{overflow-x:auto}`;
const day = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/Chicago' });
const span = (r) => r.from ? `${day(r.from)} to ${day(new Date(new Date(r.to).getTime() - 86400000))}` : `Last ${r.days} days`;
const kpis = (list) => `<table class="k" role="presentation"><tr>${list.map(([n, l]) => `<td><b>${n}</b>${esc(l)}</td>`).join('')}</tr></table>`;

function replyBlock(p, { words = true } = {}) {
  const verb = INTENT[p.intent] || INTENT.unclear;
  return `<div class="rep"><b>${esc(p.brand)}</b> <span class="${warm(p.intent) ? 'hot' : ''}">${esc(verb)}</span> about ${esc(p.athlete)} <span class="m">· ${day(p.at)}</span>`
    + (words && p.said ? `<div class="q">${esc(p.said)}</div>` : '') + '</div>';
}

// The agent's page and email. opts.admin adds the count check; opts.weekKey adds
// the forward links per athlete.
function html(r, { admin = false, weekKey = null } = {}) {
  const t = r.totals;
  const first = r.agent.first || 'there';
  const rows = r.athletes.map((a) => `<tr><td>${esc(a.name)}${a.hold ? ' <span class="m">(on hold)</span>' : ''}${weekKey ? `<br><a href="${esc(athleteLink(r.agent.id, a.id, weekKey))}" style="font-size:12px">Send ${esc(String(a.name).split(/\s+/)[0])} this week</a>` : ''}</td>`
    + `<td class="n">${a.pitched}</td><td class="n">${a.followUps}</td><td class="n">${a.replies}</td><td class="n">${a.interested}</td><td class="n">${a.deals}</td></tr>`).join('');
  const warmFirst = [...r.replies].sort((x, y) => (warm(y.intent) - warm(x.intent)) || (new Date(y.at) - new Date(x.at)));
  const reps = warmFirst.length ? warmFirst.map((p) => replyBlock(p)).join('') : '<div class="m">No replies this week yet. Follow-ups keep going out to everyone who has not answered.</div>';
  const who = r.athletes.filter((a) => a.businesses.length).map((a) => `<div class="who"><b>${esc(a.name)}</b><div class="m">${a.businesses.map(esc).join(', ')}</div></div>`).join('');
  const check = !admin ? '' : `<div class="chk ${r.check.agree === false ? 'bad' : ''}">Count check: ${r.check.fromLogs} emails in the outreach log, ${r.check.fromSendRecords == null ? 'send records unavailable' : r.check.fromSendRecords + ' in the send records'}${r.check.agree === false ? '. THEY DISAGREE.' : '.'}${r.check.removedAthleteEmails ? ` ${r.check.removedAthleteEmails} were for athletes since removed.` : ''}</div>`;
  return `<!doctype html><html><head><meta charset="utf8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Your week on NILDash</title><style>${STYLE}</style></head><body><div class="w">
<h1>${esc(first)}, here is your week</h1><div class="m">${esc(r.agent.agency || '')}${r.agent.agency ? ' · ' : ''}${esc(span(r))}</div>
${kpis([[t.pitched, 'businesses pitched'], [t.followUps, 'follow-ups sent'], [t.replies, 'replies'], [t.interested, 'interested']])}
${t.interested ? `<p><span class="hot">${t.interested} business${t.interested === 1 ? ' wants' : 'es want'} to talk.</span> Their replies are in your inbox and on your Today page in NILDash.</p>` : ''}
<h2>Who wrote back</h2>${reps}
<h2>By athlete</h2><div class="tw"><table class="t"><tr><th>Athlete</th><th class="n">Pitched</th><th class="n">Follow-ups</th><th class="n">Replies</th><th class="n">Interested</th><th class="n">Deals</th></tr>${rows}</table></div>
${weekKey ? '<p class="m">Each athlete has a link above with their own week, to forward to them or their family. It shows only that athlete.</p>' : ''}
${who ? '<h2>Who we reached out to</h2>' + who : ''}
${check}<p class="m" style="margin-top:28px">NILDash · <a href="${BASE()}/">Open NILDash</a></p></div></body></html>`;
}

// One athlete's week, for the athlete or their family. No reply words, no other athletes.
function athleteHtml(r, athleteId) {
  const a = r.athletes.find((x) => x.id === athleteId);
  if (!a) return null;
  const agentName = r.agent.agency || r.agent.name || 'your agent';
  const reps = r.replies.filter((p) => p.athleteId === athleteId);
  return `<!doctype html><html><head><meta charset="utf8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(a.name)}'s week</title><style>${STYLE}</style></head><body><div class="w">
<h1>${esc(a.name)}'s week</h1><div class="m">From ${esc(agentName)} · ${esc(span(r))}</div>
${kpis([[a.pitched, 'businesses contacted'], [a.followUps, 'follow-ups'], [a.replies, 'replies'], [a.interested, 'interested']])}
${reps.length ? '<h2>Who wrote back</h2>' + reps.map((p) => replyBlock(p, { words: false })).join('') : ''}
${a.businesses.length ? `<h2>Businesses contacted for you</h2><div class="who"><div>${a.businesses.map(esc).join(', ')}</div></div>` : ''}
<p class="m" style="margin-top:28px">Sent by ${esc(agentName)} using NILDash.</p></div></body></html>`;
}

// The plain-text part of the email.
function text(r, { weekKey = null } = {}) {
  const t = r.totals;
  const L = [`${r.agent.first || 'Hi'}, here is your week on NILDash (${span(r)}).`, '',
    `${t.pitched} businesses pitched, ${t.followUps} follow-ups sent, ${t.replies} replies, ${t.interested} interested.`, ''];
  if (r.replies.length) {
    L.push('Who wrote back:');
    for (const p of r.replies) L.push(`- ${p.brand} ${INTENT[p.intent] || INTENT.unclear} about ${p.athlete}${p.said ? ': "' + clip(p.said, 200) + '"' : ''}`);
    L.push('');
  }
  L.push('By athlete:');
  for (const a of r.athletes) L.push(`- ${a.name}: ${a.pitched} pitched, ${a.followUps} follow-ups, ${a.replies} replies${weekKey ? ' · ' + athleteLink(r.agent.id, a.id, weekKey) : ''}`);
  return L.join('\n');
}

function subject(r) {
  const t = r.totals;
  return t.interested ? `Your week: ${t.interested} interested, ${t.pitched} businesses pitched` : `Your week: ${t.pitched} businesses pitched, ${t.replies} repl${t.replies === 1 ? 'y' : 'ies'}`;
}

module.exports = { gather, html, athleteHtml, text, subject, headline, athleteLink, checkLink, windowForWeek, DAYS, DEAL_STAGES };
