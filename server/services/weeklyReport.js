'use strict';
// ── THE AGENT'S WEEK, ON ONE PAGE (Dec 8 2026) ──────────────────────────────
//
// JohnMark: "we need to build out the weekly report." An agent pays for
// outreach they mostly never watch. This is the page that shows the work:
// for the last seven days, per athlete, how many businesses were pitched, how
// many follow-ups went out, who wrote back, and what is waiting on the agent.
//
// THE NUMBERS ARE COUNTED TWICE. Emails sent are counted from outreach_logs
// (sent_at) and again from email_sends (the record written when a send
// actually left). When the two disagree the page says so and shows both,
// rather than printing one and hoping (an undercounted send report in October
// is why).
//
// The admin sees it first at /admin/weekly/:agentId. Nothing here emails an
// agent: sending is a separate step the founder turns on.

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DAYS = 7;

async function gather(pool, agentId, { days = DAYS } = {}) {
  const win = String(Math.max(1, Math.min(31, parseInt(days, 10) || DAYS)));
  const agent = (await pool.query(`SELECT id, name, agency_name FROM users WHERE id = $1`, [String(agentId)])).rows[0];
  if (!agent) return null;
  const aths = (await pool.query(`SELECT id, data->>'name' AS name FROM athletes WHERE agent_id = $1 ORDER BY created_at ASC`, [String(agentId)])).rows;
  const sent = (await pool.query(
    `SELECT l.id, l.athlete_id, l.brand_name, l.contact_name, COALESCE(l.touch_no, 1) AS touch, l.sent_at
       FROM outreach_logs l WHERE l.agent_id = $1 AND l.sent_at > NOW() - ($2 || ' days')::interval ORDER BY l.sent_at DESC`, [String(agentId), win])).rows;
  await require('./replyAutopilot').ensureColumns(pool).catch(() => {});   // reply_intent
  // ONE REPLY PER CONVERSATION, AND WHAT IT SAID (Dec 9 2026). A reply was
  // stamped on the first email and on its follow-up, so one reply counted
  // twice (Jabree Belcher's two showed as four), and a "no thanks" read as
  // "wrote back" like a yes.
  const replies = (await pool.query(
    `SELECT DISTINCT ON (COALESCE(l.parent_id, l.id)) l.athlete_id, l.brand_name, l.contact_name, l.replied_at, l.reply_intent
       FROM outreach_logs l WHERE l.agent_id = $1 AND l.replied_at > NOW() - ($2 || ' days')::interval
        AND COALESCE(l.last_inbound_kind, '') <> 'bounce'
      ORDER BY COALESCE(l.parent_id, l.id), l.replied_at ASC`, [String(agentId), win])
    .then((r) => ({ rows: r.rows.sort((x, y) => new Date(y.replied_at) - new Date(x.replied_at)) }))
    .catch(() => pool.query(`SELECT athlete_id, brand_name, contact_name, replied_at FROM outreach_logs WHERE agent_id = $1 AND replied_at > NOW() - ($2 || ' days')::interval ORDER BY replied_at DESC`, [String(agentId), win]))).rows;
  const waiting = (await pool.query(
    `SELECT athlete_id, COUNT(*)::int AS n FROM outreach_queue WHERE agent_id = $1 AND state = 'queued' AND sent_at IS NULL GROUP BY athlete_id`, [String(agentId)])
    .catch(() => ({ rows: [] }))).rows;
  // The second count: what actually left, from the send records.
  let ledger = null;
  try {
    ledger = (await pool.query(`SELECT COUNT(*)::int AS n FROM email_sends WHERE agent_id = $1 AND sent_at > NOW() - ($2 || ' days')::interval AND ref_id IN (SELECT id FROM outreach_logs WHERE agent_id = $1)`, [String(agentId), win])).rows[0].n;
  } catch (_) { ledger = null; }

  const by = new Map(aths.map((a) => [a.id, { id: a.id, name: a.name || 'Unnamed', pitched: 0, followUps: 0, replies: 0, waiting: 0, businesses: [] }]));
  const row = (id) => by.get(id) || (by.set(id, { id, name: 'Removed athlete', pitched: 0, followUps: 0, replies: 0, waiting: 0, businesses: [] }), by.get(id));
  for (const s of sent) { const r = row(s.athlete_id); if (Number(s.touch) > 1) r.followUps++; else { r.pitched++; if (r.businesses.length < 40) r.businesses.push(s.brand_name); } }
  for (const p of replies) row(p.athlete_id).replies++;
  for (const w of waiting) if (by.has(w.athlete_id)) by.get(w.athlete_id).waiting = w.n;
  const athletes = [...by.values()];
  const name = (id) => (by.get(id) || {}).name || '';
  const totals = { pitched: athletes.reduce((s, a) => s + a.pitched, 0), followUps: athletes.reduce((s, a) => s + a.followUps, 0),
    replies: replies.length, waiting: athletes.reduce((s, a) => s + a.waiting, 0), emails: sent.length };
  return { agent: { id: agent.id, name: agent.name, agency: agent.agency_name || null }, days: Number(win), athletes, totals,
    replies: replies.map((p) => ({ athlete: name(p.athlete_id), brand: p.brand_name, contact: p.contact_name || null, at: p.replied_at, intent: p.reply_intent || null })),
    check: { fromLogs: sent.length, fromSendRecords: ledger, agree: ledger == null ? null : ledger === sent.length } };
}

