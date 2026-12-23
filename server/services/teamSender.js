'use strict';
// ── EACH TEAMMATE SENDS AS THEMSELVES (Dec 15 2026) ─────────────────────────
//
// Sample Agency has one account and several people working it. Until now every
// pitch went out from the owner's mailbox and was signed with the owner's
// name, whoever on the team was working the athlete ("AJS / Best" on James's
// and Madison's athletes). Now:
//
//   - each teammate connects their own work email (email_accounts.member_id
//     marks whose it is; the row stays under the owner's account, so the inbox,
//     reply matching and the bounce scan see it with no change)
//   - each athlete can name the teammate who works them (athletes.point_member_id)
//   - that athlete's pitches and follow-ups are signed with that teammate's
//     name and signature and leave from that teammate's mailbox, so the reply
//     lands with the person who knows the athlete
//   - each mailbox has its own day's limit (services/sendGuard keyed by who sends)
//
// ONE ANSWER TO "WHO SENDS THIS". sender() is used by the writer, the
// follow-ups, the send and the preview, so what is signed is what is sent.
// A teammate who has not connected their email yet: the owner sends and signs,
// as before, and the card says why.
//
// What stays shared: the pitch script, the agency name and logo, the plan.

const SIG = require('./signature');
const AN = require('./agentName');

async function ensureColumns(pool) {
  await pool.query(`ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS member_id TEXT`).catch(() => {});
  await pool.query(`ALTER TABLE athletes ADD COLUMN IF NOT EXISTS point_member_id TEXT`).catch(() => {});
  await pool.query(`ALTER TABLE outreach_logs ADD COLUMN IF NOT EXISTS sender_member_id TEXT`).catch(() => {});
}

// The teammate named on the athlete, only while they are still on this team.
async function pointMember(pool, agentId, athleteId) {
  if (!agentId || !athleteId) return null;
  const r = await pool.query(
    `SELECT m.* FROM athletes a JOIN users m ON m.id = a.point_member_id
      WHERE a.id = $1 AND a.agent_id = $2 AND m.role = 'team_member'
        AND m.team_owner_id = $2 AND m.team_removed_at IS NULL`, [String(athleteId), String(agentId)]).catch(() => ({ rows: [] }));
  return r.rows[0] || null;
}

// Whether an account row can send right now.
const _live = (a) => !!a && a.status !== 'disconnected' && a.canSend !== false;

// -> { memberId, user, account, fellBack, why }
//   memberId  the teammate sending, or null for the owner
//   user      the users row whose name and signature go on the email
//   account   the mailbox it leaves from (no tokens), or null
//   fellBack  a teammate is named but has no mailbox yet, so the owner sends
async function sender(pool, agentId, athleteId, cache) {
  const key = String(agentId) + '|' + String(athleteId || '');
  if (cache && cache.has(key)) return cache.get(key);
  const ES = require('./emailStore');
  const owner = (await pool.query(`SELECT * FROM users WHERE id = $1`, [String(agentId)]).catch(() => ({ rows: [] }))).rows[0] || null;
  const accounts = await ES.getEmailAccountsByUser(agentId).catch(() => []);
  const member = await pointMember(pool, agentId, athleteId);
  let out;
  if (member) {
    const acct = ES.pickSendingAccount(accounts, member.id);
    if (_live(acct)) out = { memberId: member.id, user: member, account: acct, fellBack: false, why: null };
    else {
      out = { memberId: null, user: owner, account: ES.pickSendingAccount(accounts, null), fellBack: true,
        why: `${firstOf(member)} has not connected their email yet, so this goes out from the account owner's` };
    }
  } else {
    out = { memberId: null, user: owner, account: ES.pickSendingAccount(accounts, null), fellBack: false, why: null };
  }
  if (cache) cache.set(key, out);
  return out;
}

function firstOf(u) { return AN.pitchSignOffName(u) || String((u && u.name) || '').split(/\s+/)[0] || 'They'; }

// The names an email may have been signed with: the sign-off setting, the
// first name, the first word of the name. Lowercased.
function _namesOf(u) {
  const out = new Set();
  for (const n of [AN.pitchSignOffName(u), AN.agentFirstName(u), String((u && u.name) || '').trim().split(/\s+/)[0],
    String((u && u.sign_first_name) || '').trim()]) {
    const v = String(n || '').trim().toLowerCase();
    if (v && v.length >= 2) out.add(v);
  }
  return out;
}

