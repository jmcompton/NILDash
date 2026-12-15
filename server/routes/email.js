// server/routes/email.js
// All /api/email/* routes for the email integration feature.
// Mounted in server/index.js with: app.use('/api/email', emailRoutes)
// Uses requireAuth middleware passed in from index.js.
// DOES NOT touch any existing routes, tables, or logic.

'use strict';

const express    = require('express');
const crypto     = require('crypto');
const router     = express.Router();
const emailStore = require('../services/emailStore');
const emailSync  = require('../services/emailSync');
const gmail      = require('../services/providers/gmail');
const outlook    = require('../services/providers/outlook');
const imap       = require('../services/providers/imap');
const { decrypt, encrypt } = require('../services/crypto');

// requireAuth is injected by server/index.js when mounting this router
// so all routes below are already protected.

// ── Account management ───────────────────────────────────────────────────────

/**
 * GET /api/email/accounts
 * Returns all connected email accounts for the logged-in user (no tokens).
 */
router.get('/accounts', async (req, res) => {
  try {
    const all = await emailStore.getEmailAccountsByUser(req.session.userId);
    // A TEAM ACCOUNT (services/teamSender): a teammate sees their own mailbox;
    // the owner sees everyone's, each with whose it is.
    const mine = req.session.memberId || null;
    const accounts = mine ? all.filter((a) => String(a.member_id || '') === String(mine)) : all;
    const { pool } = require('../store');
    const names = new Map();
    const ids = [...new Set(accounts.map((a) => a.member_id).filter(Boolean))];
    if (ids.length) (await pool.query(`SELECT id, name, email FROM users WHERE id = ANY($1)`, [ids]).catch(() => ({ rows: [] }))).rows.forEach((u) => names.set(String(u.id), u.name || u.email));
    const enriched = await Promise.all(accounts.map(async acc => {
      const log = await emailStore.getLastSyncLog(acc.id);
      return { ...acc, lastSyncLog: log, whose: acc.member_id ? (names.get(String(acc.member_id)) || 'A teammate') : null, mine: mine ? true : !acc.member_id };
    }));
    res.json(enriched);
  } catch (e) {
    console.error('[email/accounts]', e.message);
    res.status(500).json({ error: 'Failed to load email accounts' });
  }
});

/**
 * DELETE /api/email/accounts/:id
 * Disconnect and remove an email account + all its data.
 */
router.delete('/accounts/:id', async (req, res) => {
  try {
    const account = await emailStore.getEmailAccount(req.params.id);
    if (!account || account.user_id !== req.session.userId) {
      return res.status(404).json({ error: 'Account not found' });
    }
    // A teammate removes only their own mailbox.
    if (req.session.memberId && String(account.member_id || '') !== String(req.session.memberId)) {
      return res.status(403).json({ error: 'You can only disconnect your own email.' });
    }
    await emailStore.deleteEmailAccount(req.params.id, req.session.userId);
    res.json({ ok: true });
  } catch (e) {
    console.error('[email/accounts delete]', e.message);
    res.status(500).json({ error: 'Failed to disconnect account' });
  }
});

/**
 * POST /api/email/accounts/:id/sync
 * Trigger an on-demand sync for one account.
 */
router.post('/accounts/:id/sync', async (req, res) => {
  try {
    const { pool } = require('../store');
    const r = await pool.query('SELECT * FROM email_accounts WHERE id=$1 AND user_id=$2',
      [req.params.id, req.session.userId]);
    if (!r.rows[0]) return res.status(404).json({ error: 'Account not found' });
    // Fire-and-forget — don't await
    emailSync.syncAccount(r.rows[0]).catch(e =>
      console.error('[email/sync]', e.message)
    );
    res.json({ ok: true, message: 'Sync started' });
  } catch (e) {
    res.status(500).json({ error: 'Failed to start sync' });
  }
});

// ── Gmail OAuth ──────────────────────────────────────────────────────────────

/**
 * GET /api/email/oauth/gmail
 * Redirect user to Google consent screen.
 */
