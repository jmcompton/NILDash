'use strict';
// ── THE WATCHDOG: FIND IT BEFORE A CUSTOMER DOES (Dec 21 2026) ──────────────
//
// A customer was shown "Tonight's AI ceiling is reached ($2.82 of $2.50)" and
// emailed us about it. JohnMark: "Things like this should never ever happen
// ... I want things like this to be flagged and caught before it ever
// happens." And: "it needs to send me emails. I want emails beforehand about
// any problems."
//
// Every 10 minutes this looks at the app the way a customer meets it and
// emails the admin the moment something NEW is wrong. One email per problem
// per day, never a repeat every ten minutes; a problem that clears and comes
// back the next day is mailed again.
//
// WHAT IT WATCHES
//   customer errors   a customer's screen got a server error, or an internal
//                     message had to be scrubbed off it (services/
//                     customerErrors): caught here even when nobody reports it
//   slow screens      a customer waited more than SLOW_MS for an answer
//   the public pages  the home page, the sign-in page and the trial page
//                     answer, and carry no error text
//   the parts a customer touches   services/smoke: the database, the approval
//                     queue, a waiting pitch, the keys the writer and sender need
//   mailboxes         an agent with athletes whose sending mailbox dropped:
//                     their approved pitches would silently not send
//   brand stock       an agent under LOW_DAYS days of unused brands
//                     (services/brandStock): the morning five is at risk
//   under five        after the top-up, an athlete still under five
//   restarts          the server restarted RESTARTS times in an hour
//
// WATCHDOG_ON=off stops it. Nothing here spends on AI or lookups.

const ON = () => !/^(0|false|off|no)$/i.test(String(process.env.WATCHDOG_ON || '').trim());
const SLOW_MS = parseInt(process.env.WATCHDOG_SLOW_MS, 10) || 12000;
const SLOW_MIN = 3;            // this many slow answers in an hour before it is a problem
const RESTARTS = 4;
const HOUR = 60 * 60 * 1000;
const APP = () => String(process.env.APP_URL || 'https://mynildash.com').replace(/\/+$/, '');
const TO = () => process.env.ADMIN_ALERT_EMAIL || process.env.ADMIN_EMAIL || '';
const FROM = () => process.env.ADMIN_ALERT_FROM || process.env.NIGHTLY_DIGEST_FROM || 'NILDash <noreply@mynildash.com>';
const TZ = 'America/Chicago';

// ── WHAT CUSTOMERS HIT, NOTED AS IT HAPPENS ────────────────────────────────
// In memory: an hour of it, bounded. A restart loses the hour, and the boot
// itself is recorded in the database (restarts).
const _notes = [];
function note(kind, d = {}) {
  _notes.push({ at: Date.now(), kind, path: String(d.path || '').slice(0, 120), method: d.method || '', status: d.status || null,
    ms: d.ms || null, userId: d.userId || null, text: d.text ? String(d.text).slice(0, 300) : null });
  if (_notes.length > 2000) _notes.splice(0, _notes.length - 2000);
}
function recent(kind, now = Date.now()) { return _notes.filter((n) => n.kind === kind && now - n.at < HOUR); }
// Express: every customer /api answer. Admin pages are ours, not a customer's.
function middleware(req, res, next) {
  const p = req.path || '';
  if (!p.startsWith('/api/') || p.startsWith('/api/admin') || p === '/api/health') return next();
  const t0 = Date.now();
  res.on('finish', () => {
    try {
      const ms = Date.now() - t0;
      const userId = req.session && req.session.userId;
      if (res.statusCode >= 500) note('error', { path: p, method: req.method, status: res.statusCode, ms, userId });
      else if (ms >= SLOW_MS && !/stream|scan|generate|draft|pitch|import|research|assistant|fill/i.test(p)) note('slow', { path: p, method: req.method, status: res.statusCode, ms, userId });
    } catch (_) { /* never in a customer's way */ }
  });
  next();
}

