// server/services/emailStore.js
// All database operations for the email integration tables.
// Isolated from store.js — never modifies existing tables.
// Uses the same pg Pool from store.js so no second connection is opened.

'use strict';
const { pool } = require('../store');
const { encrypt, decrypt } = require('./crypto');

// ── Email Accounts ──────────────────────────────────────────────────────────

// grantedScopes / canSend are OPTIONAL and default to null, which means UNKNOWN.
// Every caller that has the answer passes it; IMAP and any caller that does not
// leaves it null rather than guessing, because a guess here decides whether a
// mailbox appears in the From picker.
// opts.memberId: a teammate's own mailbox under the owner's account
// (services/teamSender). Absent: the owner's.
async function saveEmailAccount(id, userId, provider, emailAddress, displayName, accessToken, refreshToken, tokenExpiry, grantedScopes, canSend, opts = {}) {
  const memberId = (opts && opts.memberId) ? String(opts.memberId) : null;
  const scopes = Array.isArray(grantedScopes) && grantedScopes.length ? grantedScopes : null;
  const send = (canSend === true || canSend === false) ? canSend : null;
  const r = await pool.query(`
    INSERT INTO email_accounts
      (id, user_id, provider, email_address, display_name, access_token_enc, refresh_token_enc, token_expiry, status,
       granted_scopes, can_send, scopes_checked_at, updated_at, member_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'active',$9,$10,CASE WHEN $9::text[] IS NULL THEN NULL ELSE NOW() END,NOW(),$11)
    ON CONFLICT (user_id, email_address) DO UPDATE SET
      member_id       = EXCLUDED.member_id,
      provider        = EXCLUDED.provider,
      display_name    = EXCLUDED.display_name,
      access_token_enc  = EXCLUDED.access_token_enc,
      refresh_token_enc = EXCLUDED.refresh_token_enc,
      token_expiry    = EXCLUDED.token_expiry,
      status          = 'active',
      -- A RECONNECT MUST BE ABLE TO CLEAR A BAD ANSWER, not just set a good one.
      -- COALESCE(EXCLUDED, existing) would pin a stale false forever the moment
      -- someone reconnected through a path that does not know the scopes.
      granted_scopes  = EXCLUDED.granted_scopes,
      can_send        = EXCLUDED.can_send,
      scopes_checked_at = EXCLUDED.scopes_checked_at,
      updated_at      = NOW()
    RETURNING id
  `, [
    id, userId, provider, emailAddress, displayName,
    encrypt(accessToken),
    encrypt(refreshToken),
    tokenExpiry || null,
    scopes, send, memberId,
  ]);
  // ── READ BACK THE ROW THAT WAS ACTUALLY WRITTEN ─────────────────────────
  // The conflict target is (user_id, email_address), not id. Every reconnect
  // mints a fresh accountId, so on a RECONNECT the upsert updates the ORIGINAL
  // row and the new id matches nothing -- this returned getEmailAccount(id) and
  // handed back null every time anyone reconnected a mailbox they already had.
  // The callback then re-read by the same dead id (routes/email.js) and skipped
  // the post-connect sync without saying so. RETURNING id is the row that exists.
  const realId = (r.rows[0] && r.rows[0].id) || id;
  // ── ONE MAILBOX PER AGENT, EITHER PROVIDER ──────────────────────────────
  // The mailbox just connected is the one that sends. Any other this user had
  // is marked disconnected -- not deleted, so its threads and history stay --
  // which takes it out of the sending pick (pickSendingAccount), the preflight
  // and sync. Every connect path (Gmail, Outlook, IMAP) saves through here.
  // ONE PER PERSON on a team account: a teammate's new mailbox retires only
  // their own earlier one, never the owner's or another teammate's.
  await pool.query(`UPDATE email_accounts SET status = 'disconnected', updated_at = NOW()
                     WHERE user_id = $1 AND id <> $2 AND COALESCE(status, 'active') <> 'disconnected'
                       AND member_id IS NOT DISTINCT FROM $3`, [userId, realId, memberId])
    .catch((e) => console.error('[emailStore] could not retire the previous mailbox: ' + e.message));
  return getEmailAccount(realId);
}