// ── RE-SIGNING A DRAFT WRITTEN FOR SOMEONE ELSE ──────────────────────────────
// A draft written as the owner, sent by a teammate: the owner's signature block
// and sign-off name come off the end, the teammate's go on. Nothing else in the
// email changes. When the owner's sign-off is not found at the end, the email
// is left exactly as it is: better unchanged than signed twice.
function resignText(body, fromU, toU) {
  const b0 = String(body == null ? '' : body);
  if (!fromU || !toU || String(fromU.id) === String(toU.id)) return b0;
  let b = b0.replace(/\s+$/, '');
  let found = false;
  const fblock = SIG.renderText(SIG.signatureOf(fromU));
  if (fblock && b.endsWith(fblock)) { b = b.slice(0, b.length - fblock.length).replace(/\s+$/, ''); found = true; }
  const names = _namesOf(fromU);
  const m = b.match(/\n[ \t]*([^\n]+?)[ \t]*$/);
  if (m && names.has(m[1].trim().toLowerCase())) { b = b.slice(0, m.index).replace(/\s+$/, ''); found = true; }
  if (!found) return b0;
  const sep = /,\s*$/.test(b) ? '\n' : '\n\n';
  let out = b + sep + firstOf(toU);
  const ts = SIG.signatureOf(toU);
  if (ts.has) out = SIG.appendText(out, ts);
  return out;
}

const _escH = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const _reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Between two lines of a block in stored HTML: a <br>, or the end of one
// paragraph and the start of the next.
const _GAP = `\\s*(?:<br\\s*\\/?>|<\\/(?:p|div)>\\s*<(?:p|div)\\b[^>]*>)\\s*`;

function resignHtml(html, fromU, toU) {
  const h0 = String(html == null ? '' : html);
  if (!fromU || !toU || String(fromU.id) === String(toU.id)) return h0;
  let h = h0.replace(/\s+$/, '');
  let found = false;
  // The owner's signature block at the end, with or without its link line.
  const fs = SIG.signatureOf(fromU);
  if (fs.has) {
    const lines = []
      .concat(fs.text ? fs.text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => _reEsc(_escH(l))) : [])
      .concat(fs.url ? [`(?:<a\\b[^>]*>[^<]*<\\/a>|${_reEsc(_escH(fs.url))})`] : []);
    if (lines.length) {
      const re = new RegExp(`(?:\\s*(?:<br\\s*\\/?>\\s*){1,2})?${lines.join(_GAP)}\\s*((?:<\\/(?:p|div)>\\s*)*)$`, 'i');
      const mm = h.match(re);
      if (mm) { h = (h.slice(0, mm.index) + (mm[1] || '')).replace(/\s+$/, ''); found = true; }
    }
  }
  // The sign-off name: alone in the last paragraph, or the last line after a <br>.
  const names = _namesOf(fromU);
  const lastP = h.match(/<(p|div)\b[^>]*>\s*([^<]{2,40}?)\s*<\/\1>\s*$/i);
  if (lastP && names.has(lastP[2].trim().toLowerCase())) {
    h = h.slice(0, lastP.index) + `<${lastP[1]}>${_escH(firstOf(toU))}</${lastP[1]}>`;
    found = true;
  } else {
    const lastBr = h.match(/<br\s*\/?>\s*([^<]{2,40}?)\s*((?:<\/(?:p|div)>\s*)*)$/i);
    if (lastBr && names.has(lastBr[1].trim().toLowerCase())) {
      h = h.slice(0, lastBr.index) + '<br>' + _escH(firstOf(toU)) + (lastBr[2] || '');
      found = true;
    } else if (found) {
      // The block came off but no bare name was left: the teammate's name goes on.
      h = h + '<p>' + _escH(firstOf(toU)) + '</p>';
    }
  }
  if (!found) return h0;
  const ts = SIG.signatureOf(toU);
  return ts.has ? SIG.appendHtml(h, ts) : h;
}