let _table = null;
function ensureTable(pool) {
  if (_table) return _table;
  _table = pool.query(`CREATE TABLE IF NOT EXISTS watchdog_alerts (
      key TEXT NOT NULL, day DATE NOT NULL, title TEXT, detail TEXT, first_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), seen INT NOT NULL DEFAULT 1, emailed_at TIMESTAMPTZ, PRIMARY KEY (key, day))`)
    .then(() => pool.query(`CREATE TABLE IF NOT EXISTS watchdog_boots (at TIMESTAMPTZ NOT NULL DEFAULT NOW())`))
    .catch((e) => { _table = null; throw e; });
  return _table;
}
function central(ms) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: '2-digit', hour12: false, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms));
  const g = (t) => (parts.find((p) => p.type === t) || {}).value;
  return { hour: Number(g('hour')) % 24, weekday: g('weekday'), day: `${g('year')}-${g('month')}-${g('day')}` };
}
const byPath = (list) => { const m = new Map(); for (const n of list) { const k = `${n.method} ${n.path}`; m.set(k, (m.get(k) || 0) + 1); } return [...m.entries()].sort((a, b) => b[1] - a[1]); };

// ── THE CHECKS. Each -> [{ key, title, lines }] (empty when fine). ─────────
async function checks(pool, opts = {}) {
  const now = opts.now || Date.now();
  await ensureTable(pool);
  const out = [];
  const add = (key, title, lines) => out.push({ key, title, lines: (lines || []).filter(Boolean).slice(0, 12) });
  const safe = async (name, fn) => { try { await fn(); } catch (e) { add('watchdog-check:' + name, `The watchdog could not run its "${name}" check`, [String(e && e.message || e).slice(0, 200)]); } };

  // A customer's screen got an error, or an internal message was scrubbed off it.
  // The founder's own requests are not a customer's (Dec 21 2026: his audit
  // tests were emailed back to him as customer errors).
  const ours = new Set((await pool.query(`SELECT id FROM users WHERE role = 'admin' OR lower(email) = lower($1)`, [process.env.ADMIN_EMAIL || ''])
    .catch(() => ({ rows: [] }))).rows.map((r) => String(r.id)));
  const theirs = (list) => list.filter((n) => !n.userId || !ours.has(String(n.userId)));
  const errs = theirs(recent('error', now)), scr = theirs(recent('scrubbed', now));
  for (const [k, n] of byPath(errs).slice(0, 5)) add('error:' + k, `A customer hit an error on ${k}`, [`${n} time(s) in the last hour.`, 'They saw a plain "something went wrong", not the cause. The cause is in the server log under this path.']);
  for (const [k, n] of byPath(scr).slice(0, 5)) {
    const ex = scr.find((x) => `${x.method} ${x.path}` === k);
    add('scrubbed:' + k, `An internal message almost reached a customer on ${k}`, [`${n} time(s) in the last hour. The customer saw a plain message instead.`, ex && ex.text ? `What was held back: ${ex.text}` : null]);
  }
  const slow = theirs(recent('slow', now));
  for (const [k, n] of byPath(slow)) if (n >= SLOW_MIN) add('slow:' + k, `A screen is slow for customers: ${k}`, [`${n} answers took over ${Math.round(SLOW_MS / 1000)} seconds in the last hour.`]);

  // The public pages answer.
  if (opts.fetchImpl !== null) await safe('public pages', async () => {
    const f = opts.fetchImpl || fetch;
    for (const path of ['/', '/try', '/api/health']) {
      let why = null;
      try {
        const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 15000);
        const r = await f(APP() + path, { signal: ctrl.signal, headers: { 'User-Agent': 'NILDash-watchdog' } }); clearTimeout(t);
        const body = await r.text();
        if (!r.ok) why = `it answered HTTP ${r.status}`;
        else if (path !== '/api/health' && /Cannot GET|Internal Server Error|Application failed to respond|ECONNREFUSED|is not defined|Unexpected token/i.test(body.slice(0, 20000))) why = 'it loaded with error text on it';
        else if (path !== '/api/health' && body.length < 500) why = 'it loaded almost empty';
      } catch (e) { why = e.name === 'AbortError' ? 'it did not answer in 15 seconds' : `it could not be reached (${e.message})`; }
      if (why) add('page:' + path, `The page ${path === '/' ? 'mynildash.com' : path} is not working`, [why, 'Anyone opening it right now sees this.']);
    }
  });

  // The parts a customer touches.
  if (opts.smoke !== null) await safe('app parts', async () => {
    const s = await (opts.smoke || ((p) => require('./smoke').run(p, {})))(pool);
    for (const f of (s.failed || [])) {
      if (/last night ran/i.test(f)) continue;          // the morning alert owns the night
      add('smoke:' + String(f).split(':')[0], 'A part of the app a customer uses is failing', [String(f).slice(0, 240)]);
    }
  });

  // An agent's sending mailbox dropped.
  await safe('mailboxes', async () => {
    const agents = (await pool.query(
      `SELECT u.id, u.name FROM users u WHERE u.role IN ('agent','admin') AND u.archived IS NOT TRUE
          AND EXISTS (SELECT 1 FROM athletes a WHERE a.agent_id = u.id)
          AND EXISTS (SELECT 1 FROM email_accounts e WHERE e.user_id = u.id)`)).rows;
    const ES = opts.emailStore || require('./emailStore');
    for (const a of agents) {
      const mb = await ES.sendingMailbox(a.id).catch(() => null);
      if (mb && !mb.connected) add('mailbox:' + a.id, `${a.name || a.id}'s mailbox cannot send`, [mb.why || 'not connected', 'Their approved pitches and follow-ups will not go out until it is reconnected. They may not know yet.']);
    }
  });

  // Brand stock.
  await safe('brand stock', async () => {
    const g = await require('./brandStock').gauge(pool);
    for (const a of g.low) add('stock:' + a.agentId, `${a.name} is running low on brands: ${a.days} day(s) left`, [`${a.unused} unused brands for ${a.athletes} athlete(s). Under ${g.lowDays} days puts the morning five at risk.`, 'The daily build is trying more brands today.']);
  });

  // Still under five after the top-up (7 to 11am Central, on a morning the night ran).
  await safe('under five', async () => {
    const c = central(now);
    if (c.hour < 7 || c.hour >= 11) return;
    const r = (await pool.query(
      `SELECT a.data->>'name' AS name, u.name AS agent, h.n FROM athletes a JOIN users u ON u.id = a.agent_id
         JOIN outreach_queue_runs r ON r.agent_id = a.agent_id AND r.run_date = $1
         CROSS JOIN LATERAL (SELECT COUNT(*)::int AS n FROM outreach_queue q WHERE q.athlete_id = a.id AND q.state = 'queued'
                AND ((q.channel = 'email' AND q.email_verified) OR q.channel = 'program')) h
        WHERE u.archived IS NOT TRUE AND r.finished_at IS NOT NULL AND COALESCE(r.note, '') NOT LIKE 'skipped:%'
          AND COALESCE(a.data->>'outreachHold', 'false') <> 'true' AND h.n < 5
        ORDER BY h.n, u.name LIMIT 60`, [c.day])).rows;
    if (r.length) add('under-five:' + c.day, `${r.length} athlete(s) are still under five pitches this morning`,
      r.slice(0, 10).map((x) => `${x.name} (${x.agent}): ${x.n} of 5`).concat(r.length > 10 ? [`and ${r.length - 10} more`] : []));
  });

  // The session secret (Dec 21 2026 audit): without it every sign-in cookie
  // is signed with a default anyone can read in the code. Only whether it is
  // set is looked at, never its value.
  if (!process.env.SESSION_SECRET) add('config:session-secret', 'Sign-ins are not secure: the session secret is not set', ['Set SESSION_SECRET on the server. Until then a sign-in cookie could be forged.']);

  // A restart loop.
  await safe('restarts', async () => {
    const n = (await pool.query(`SELECT COUNT(*)::int AS n FROM watchdog_boots WHERE at > NOW() - interval '1 hour'`)).rows[0].n;
    if (n >= RESTARTS) add('restarts', `The server restarted ${n} times in the last hour`, ['A crash loop logs customers out and stops anything that was running.']);
  });
  return out;
}