// Record what an audit found, without touching tokens. Used by
// scripts/audit-gmail-scopes.js --write to retire the NULL state on rows that
// predate the column.
async function recordGrantedScopes(id, grantedScopes, canSend) {
  const scopes = Array.isArray(grantedScopes) && grantedScopes.length ? grantedScopes : null;
  const send = (canSend === true || canSend === false) ? canSend : null;
  await pool.query(
    `UPDATE email_accounts
        SET granted_scopes = $2, can_send = $3, scopes_checked_at = NOW(), updated_at = NOW()
      WHERE id = $1`, [id, scopes, send]);
}

async function getEmailAccount(id) {
  const r = await pool.query('SELECT * FROM email_accounts WHERE id=$1', [id]);
  return r.rows[0] ? sanitizeAccount(r.rows[0]) : null;
}

async function getEmailAccountsByUser(userId) {
  const r = await pool.query('SELECT * FROM email_accounts WHERE user_id=$1 ORDER BY created_at ASC', [userId]);
  return r.rows.map(sanitizeAccount);
}

async function getEmailAccountWithTokens(id) {
  const r = await pool.query('SELECT * FROM email_accounts WHERE id=$1', [id]);
  if (!r.rows[0]) return null;
  const row = r.rows[0];
  const out = {
    ...sanitizeAccount(row),
    accessToken:  decrypt(row.access_token_enc),
    refreshToken: decrypt(row.refresh_token_enc),
  };
  return freshOutlookTokens(out, row.token_expiry);
}

// ── AN OUTLOOK ACCESS TOKEN LASTS AN HOUR ─────────────────────────────────
// Gmail's client refreshes itself from the refresh token it is handed;
// Graph's does not. Every send and check reads its tokens through
// getEmailAccountWithTokens, so an Outlook token within five minutes of
// expiry (or with no expiry stored) is refreshed HERE, once, for every
// caller -- and Microsoft's rotated refresh token is stored with it, so the
// connection outlives the 90 days the first one would. A refresh that fails
// leaves the old tokens in place; the send then fails with the provider's
// words and is classified (services/ourFault).
async function freshOutlookTokens(acct, expiry) {
  if (!acct || !(acct.provider === 'outlook' || acct.provider === 'microsoft365') || !acct.refreshToken) return acct;
  const exp = expiry ? new Date(expiry).getTime() : 0;
  if (exp && exp - Date.now() > 5 * 60 * 1000) return acct;
  try {
    const outlook = require('./providers/outlook');
    if (!outlook.isAvailable()) return acct;
    const t = await outlook.refreshAccessToken(acct.refreshToken);
    await updateAccountTokens(acct.id, t.accessToken, t.refreshToken || acct.refreshToken, t.expiry);
    return { ...acct, accessToken: t.accessToken, refreshToken: t.refreshToken || acct.refreshToken, tokenRefreshed: true };
  } catch (e) {
    console.error(`[emailStore] outlook token refresh failed for ${acct.email_address}: ${e.message}`);
    require('./ourFault').record('outlook-token', 'token refresh failed for ' + acct.email_address + ': ' + e.message, 'emailStore');
    return acct;
  }
}

async function updateAccountTokens(id, accessToken, refreshToken, tokenExpiry) {
  await pool.query(`
    UPDATE email_accounts SET
      access_token_enc  = $2,
      refresh_token_enc = $3,
      token_expiry      = $4,
      updated_at        = NOW()
    WHERE id = $1
  `, [id, encrypt(accessToken), encrypt(refreshToken), tokenExpiry || null]);
}