function headline(r) {
  const t = r.totals;
  const parts = [`${t.pitched} business${t.pitched === 1 ? '' : 'es'} pitched`];
  if (t.followUps) parts.push(`${t.followUps} follow-up${t.followUps === 1 ? '' : 's'}`);
  parts.push(`${t.replies} repl${t.replies === 1 ? 'y' : 'ies'}`);
  return parts.join(', ');
}

function html(r, { admin = false } = {}) {
  const day = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/Chicago' });
  const first = String(r.agent.name || '').split(/\s+/)[0] || 'there';
  const rows = r.athletes.map((a) => `<tr><td>${esc(a.name)}</td><td class="n">${a.pitched}</td><td class="n">${a.followUps}</td><td class="n">${a.replies}</td><td class="n">${a.waiting}</td></tr>`).join('');
  const reps = r.replies.length
    ? r.replies.map((p) => `<div class="rep"><b>${esc(p.brand)}</b> ${p.intent === 'not_interested' ? 'said no thanks about' : p.intent === 'interested' ? 'is interested in' : p.intent === 'question' ? 'asked a question about' : 'wrote back about'} ${esc(p.athlete)}${p.contact ? ' (' + esc(p.contact) + ')' : ''} <span class="m">${day(p.at)}</span></div>`).join('')
    : '<div class="m">No replies yet this week.</div>';
  const who = r.athletes.filter((a) => a.businesses.length).map((a) => `<div class="who"><b>${esc(a.name)}</b><div class="m">${a.businesses.map(esc).join(', ')}</div></div>`).join('');
  const check = !admin ? '' : `<div class="chk ${r.check.agree === false ? 'bad' : ''}">Count check: ${r.check.fromLogs} emails in the outreach log, ${r.check.fromSendRecords == null ? 'send records unavailable' : r.check.fromSendRecords + ' in the send records'}${r.check.agree === false ? '. THESE DO NOT MATCH.' : (r.check.agree ? '. They match.' : '.')}</div>`;
  return `<!doctype html><html><head><meta charset="utf8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Your week on NILDash</title>
<style>body{margin:0;background:#f5f7f6;color:#14201a;font:15px/1.5 -apple-system,Segoe UI,Roboto,sans-serif}.w{max-width:680px;margin:0 auto;padding:24px 16px 60px}
h1{font-size:22px;margin:0 0 2px}h2{font-size:15px;margin:26px 0 8px}.m{color:#5c6b62;font-size:13px}
.k{display:flex;gap:10px;margin:16px 0;flex-wrap:wrap}.k div{flex:1;min-width:120px;background:#fff;border:1px solid #dfe6e2;border-radius:10px;padding:12px}
.k b{display:block;font-size:26px;line-height:1.1}table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #dfe6e2;border-radius:10px;overflow:hidden}
th,td{text-align:left;padding:9px 10px;border-bottom:1px solid #edf1ef;font-size:14px}th{font-size:12px;color:#5c6b62;font-weight:600}.n{text-align:right;font-variant-numeric:tabular-nums}
.rep,.who{background:#fff;border:1px solid #dfe6e2;border-radius:10px;padding:10px 12px;margin:6px 0}.chk{margin-top:22px;font-size:12px;color:#5c6b62}.chk.bad{color:#b42318;font-weight:700}
.tw{overflow-x:auto}</style></head><body><div class="w">
<h1>${esc(first)}, here is your week</h1><div class="m">${esc(r.agent.agency || '')}${r.agent.agency ? ' · ' : ''}Last ${r.days} days</div>
<div class="k"><div><b>${r.totals.pitched}</b>businesses pitched</div><div><b>${r.totals.followUps}</b>follow-ups sent</div><div><b>${r.totals.replies}</b>replies</div><div><b>${r.totals.waiting}</b>waiting on you</div></div>
<h2>Who wrote back</h2>${reps}
<h2>By athlete</h2><div class="tw"><table><tr><th>Athlete</th><th class="n">Pitched</th><th class="n">Follow-ups</th><th class="n">Replies</th><th class="n">Waiting on you</th></tr>${rows}</table></div>
${who ? '<h2>Who we reached out to</h2>' + who : ''}
${check}</div></body></html>`;
}

module.exports = { gather, html, headline, DAYS };