function render(fresh, open) {
  const L = [`${fresh.length} new problem(s) found by the watchdog.`, ''];
  for (const p of fresh) { L.push(p.title.toUpperCase()); for (const x of p.lines) L.push('  ' + x); L.push(''); }
  const older = open.filter((o) => !fresh.some((f) => f.key === o.key));
  if (older.length) { L.push('Still open from earlier today:'); for (const o of older) L.push('  ' + o.title); L.push(''); }
  L.push('Status: ' + APP() + '/admin/status');
  const text = L.join('\n');
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return { subject: fresh.length === 1 ? `NILDash watchdog: ${fresh[0].title}` : `NILDash watchdog: ${fresh.length} problems found`,
    text, html: `<pre style="font:14px/1.5 -apple-system,Segoe UI,sans-serif;white-space:pre-wrap">${esc(text)}</pre>` };
}
async function _send(msg) {
  if (!TO()) throw new Error('no alert destination: neither ADMIN_ALERT_EMAIL nor ADMIN_EMAIL is set');
  if (!process.env.RESEND_API_KEY) throw new Error('RESEND_API_KEY is not set');
  const r = await require('./resendChecked').makeResend(process.env.RESEND_API_KEY).emails.send({ from: FROM(), to: TO(), subject: msg.subject, text: msg.text, html: msg.html });
  if (r && r.error) throw new Error(r.error.message || JSON.stringify(r.error));
  return r;
}