async function updateAccountStatus(id, status, lastSync) {
  await pool.query(`
    UPDATE email_accounts SET status=$2, last_sync=$3, updated_at=NOW() WHERE id=$1
  `, [id, status, lastSync || null]);
}

async function updateSyncCursor(id, cursor) {
  await pool.query('UPDATE email_accounts SET sync_cursor=$2, updated_at=NOW() WHERE id=$1', [id, cursor]);
}

async function deleteEmailAccount(id, userId) {
  // Cascade: remove associated emails, threads, drafts, logs for this account
  await pool.query('DELETE FROM email_drafts WHERE account_id=$1 AND user_id=$2', [id, userId]);
  await pool.query('DELETE FROM email_sync_logs WHERE account_id=$1 AND user_id=$2', [id, userId]);
  await pool.query('DELETE FROM emails WHERE account_id=$1 AND user_id=$2', [id, userId]);
  await pool.query('DELETE FROM email_threads WHERE account_id=$1 AND user_id=$2', [id, userId]);
  await pool.query('DELETE FROM email_accounts WHERE id=$1 AND user_id=$2', [id, userId]);
}

// Strip encrypted token columns before returning to callers
// ── ONE ANSWER TO "CAN THIS MAILBOX SEND" ───────────────────────────────────
//
// THREE STATES, NOT TWO. The picker and the send path have to agree, and both
// have to distinguish a mailbox we KNOW cannot send from one we have never
// asked about. Every account connected before granted_scopes existed is the
// second kind, and treating those as broken would empty the From picker for the
// whole roster on deploy.
//
//   true   we looked and gmail.send is there
//   false  we looked and it is NOT there -- keep it out of the picker
//   null   we have never looked. Proceed. The send path is still guarded by the
//          error classifier, which is the net under this.
function sendability(row) {
  if (!row) return null;
  if (row.can_send === true || row.can_send === false) return row.can_send;
  if (Array.isArray(row.granted_scopes) && row.granted_scopes.length) {
    return row.granted_scopes.includes('https://www.googleapis.com/auth/gmail.send');
  }
  return null;
}
// Only a hard false blocks. Unknown is not a refusal.
function knownCannotSend(row) { return sendability(row) === false; }

function sanitizeAccount(row) {
  const { access_token_enc, refresh_token_enc, ...safe } = row;
  // Derived here so every reader -- the accounts endpoint, the From picker, the
  // send path -- gets the same answer from the same function.
  safe.canSend = sendability(row);
  return safe;
}

// ── WHICH MAILBOX AN AGENT'S OUTREACH SENDS FROM ───────────────────────────
// ONE ANSWER for the send (jobs/closerRelease) and every preview of a draft.
// The previews used to show the login email (users.email), written into the
// draft's signature, while the send went out from the connected mailbox: an
// agent read his personal Gmail on every draft and believed that was the
// sender. It never was.
//
// The first mailbox that is not disconnected, else the first at all (the send
// has always done exactly this). null when none is connected, and a caller
// says so in words -- it never falls back to the login email.
// memberId: the teammate whose mailbox is wanted (services/teamSender). Absent
// or null: the owner's own. A teammate's mailbox is never the owner's pick.
function pickSendingAccount(accounts, memberId = null) {
  const who = memberId ? String(memberId) : null;
  const list = (accounts || []).filter((a) => (a.member_id ? String(a.member_id) : null) === who);
  return list.find((a) => a.status !== 'disconnected') || list[0] || null;
}
async function sendingMailbox(userId, memberId = null) {
  const acct = pickSendingAccount(await getEmailAccountsByUser(userId), memberId);
  if (!acct) return { address: null, provider: null, connected: false, why: 'no mailbox is connected' };
  const disconnected = acct.status === 'disconnected';
  return {
    address: acct.email_address, provider: acct.provider, accountId: acct.id,
    connected: !disconnected && acct.canSend !== false,
    why: disconnected ? 'the mailbox is disconnected; reconnect it to send'
      : acct.canSend === false ? 'the mailbox is connected without send permission; reconnect it and allow sending' : null,
  };
}