router.get('/oauth/gmail', (req, res) => {
  if (!gmail.isAvailable()) {
    return res.status(501).json({
      error: 'Gmail integration not configured. Add GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET to environment variables.'
    });
  }
  try {
    const returnTo = safeReturnTo(req.query.returnTo);
    const state = encodeState({ userId: req.session.userId, memberId: req.session.memberId || undefined, provider: 'gmail', returnTo: returnTo || undefined });
    const url = gmail.getAuthUrl(state);
    res.redirect(url);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/**
 * GET /api/email/oauth/gmail/callback
 * Handle Google OAuth callback and save account.
 */
router.get('/oauth/gmail/callback', async (req, res) => {
  try {
    const { code, state, error } = req.query;

    // All Google OAuth flows share this redirect URI (it's the only one registered in GCP).
    // Dispatch based on the `type` field encoded in the state parameter.
    const decodedState = decodeState(state);

    // Athlete Gmail send connect flow
    if (decodedState.type === 'athlete-gmail') {
      const qs = new URLSearchParams(req.query).toString();
      return res.redirect('/auth/google/athlete-gmail/callback?' + qs);
    }

    // Calendar OAuth flows (athlete calendar or agent calendar)
    if (decodedState.type === 'athlete' || decodedState.type === 'agent') {
      const qs = new URLSearchParams(req.query).toString();
      return res.redirect('/auth/google/calendar/callback?' + qs);
    }

    // Re-validated here, not trusted from the way out: the state made a round trip
    // through a third party before coming back.
    const back = safeReturnTo(decodedState.returnTo);
    if (error) {
      return res.redirect(back
        ? withMarker(back, 'emailError=' + encodeURIComponent(error))
        : '/#settings?emailError=' + encodeURIComponent(error));
    }

    const { userId, memberId } = decodeState(state);
    if (!userId) return res.status(400).send('Invalid state parameter');

    const tokens = await gmail.exchangeCode(code);
    const accountId = 'ea_' + crypto.randomBytes(8).toString('hex');
    const { pool } = require('../store');

    // ── SAVE IT, BUT DO NOT LET IT CLAIM IT CAN SEND ──────────────────────
    //
    // gmail.send is a SENSITIVE scope with its own checkbox on Google's consent
    // screen. Untick it and everything here still succeeds -- and the agent
    // finds out at the moment they press Send on a real pitch to a real
    // business, which is the one moment it must not be a surprise.
    //
    // The row is still written, deliberately. Declining email is a legitimate
    // choice and calendar.events may well have been granted; refusing the whole
    // connection would take Calendar away from someone who only said no to
    // email. So it is saved, marked can_send = false, kept out of the From
    // picker, and the redirect below says exactly which box to tick.
    await emailStore.saveEmailAccount(
      accountId, userId, 'gmail',
      tokens.email, tokens.displayName,
      tokens.accessToken, tokens.refreshToken, tokens.expiry,
      tokens.grantedScopes, tokens.canSend, { memberId: memberId || null }
    );
    if (tokens.canSend === false) {
      console.warn(`[gmail callback] user=${userId} ${tokens.email} granted `
        + `[${(tokens.grantedScopes || []).join(', ')}] — NO gmail.send, marked non-sending`);
    }

    // COMBINED GOOGLE FLOW: this single consent requests gmail.send +
    // calendar.events + userinfo.email, so the SAME refresh token also powers the
    // agent's Google Calendar. Store it as the agent's gcal credential so
    // /api/agent/calendar/google/* is connected from this one grant.
    // A teammate's grant is their mail only: the account's calendar stays the owner's.
    if (tokens.refreshToken && !memberId) {
      await pool.query('UPDATE users SET gcal_refresh_token=$1 WHERE id=$2', [tokens.refreshToken, userId])
        .catch(e => console.error('[gmail callback] gcal token store failed:', e.message));
    }

    // Kick off initial sync async (Gmail read sync is currently disabled — this
    // safely no-ops for gmail accounts; kept for when inbox sync is re-enabled).
    const r = await pool.query('SELECT * FROM email_accounts WHERE id=$1', [accountId]);
    if (r.rows[0]) emailSync.syncAccount(r.rows[0]).catch(() => {});

    // Getting Started checklist: Gmail/Calendar connected
    require('../store').markChecklistItem(userId, 'connect_google').catch(() => {});

    // A connection that cannot send is not a successful connection to anyone
    // trying to send. It reports as its own outcome, with the fix in the text.
    if (tokens.canSend === false) {
      const why = 'Google connected, but permission to send email was not granted. '
        + 'Reconnect and tick "Send email on your behalf" on the Google screen.';
      return res.redirect(back
        ? withMarker(back, 'emailScopeMissing=gmail&emailError=' + encodeURIComponent(why))
        : '/#settings?emailScopeMissing=gmail&emailError=' + encodeURIComponent(why));
    }
    res.redirect(back ? withMarker(back, 'emailConnected=gmail') : '/#settings?emailConnected=gmail');
  } catch (e) {
    console.error('[gmail callback]', e.message);
    // `back` is out of scope if decodeState threw, so recompute defensively.
    let backErr = null;
    try { backErr = safeReturnTo(decodeState(req.query.state).returnTo); } catch (_) { backErr = null; }
    res.redirect(backErr
      ? withMarker(backErr, 'emailError=' + encodeURIComponent(e.message))
      : '/#settings?emailError=' + encodeURIComponent(e.message));
  }
});

// ── WHICH PROVIDERS THIS SERVER CAN CONNECT ─────────────────────────────────
// The page shows a Connect button only for a provider that is configured here,
// so the Outlook button appears the moment OUTLOOK_CLIENT_ID and
// OUTLOOK_CLIENT_SECRET are set in Railway, with no code change.
router.get('/providers', (req, res) => {
  res.json({ gmail: gmail.isAvailable ? !!gmail.isAvailable() : true, outlook: outlook.isAvailable() });
});

// ── Outlook OAuth ────────────────────────────────────────────────────────────

/**
 * GET /api/email/oauth/outlook
 * Redirect user to Microsoft consent screen.
 */
router.get('/oauth/outlook', async (req, res) => {
  if (!outlook.isAvailable()) {
    return res.status(501).json({
      error: 'Outlook integration not configured. Add OUTLOOK_CLIENT_ID and OUTLOOK_CLIENT_SECRET to environment variables.'
    });
  }
  try {
    const returnTo = safeReturnTo(req.query.returnTo);
    // ?read=1: the optional upgrade, "also read replies from this mailbox".
    const read = req.query.read === '1';
    // ?calendar=1: the admin's prospect mailbox (services/mailboxProspects),
    // mail AND calendar. Only the admin login may ask for it; for anyone
    // else the flag is ignored and the ordinary connection is offered.
    let calendar = false;
    if (req.query.calendar === '1') {
      const { pool } = require('../store');
      const me = (await pool.query('SELECT email FROM users WHERE id = $1', [req.session.userId])).rows[0];
      calendar = !!me && String(me.email || '').toLowerCase() === require('../services/coldAgent').adminEmail();
      if (!calendar) return res.status(403).json({ error: 'Calendar access is only for the admin prospect mailbox.' });
    }
    // ?sales=1: the admin's sales mailbox (services/salesAutopilot): the
    // prospect scopes plus Mail.ReadWrite to file replies in a folder. The
    // admin login only, like ?calendar=1.
    let sales = false;
    if (req.query.sales === '1') {
      const { pool } = require('../store');
      const me = (await pool.query('SELECT email FROM users WHERE id = $1', [req.session.userId])).rows[0];
      sales = !!me && String(me.email || '').toLowerCase() === require('../services/coldAgent').adminEmail();
      if (!sales) return res.status(403).json({ error: 'The sales mailbox is only for the admin login.' });
      calendar = true;
    }
    const state = encodeState({ userId: req.session.userId, memberId: req.session.memberId || undefined, provider: 'outlook', returnTo: returnTo || undefined, read: (read || calendar) || undefined, calendar: calendar || undefined, sales: sales || undefined });
    const url = await outlook.getAuthUrl(state, { read: read || calendar, calendar, sales,
      loginHint: sales ? _salesHint(req.query.hint) : calendar ? require('../services/mailboxProspects').mailboxAddress() : undefined });
    res.redirect(url);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// The sign-in hint for a sales mailbox: SALES_FROM_ADDRESS, or one of
// Prospector's own (PROSPECTOR_FROM_ADDRESS) when the admin asked for it.
// A hint only: Microsoft still asks which account.
function _salesHint(hint) {
  const h = String(hint || '').trim().toLowerCase();
  const ours = String(process.env.PROSPECTOR_FROM_ADDRESS || '').split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
  return h && ours.includes(h) ? h : require('../services/salesMailbox').fromAddress();
}

/**
 * GET /api/email/oauth/outlook/callback
 */
router.get('/oauth/outlook/callback', async (req, res) => {
  try {
    const { code, state, error } = req.query;
    let back = null, st = {};
    try { st = decodeState(state) || {}; back = safeReturnTo(st.returnTo); } catch (_) { back = null; }
    if (error) {
      // THE TENANT WANTS ITS ADMIN. Not an error to show raw: the explanation
      // screen, with the link the agent sends to their IT admin.
      console.warn(`[outlook callback] ${error}: ${String(req.query.error_description || '').split('\r\n')[0]}`);
      if (st.prospector) return res.redirect('/p/' + encodeURIComponent(String(st.prospector)) + '?mailbox=' + (outlook.isConsentError(error, req.query.error_description) ? 'admin' : 'cancelled'));
      if (outlook.isConsentError(error, req.query.error_description)) {
        return res.redirect('/microsoft-consent.html' + (st.read ? '?read=1' : ''));
      }
      const why = /access_denied/i.test(error) ? 'You cancelled the Microsoft sign-in. Nothing was connected.' : 'Microsoft did not finish connecting the mailbox. Please try again.';
      return res.redirect(back ? withMarker(back, 'emailError=' + encodeURIComponent(why)) : '/#settings?emailError=' + encodeURIComponent(why));
    }

    // A Prospector customer connecting their own mailbox from their leads
    // page (services/prospector/mailboxes): no NILDash login involved.
    if (st.prospector) {
      const token = String(st.prospector);
      const back2 = '/p/' + encodeURIComponent(token);
      try {
        const out = await require('../services/prospector/mailboxes').onCallback(require('../store').pool, st, code);
        return res.redirect(back2 + (out.mailbox && out.mailbox.can_send ? '?mailbox=connected' : '?mailbox=nosend'));
      } catch (e) {
        console.error('[outlook callback] prospector:', e.message);
        return res.redirect(back2 + '?mailbox=error');
      }
    }

    const { userId } = st;
    if (!userId) return res.status(400).send('Invalid state parameter');

    const tokens = await outlook.exchangeCode(code, { read: !!st.read, calendar: !!st.calendar, sales: !!st.sales });
    const accountId = 'ea_' + crypto.randomBytes(8).toString('hex');

    // Saved like Gmail: with the scopes Microsoft granted, and marked
    // non-sending when Mail.Send was refused, so it never claims to send.
    const saved = await emailStore.saveEmailAccount(
      accountId, userId, 'outlook',
      tokens.email, tokens.displayName,
      tokens.accessToken, tokens.refreshToken, tokens.expiry,
      tokens.grantedScopes, tokens.canSend, { memberId: st.memberId || null }
    );

    // The row that exists (a reconnect updates the original), not the new id.
    const { pool } = require('../store');
    const r = await pool.query('SELECT * FROM email_accounts WHERE id=$1', [(saved && saved.id) || accountId]);
    if (r.rows[0]) emailSync.syncAccount(r.rows[0]).catch(() => {});
    // The admin's prospect mailbox: read it now, so the page fills in.
    if (st.calendar) require('../services/mailboxProspects').run(pool).catch((e) => console.error('[mailbox-prospects] first run:', e.message));

    if (tokens.canSend === false) {
      const why = 'Outlook connected, but permission to send email was not granted. Reconnect and accept "Send mail as you".';
      return res.redirect(back
        ? withMarker(back, 'emailScopeMissing=outlook&emailError=' + encodeURIComponent(why))
        : '/#settings?emailScopeMissing=outlook&emailError=' + encodeURIComponent(why));
    }
    res.redirect(back ? withMarker(back, 'emailConnected=outlook') : '/#settings?emailConnected=outlook');
  } catch (e) {
    console.error('[outlook callback]', e.message);
    let backErr = null;
    try { backErr = safeReturnTo(decodeState(req.query.state).returnTo); } catch (_) { backErr = null; }
    res.redirect(backErr ? withMarker(backErr, 'emailError=' + encodeURIComponent(e.message)) : '/#settings?emailError=' + encodeURIComponent(e.message));
  }
});

// ── THE ADMIN APPROVAL PATH ──────────────────────────────────────────────────
// GET /api/email/oauth/outlook/admin-link[?read=1] -> { url }: the link an IT
// admin opens to approve NILDash for their whole organization (Microsoft's
// admin consent endpoint). Public: the admin has no NILDash login.
router.get('/oauth/outlook/admin-link', (req, res) => {
  if (!outlook.isAvailable()) return res.status(501).json({ error: 'Outlook is not configured on this server yet.' });
  res.json({ url: outlook.adminConsentUrl({ read: req.query.read === '1' }), read: req.query.read === '1' });
});
// Where Microsoft sends the admin back. admin_consent=True: approved for the
// tenant, and every agent in it can now connect on their own.
router.get('/oauth/outlook/admin-callback', (req, res) => {
  const okd = String(req.query.admin_consent || '').toLowerCase() === 'true';
  if (!okd) console.warn(`[outlook admin-callback] ${req.query.error || 'not approved'}: ${String(req.query.error_description || '').split('\r\n')[0]}`);
  res.redirect('/microsoft-consent.html?' + (okd ? 'approved=1' : 'declined=1'));
});

// ── IMAP / SMTP (generic) ────────────────────────────────────────────────────

/**
 * POST /api/email/connect/imap
 * Body: { emailAddress, password, imapHost?, imapPort?, smtpHost?, smtpPort?, displayName? }
 * Tests connection, saves account.
 */
router.post('/connect/imap', async (req, res) => {
  try {
    if (!imap.isAvailable()) {
      return res.status(501).json({ error: 'Other email providers are not available on this server yet.' });
    }
    const b = req.body || {};
    const emailAddress = String(b.emailAddress || '').trim().toLowerCase();
    const password = String(b.password || '');
    if (!emailAddress || !password) return res.status(400).json({ error: 'Enter the email address and the password.' });

    // The password is proved against the provider's own server before anything
    // is saved: a wrong one is an error on this screen, never a mailbox that
    // looks connected and cannot send. The server is worked out from the
    // address (services/providers/imap), or taken from Advanced.
    const smtp = await imap.verifySmtp(emailAddress, password,
      { smtpHost: String(b.smtpHost || '').trim() || null, smtpPort: parseInt(b.smtpPort, 10) || null });

    const accountId = 'ea_' + crypto.randomBytes(8).toString('hex');
    // Password as the access token, the server as the refresh token, both
    // encrypted at rest. The password is never logged and never sent back.
    await emailStore.saveEmailAccount(
      accountId, req.session.userId, 'imap',
      emailAddress, String(b.displayName || '').trim().slice(0, 120) || emailAddress,
      password,
      JSON.stringify({ smtpHost: smtp.smtpHost, smtpPort: smtp.smtpPort, secure: smtp.secure, kind: smtp.kind }),
      null, ['smtp.send'], true, { memberId: req.session.memberId || null }
    );
    console.log(`[email/connect/imap] user=${req.session.userId} connected ${emailAddress} via ${smtp.smtpHost}:${smtp.smtpPort}`);
    res.json({ ok: true, accountId, provider: smtp.label, emailAddress });
  } catch (e) {
    // userMessage is written for the agent; anything else is ours and is not shown raw.
    console.error('[email/connect/imap]', e.code || '', String(e.message).slice(0, 200));
    res.status(400).json({ error: e.userMessage || 'That mailbox could not be connected. Check the address and password and try again.', code: e.code || null });
  }
});

/**
 * GET /api/email/detect?email=
 * Who hosts this address, so the connect screen can say "Zoho Mail" and how to
 * get an app password before the agent types one. No credentials involved.
 */
router.get('/detect', async (req, res) => {
  try {
    const d = await imap.detect(String(req.query.email || ''));
    res.json({ kind: d.kind, label: d.label, help: d.help, use: d.use, known: d.servers.length > 0 });
  } catch (e) { res.json({ kind: 'other', label: 'your mail server', help: '', use: null, known: false }); }
});

// ── Inbox / threads ──────────────────────────────────────────────────────────

/**
 * GET /api/email/threads?limit=50&offset=0
 */
router.get('/threads', async (req, res) => {
  try {
    const limit  = Math.min(parseInt(req.query.limit)  || 50, 100);
    const offset = parseInt(req.query.offset) || 0;
    const threads = await emailStore.getThreadsByUser(req.session.userId, limit, offset);
    res.json(threads);
  } catch (e) {
    res.status(500).json({ error: 'Failed to load threads' });
  }
});

/**
 * GET /api/email/threads/:id/messages
 */
router.get('/threads/:id/messages', async (req, res) => {
  try {
    const { pool } = require('../store');
    // Verify thread belongs to user
    const tr = await pool.query('SELECT * FROM email_threads WHERE id=$1 AND user_id=$2',
      [req.params.id, req.session.userId]);
    if (!tr.rows[0]) return res.status(404).json({ error: 'Thread not found' });

    const messages = await emailStore.getEmailsByThread(req.params.id, req.session.userId);
    res.json(messages);
  } catch (e) {
    res.status(500).json({ error: 'Failed to load messages' });
  }
});

/**
 * POST /api/email/threads/:id/read
 * Mark all messages in thread as read.
 */
router.post('/threads/:id/read', async (req, res) => {
  try {
    await emailStore.markThreadRead(req.params.id, req.session.userId);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'Failed to mark read' });
  }
});

// ── Athlete email timeline ───────────────────────────────────────────────────

/**
 * GET /api/email/athlete/:athleteId
 * Returns emails associated with a specific athlete (for CRM timeline).
 */
router.get('/athlete/:athleteId', async (req, res) => {
  try {
    const emails = await emailStore.getEmailsByAthlete(req.params.athleteId, req.session.userId);
    const threads = await emailStore.getThreadsByAthlete(req.params.athleteId, req.session.userId);
    res.json({ emails, threads });
  } catch (e) {
    res.status(500).json({ error: 'Failed to load athlete emails' });
  }
});

// ── Send email ───────────────────────────────────────────────────────────────

/**
 * POST /api/email/send
 * Body: { accountId, to[], cc[], subject, bodyHtml, threadId? }
 */
router.post('/send', async (req, res) => {
  try {
    const { accountId, to, cc, subject, bodyHtml, threadId } = req.body;
    if (!accountId || !to || !subject) {
      return res.status(400).json({ error: 'accountId, to, and subject are required' });
    }

    const account = await emailStore.getEmailAccountWithTokens(accountId);
    if (!account || account.user_id !== req.session.userId) {
      return res.status(404).json({ error: 'Account not found' });
    }

    // ── THE RULES EVERY SENDER SHARES ──────────────────────────────────────
    // A new message from the inbox is outreach like any other: not to a
    // suppressed address, not under a subject that address already got, not
    // inside four days of anything else we sent it. A reply inside an existing
    // thread is a conversation, not outreach, so only the suppression list
    // applies to it.
    const sendRules = require('../services/sendRules');
    const { pool } = require('../store');
    const recipients = (Array.isArray(to) ? to : [to]).map((a) => String(a || '').replace(/^.*<([^>]+)>.*$/, '$1').trim()).filter(Boolean);
    for (const addr of recipients) {
      const rule = await sendRules.check(pool, {
        email: addr, subject, system: threadId ? 'reply' : 'compose',
      });
      if (!rule.ok) return res.status(409).json({ error: 'Not sent: ' + rule.reason, reason: rule.kind });
    }

    // ── ONE GATE AT SEND TIME (services/sendGate, SEND_GATE_ON) ────────────
    // A new message is outreach, so each address passes the gate: never a
    // department or shared inbox, and valid within 30 days (re-verified now
    // if older). There is no card here, so no named person to hold it to; the
    // address is checked on its own. A reply inside a thread is a
    // conversation the other side started, and is not held to it.
    // Gate on or off, a platform's own address (ce@squareup.com) never sends.
    const SG = require('../services/sendGate');
    if (!threadId) {
      for (const addr of recipients) {
        const g = SG.ON()
          ? await SG.check(pool, { email: addr, typed: true, agentId: req.session.userId }, router._gateDeps || {})
            .catch((e) => ({ ok: false, code: 'not-run', retry: true, why: 'the address check failed on our side: ' + e.message }))
          : SG.platformCheck(addr);
        if (g && !g.ok) return res.status(409).json({ error: 'Not sent: ' + g.why + (g.retry ? '. Try again in a few minutes.' : '.'), reason: 'unverified', gate: g.code });
      }
    }

    // ── THE CAN-SPAM FOOTER ────────────────────────────────────────────────
    // A new message composed in the inbox is outreach: a business contact who
    // did not ask for it is about to receive commercial email, so it carries
    // the postal address and the opt-out link like every other pitch. A reply
    // inside an existing thread is a conversation the other side started, so
    // it does not -- the same line services/sendRules already draws.
    //
    // The link is per-address and there can be several recipients; the footer
    // is built for the first, because one unsubscribe link cannot mean two
    // addresses. Cold outreach is one recipient in practice.
    const canSpam = require('../services/canSpam');
    let outHtml = bodyHtml;
    if (canSpam.required(threadId ? 'reply' : 'compose') && recipients.length) {
      // The sender's own postal address (canSpam.senderAddress).
      const sa = await canSpam.senderAddress(require('../store').pool, req.session && req.session.userId);
      if (!sa.ok) return res.status(400).json({ error: sa.why, reason: 'can-spam', code: sa.code });
      try {
        outHtml = canSpam.appendHtml(bodyHtml, recipients[0], { address: sa.address });
      } catch (e) {
        if (e && e.code === 'CANSPAM_UNCONFIGURED') {
          return res.status(400).json({ error: e.message, reason: 'can-spam' });
        }
        throw e;
      }
    }

    let result;
    if (account.provider === 'gmail') {
      result = await gmail.sendEmail(account.accessToken, account.refreshToken,
        { to, cc, subject, bodyHtml: outHtml, threadId });
    } else if (account.provider === 'outlook' || account.provider === 'microsoft365') {
      result = await outlook.sendEmail(account.accessToken, account.refreshToken,
        { to, cc, subject, bodyHtml: outHtml, threadId });
    } else {
      // IMAP — password in accessToken, config in refreshToken
      const imapConfig = account.refreshToken ? JSON.parse(account.refreshToken) : {};
      result = await imap.sendEmail(account.email_address, account.accessToken, imapConfig,
        { to, cc, subject, bodyHtml: outHtml, threadId });
    }

    for (const addr of recipients) {
      await sendRules.record(pool, { email: addr, subject, system: threadId ? 'reply' : 'compose',
        agentId: req.session.userId, refId: null });
    }

    // Save sent message locally.
    // crmAssociation lives in ../services (the old './crmAssociation' path
    // resolved to routes/ and crashed the send). Wrapped in try/catch with a
    // safe stub so a missing module can never break sending.
    let crm;
    try {
      crm = require('../services/crmAssociation');
    } catch (e) {
      console.warn('[email.send] crmAssociation unavailable, skipping athlete association:', e.message);
      crm = { buildAthleteEmailMap: () => ({}) };
    }
    const athleteEmailMap = (await crm.buildAthleteEmailMap(req.session.userId)) || {};
    const allAddresses = [...(Array.isArray(to) ? to : [to]), ...(cc || [])];
    let athleteId = null;
    for (const addr of allAddresses) {
      const normalized = addr.replace(/<.+>/, '').trim().toLowerCase();
      if (athleteEmailMap[normalized]) { athleteId = athleteEmailMap[normalized]; break; }
    }

    const msgId = 'msg_sent_' + crypto.randomBytes(8).toString('hex');
    const threadKey = require('../services/emailSync').deriveThreadKey
      ? null
      : ('thr_' + crypto.createHash('sha1').update(accountId + ':' + (result.providerThreadId || msgId)).digest('hex').slice(0, 20));

    // Simple save of sent message
    await emailStore.saveEmail({
      id: msgId,
      threadId: threadKey,
      accountId,
      userId: req.session.userId,
      direction: 'sent',
      fromAddress: account.email_address,
      fromName: account.display_name,
      toAddresses: Array.isArray(to) ? to : [to],
      ccAddresses: cc || [],
      subject,
      bodyText: bodyHtml ? bodyHtml.replace(/<[^>]+>/g, '') : '',
      bodyHtml,
      providerMessageId: result.providerMessageId || msgId,
      providerThreadId:  result.providerThreadId,
      sentAt: new Date(),
      isRead: true,
      hasAttachments: false,
      athleteId,
      dealId: null,
    }).catch(() => {}); // non-fatal if save fails

    res.json({ ok: true, ...result });
  } catch (e) {
    console.error('[email/send]', e.message);
    res.status(500).json({ error: e.message || 'Failed to send email' });
  }
});

// ── Drafts ───────────────────────────────────────────────────────────────────

router.get('/drafts', async (req, res) => {
  try {
    const drafts = await emailStore.getDraftsByUser(req.session.userId);
    res.json(drafts);
  } catch (e) {
    res.status(500).json({ error: 'Failed to load drafts' });
  }
});

router.post('/drafts', async (req, res) => {
  try {
    const id = req.body.id || ('dft_' + crypto.randomBytes(8).toString('hex'));
    await emailStore.saveDraft({ id, userId: req.session.userId, ...req.body });
    res.json({ ok: true, id });
  } catch (e) {
    res.status(500).json({ error: 'Failed to save draft' });
  }
});

router.delete('/drafts/:id', async (req, res) => {
  try {
    await emailStore.deleteDraft(req.params.id, req.session.userId);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'Failed to delete draft' });
  }
});

// ── Search ───────────────────────────────────────────────────────────────────

/**
 * GET /api/email/search?q=nike&limit=30
 */
router.get('/search', async (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (!q) return res.json([]);
    const limit = Math.min(parseInt(req.query.limit) || 30, 100);
    const results = await emailStore.searchEmails(req.session.userId, q, limit);
    res.json(results);
  } catch (e) {
    res.status(500).json({ error: 'Search failed' });
  }
});

// ── Utility ──────────────────────────────────────────────────────────────────

function encodeState(obj) {
  const json = JSON.stringify(obj);
  return Buffer.from(json).toString('base64url');
}

function decodeState(state) {
  if (!state) return {};
  try {
    return JSON.parse(Buffer.from(state, 'base64url').toString('utf8'));
  } catch { return {}; }
}

// Where to send the agent back to after connecting. Carried through the OAuth state
// so a connect started from the outreach modal returns to the outreach modal instead
// of dumping them on the settings page with their draft apparently gone.
//
// THIS IS AN OPEN REDIRECT IF IT IS NOT VALIDATED, and the value survives a round
// trip through Google, so it must be re-validated on the way back rather than
// trusted because it was checked on the way out. Only a same-origin path is allowed:
// it must start with a single slash, and anything that could be read as a scheme or
// a protocol-relative host is refused outright. Returns null when it cannot be
// trusted, and the caller falls back to the default destination.
function safeReturnTo(value) {
  const v = String(value == null ? '' : value).trim();
  if (!v) return null;
  if (v.length > 512) return null;
  // Control characters, including the newline that would let a value split a header.
  if (/[\u0000-\u001f\u007f]/.test(v)) return null;
  // Must be a rooted path. "//evil.com" and "/\\evil.com" are BOTH host-relative in
  // browsers, so a single leading slash is not enough on its own.
  if (v[0] !== '/') return null;
  if (v[1] === '/' || v[1] === '\\') return null;
  // No scheme anywhere: "/redirect?to=javascript:..." is not something to pass on.
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return null;
  if (/[a-z][a-z0-9+.-]*:\/\//i.test(v)) return null;
  return v;
}

// Append the connected/error marker to a return path, respecting whatever separator
// the path already uses. The app is hash-routed, so the marker usually lands in the
// hash, which is exactly where email.js already looks for it.
function withMarker(path, marker) {
  const hashAt = path.indexOf('#');
  if (hashAt === -1) return path + (path.includes('?') ? '&' : '?') + marker;
  const head = path.slice(0, hashAt);
  const hash = path.slice(hashAt);
  return head + hash + (hash.includes('?') ? '&' : '?') + marker;
}

module.exports = router;
// Exported for tests. safeReturnTo is the open-redirect guard on the OAuth round
// trip, so it is worth testing directly rather than only through the route.
module.exports.safeReturnTo = safeReturnTo;
module.exports.withMarker = withMarker;