// The rows of a team account, for the roster's "worked by" picker and Settings.
async function people(pool, agentId) {
  const ES = require('./emailStore');
  const owner = (await pool.query(`SELECT id, name, email, sign_first_name FROM users WHERE id = $1`, [String(agentId)])).rows[0];
  const members = (await pool.query(
    `SELECT id, name, email, sign_first_name FROM users WHERE team_owner_id = $1 AND role = 'team_member' AND team_removed_at IS NULL ORDER BY created_at`,
    [String(agentId)]).catch(() => ({ rows: [] }))).rows;
  const accounts = await ES.getEmailAccountsByUser(agentId).catch(() => []);
  const counts = (await pool.query(
    `SELECT point_member_id AS id, COUNT(*)::int AS n FROM athletes WHERE agent_id = $1 GROUP BY 1`, [String(agentId)]).catch(() => ({ rows: [] }))).rows;
  const nOf = (id) => (counts.find((c) => String(c.id || '') === String(id || '')) || {}).n || 0;
  const row = (u, isOwner) => {
    const acct = ES.pickSendingAccount(accounts, isOwner ? null : u.id);
    return { id: isOwner ? null : u.id, name: u.name || u.email, first: firstOf(u), owner: isOwner,
      mailbox: _live(acct) ? acct.email_address : null, athletes: isOwner ? nOf(null) : nOf(u.id) };
  };
  return [].concat(owner ? [row(owner, true)] : [], members.map((m) => row(m, false)));
}

// The owner (or anyone on the team) names who works an athlete. memberId
// null puts it back with the owner. Unsent drafts for the athlete are re-signed
// now, so what the card shows is what will go out.
async function assign(pool, agentId, athleteId, memberId) {
  const a = (await pool.query(`SELECT id, point_member_id FROM athletes WHERE id = $1 AND agent_id = $2`, [String(athleteId), String(agentId)])).rows[0];
  if (!a) return { ok: false, status: 404, error: 'No such athlete on this account.' };
  let to = null;
  if (memberId) {
    const m = (await pool.query(`SELECT id FROM users WHERE id = $1 AND team_owner_id = $2 AND role = 'team_member' AND team_removed_at IS NULL`,
      [String(memberId), String(agentId)])).rows[0];
    if (!m) return { ok: false, status: 400, error: 'That person is not on this team.' };
    to = m.id;
  }
  const cache = new Map();
  const before = await sender(pool, agentId, athleteId, cache);
  await pool.query(`UPDATE athletes SET point_member_id = $3 WHERE id = $1 AND agent_id = $2`, [String(athleteId), String(agentId), to]);
  const after = await sender(pool, agentId, athleteId, null);
  const resigned = await resignUnsent(pool, agentId, athleteId, before.user, after.user);
  return { ok: true, athleteId: a.id, memberId: to, sendsAs: after.user ? firstOf(after.user) : null,
    fellBack: after.fellBack, why: after.why, resigned };
}

// Unsent emails for one athlete (the card's pitch lives on its email row),
// re-signed from one person to another.
async function resignUnsent(pool, agentId, athleteId, fromU, toU) {
  if (!fromU || !toU || String(fromU.id) === String(toU.id)) return 0;
  let n = 0;
  const logs = (await pool.query(
    `SELECT id, body_html FROM outreach_logs WHERE agent_id = $1 AND athlete_id = $2 AND sent_at IS NULL
        AND status IN ('draft', 'approved') AND COALESCE(body_html, '') <> ''`, [String(agentId), String(athleteId)]).catch(() => ({ rows: [] }))).rows;
  for (const l of logs) {
    const nh = resignHtml(l.body_html, fromU, toU);
    if (nh !== l.body_html) { await pool.query(`UPDATE outreach_logs SET body_html = $2, updated_at = NOW() WHERE id = $1`, [l.id, nh]).catch(() => {}); n++; }
  }
  return n;
}

// For the nightly writer: athleteId -> the user to sign as, for one roster.
async function signersFor(pool, agentId, athleteIds) {
  const map = new Map();
  const cache = new Map();
  for (const id of athleteIds || []) {
    const s = await sender(pool, agentId, id, cache).catch(() => null);
    if (s && s.memberId) map.set(String(id), s.user);
  }
  return map;
}

// Everyone on the account, full rows (the owner first).
async function teamUsers(pool, agentId) {
  return (await pool.query(
    `SELECT * FROM users WHERE id = $1 OR (team_owner_id = $1 AND role = 'team_member')
      ORDER BY (id = $1) DESC, created_at`, [String(agentId)]).catch(() => ({ rows: [] }))).rows;
}

// An email signed by anyone else on the team, signed by the person sending it.
// Unchanged when it is already theirs, or no one else's sign-off is found.
function toSender(html, team, senderUser) {
  if (!senderUser) return html;
  for (const u of team || []) {
    if (String(u.id) === String(senderUser.id)) continue;
    const nh = resignHtml(html, u, senderUser);
    if (nh !== html) return nh;
  }
  return html;
}

module.exports = { teamUsers, toSender, ensureColumns, pointMember, sender, resignText, resignHtml, people, assign, resignUnsent, signersFor, firstOf };