// ── Emails ──────────────────────────────────────────────────────────────────

async function saveEmail(msg) {
  // msg: { id, threadId, accountId, userId, direction, fromAddress, fromName,
  //        toAddresses[], ccAddresses[], subject, bodyText, bodyHtml,
  //        providerMessageId, providerThreadId, sentAt, isRead, hasAttachments,
  //        athleteId, dealId }
  await pool.query(`
    INSERT INTO emails
      (id, thread_id, account_id, user_id, direction, from_address, from_name,
       to_addresses, cc_addresses, subject, body_text, body_html,
       provider_message_id, provider_thread_id, sent_at, is_read, has_attachments,
       athlete_id, deal_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
    ON CONFLICT (account_id, provider_message_id) DO NOTHING
  `, [
    msg.id, msg.threadId, msg.accountId, msg.userId, msg.direction,
    msg.fromAddress, msg.fromName,
    msg.toAddresses || [], msg.ccAddresses || [],
    msg.subject, msg.bodyText, msg.bodyHtml,
    msg.providerMessageId, msg.providerThreadId,
    msg.sentAt, msg.isRead || false, msg.hasAttachments || false,
    msg.athleteId || null, msg.dealId || null,
  ]);
}

async function getEmailsByThread(threadId, userId) {
  const r = await pool.query(`
    SELECT id, thread_id, account_id, direction, from_address, from_name,
           to_addresses, cc_addresses, subject, body_text, body_html,
           sent_at, is_read, has_attachments, athlete_id, deal_id, created_at
    FROM emails WHERE thread_id=$1 AND user_id=$2 ORDER BY sent_at ASC
  `, [threadId, userId]);
  return r.rows;
}

async function getEmailsByAthlete(athleteId, userId, limit = 50) {
  const r = await pool.query(`
    SELECT id, thread_id, account_id, direction, from_address, from_name,
           to_addresses, subject, body_text, sent_at, is_read, created_at
    FROM emails WHERE athlete_id=$1 AND user_id=$2 ORDER BY sent_at DESC LIMIT $3
  `, [athleteId, userId, limit]);
  return r.rows;
}

async function markEmailRead(id, userId) {
  await pool.query('UPDATE emails SET is_read=TRUE WHERE id=$1 AND user_id=$2', [id, userId]);
}

async function searchEmails(userId, query, limit = 30) {
  const r = await pool.query(`
    SELECT id, thread_id, account_id, direction, from_address, from_name,
           to_addresses, subject, body_text, sent_at, is_read, athlete_id, created_at
    FROM emails
    WHERE user_id=$1
      AND (subject ILIKE $2 OR body_text ILIKE $2 OR from_address ILIKE $2 OR from_name ILIKE $2)
    ORDER BY sent_at DESC LIMIT $3
  `, [userId, `%${query}%`, limit]);
  return r.rows;
}

// ── Threads ─────────────────────────────────────────────────────────────────

async function upsertThread(thread) {
  // thread: { id, userId, accountId, subject, participantEmails[], athleteId, dealId, lastMessageAt }
  await pool.query(`
    INSERT INTO email_threads
      (id, user_id, account_id, subject, participant_emails, athlete_id, deal_id,
       last_message_at, message_count, has_unread, updated_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1,TRUE,NOW())
    ON CONFLICT (id) DO UPDATE SET
      last_message_at = GREATEST(email_threads.last_message_at, EXCLUDED.last_message_at),
      message_count   = email_threads.message_count + 1,
      has_unread      = TRUE,
      athlete_id      = COALESCE(EXCLUDED.athlete_id, email_threads.athlete_id),
      deal_id         = COALESCE(EXCLUDED.deal_id, email_threads.deal_id),
      updated_at      = NOW()
  `, [
    thread.id, thread.userId, thread.accountId, thread.subject,
    thread.participantEmails || [], thread.athleteId || null, thread.dealId || null,
    thread.lastMessageAt,
  ]);
}