// One pass. -> { problems, fresh, emailed }
async function tick(pool, opts = {}) {
  if (!opts.force && !ON()) return { skipped: 'off' };
  await ensureTable(pool);
  const now = opts.now || Date.now();
  const day = central(now).day;
  const found = await checks(pool, opts);
  const fresh = [];
  for (const p of found) {
    const r = await pool.query(
      `INSERT INTO watchdog_alerts (key, day, title, detail) VALUES ($1,$2,$3,$4)
       ON CONFLICT (key, day) DO UPDATE SET last_at = NOW(), seen = watchdog_alerts.seen + 1, title = EXCLUDED.title, detail = EXCLUDED.detail
       RETURNING emailed_at`, [p.key, day, p.title, p.lines.join('\n')]);
    if (!r.rows[0].emailed_at) fresh.push(p);
  }
  let emailed = false, sendError = null;
  if (fresh.length) {
    try {
      await (opts.send || _send)(render(fresh, found));
      emailed = true;
      await pool.query(`UPDATE watchdog_alerts SET emailed_at = NOW() WHERE day = $1 AND key = ANY($2::text[])`, [day, fresh.map((p) => p.key)]);
    } catch (e) { sendError = e.message; console.error('[watchdog] email not sent: ' + e.message); }
  }
  if (found.length) console.log(`[watchdog] ${found.length} problem(s), ${fresh.length} new${emailed ? ', emailed' : ''}: ${found.map((p) => p.key).join(', ')}`);
  return { problems: found, fresh: fresh.map((p) => p.key), emailed, sendError };
}

function start(pool) {
  ensureTable(pool).then(() => pool.query(`INSERT INTO watchdog_boots DEFAULT VALUES`)).then(() => pool.query(`DELETE FROM watchdog_boots WHERE at < NOW() - interval '2 days'`)).catch((e) => console.error('[watchdog] boot: ' + e.message));
  const t = setInterval(() => { if (ON()) tick(pool).catch((e) => console.error('[watchdog] tick failed: ' + e.message)); }, 10 * 60 * 1000);
  if (t.unref) t.unref();
  setTimeout(() => { if (ON()) tick(pool).catch((e) => console.error('[watchdog] first tick failed: ' + e.message)); }, 4 * 60 * 1000).unref();
  return t;
}
async function today(pool) {
  await ensureTable(pool);
  return (await pool.query(`SELECT key, title, detail, first_at, last_at, seen, emailed_at FROM watchdog_alerts WHERE day > CURRENT_DATE - 3 ORDER BY last_at DESC LIMIT 100`)).rows;
}

module.exports = { ON, note, recent, middleware, checks, render, tick, start, today, ensureTable, SLOW_MS, _reset: () => { _notes.length = 0; _table = null; } };