async function getThreadsByUser(userId, limit = 50, offset = 0) {
  const r = await pool.query(`
    SELECT t.*,
           (SELECT COUNT(*) FROM emails e WHERE e.thread_id=t.id AND e.is_read=FALSE) AS unread_count
    FROM email_threads t
    WHERE t.user_id=$1
    ORDER BY t.last_message_at DESC
    LIMIT $2 OFFSET $3
  `, [userId, limit, offset]);
  return r.rows;
}

async function getThreadsByAthlete(athleteId, userId) {
  const r = await pool.query(`
    SELECT * FROM email_threads WHERE athlete_id=$1 AND user_id=$2 ORDER BY last_message_at DESC
  `, [athleteId, userId]);
  return r.rows;
}

async function markThreadRead(threadId, userId) {
  await pool.query('UPDATE emails SET is_read=TRUE WHERE thread_id=$1 AND user_id=$2', [threadId, userId]);
  await pool.query('UPDATE email_threads SET has_unread=FALSE WHERE id=$1 AND user_id=$2', [threadId, userId]);
}

// ── Sync Logs ───────────────────────────────────────────────────────────────

async function logSyncStart(accountId, userId) {
  const r = await pool.query(`
    INSERT INTO email_sync_logs (account_id, user_id, status) VALUES ($1,$2,'running') RETURNING id
  `, [accountId, userId]);
  return r.rows[0].id;
}

async function logSyncFinish(logId, messagesSynced, errorMessage) {
  await pool.query(`
    UPDATE email_sync_logs SET
      status=$2, messages_synced=$3, error_message=$4, finished_at=NOW()
    WHERE id=$1
  `, [logId, errorMessage ? 'error' : 'success', messagesSynced || 0, errorMessage || null]);
}

async function getLastSyncLog(accountId) {
  const r = await pool.query(`
    SELECT * FROM email_sync_logs WHERE account_id=$1 ORDER BY started_at DESC LIMIT 1
  `, [accountId]);
  return r.rows[0] || null;
}

// ── Drafts ───────────────────────────────────────────────────────────────────

async function saveDraft(draft) {
  await pool.query(`
    INSERT INTO email_drafts (id, user_id, account_id, thread_id, to_addresses, cc_addresses, subject, body_html)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
    ON CONFLICT (id) DO UPDATE SET
      to_addresses=$5, cc_addresses=$6, subject=$7, body_html=$8, updated_at=NOW()
  `, [
    draft.id, draft.userId, draft.accountId, draft.threadId || null,
    draft.toAddresses || [], draft.ccAddresses || [],
    draft.subject, draft.bodyHtml,
  ]);
}

async function getDraftsByUser(userId) {
  const r = await pool.query('SELECT * FROM email_drafts WHERE user_id=$1 ORDER BY updated_at DESC', [userId]);
  return r.rows;
}

async function deleteDraft(id, userId) {
  await pool.query('DELETE FROM email_drafts WHERE id=$1 AND user_id=$2', [id, userId]);
}

module.exports = {
  freshOutlookTokens,
  // Accounts
  saveEmailAccount, getEmailAccount, getEmailAccountsByUser,
  getEmailAccountWithTokens, updateAccountTokens, updateAccountStatus,
  updateSyncCursor, deleteEmailAccount,
  recordGrantedScopes, sendability, knownCannotSend, pickSendingAccount, sendingMailbox,
  // Emails
  saveEmail, getEmailsByThread, getEmailsByAthlete, markEmailRead, searchEmails,
  // Threads
  upsertThread, getThreadsByUser, getThreadsByAthlete, markThreadRead,
  // Sync logs
  logSyncStart, logSyncFinish, getLastSyncLog,
  // Drafts
  saveDraft, getDraftsByUser, deleteDraft,
};
