'use strict';
// ── DOES THIS ADDRESS ACCEPT MAIL? ───────────────────────────────────────────
//
// Nothing checked, before this. screenEmail decides whether we SHOULD mail an
// address -- shape, role words, domain matching the business -- and none of that
// asks whether a mailbox exists. The only feedback loop was the bounce, which
// arrives after the send, on the agent's own sending reputation.
//
// TWO STEPS, CHEAPEST FIRST.
//
//   1. MX. Free, ~20ms, no vendor. If the domain publishes no mail exchanger it
//      takes no mail, full stop, and there is nothing to pay a verifier to tell
//      us. Catches dead domains, typos and parked domains.
//   2. HUNTER. Only for addresses that cleared MX. Reuses the key, the cache and
//      the monthly budget that hunterLookup already owns -- a second vendor for
//      one field would be a second bill, a second outage and a second thing to
//      reason about.
//
// THREE ANSWERS, AND THE THIRD IS THE IMPORTANT ONE.
//
//   valid    the verifier confirmed the mailbox
//   invalid  the domain takes no mail, or the verifier said undeliverable
//   unknown  catch-all, risky, or the check could not run
//
// `unknown` is NOT a failure and does not hold a card back. A domain configured
// to accept all mail -- which is most of Google Workspace and Microsoft 365, and
// therefore most of the independent restaurants, bike shops and gyms this
// product exists to reach -- returns accept-all from every verifier on the
// market. Treating that as bad would cost far more reach than it saves. The card
// shows the address as unverified and the agent decides, which is the same
// stance the compliance gate and the domain gate already take: proceed, and say
// what you do not know.
//
// A CHECK THAT COULD NOT RUN IS NOT A VERDICT. No Hunter key, a 429, a timeout:
// all of those are `unknown` and none of them is cached as a finding. Caching an
// outage would mark a live address dead for as long as the row survived.

const dns = require('dns').promises;
const store = require('../store');

const MX_TIMEOUT_MS = parseInt(process.env.MX_TIMEOUT_MS, 10) || 4000;
// A verification is a fact about a mailbox, and mailboxes do not churn weekly.
// Long enough that the same local business costs nothing on the second athlete.
const CACHE_DAYS = parseInt(process.env.EMAIL_VERIFY_CACHE_DAYS, 10) || 90;

const norm = (e) => String(e || '').trim().toLowerCase();
const domainOf = (e) => { const p = norm(e).split('@'); return p.length === 2 ? p[1] : null; };

// ── The store ───────────────────────────────────────────────────────────────
// maxAgeDays: a shorter window than CACHE_DAYS (the nightly fill's cache
// mode takes only a verdict from the last 30 days: services/hunterPace).
async function cached(pool, emails, maxAgeDays) {
  const list = (emails || []).map(norm).filter(Boolean);
  if (!list.length) return new Map();
  try {
    const rows = (await pool.query(
      `SELECT email, result, detail, source, status FROM email_verification
        WHERE email = ANY($1::text[])
          AND checked_at > NOW() - ($2 || ' days')::interval`,
      [list, String(Math.min(CACHE_DAYS, Number(maxAgeDays) > 0 ? Number(maxAgeDays) : CACHE_DAYS))])).rows;
    return new Map(rows.map((r) => [r.email, r]));
  } catch (e) {
    console.error('[email-verify] cache read:', e.message);
    return new Map();
  }
}

async function record(pool, email, result, detail, source, status) {
  try {
    await pool.query(
      `INSERT INTO email_verification (email, result, detail, source, status, checked_at)
       VALUES ($1,$2,$3,$4,$5, NOW())
       ON CONFLICT (email) DO UPDATE
         SET result = EXCLUDED.result, detail = EXCLUDED.detail,
             source = EXCLUDED.source, status = EXCLUDED.status, checked_at = NOW()`,
      [norm(email), result, detail || null, source || null, status || null]);
  } catch (e) { console.error('[email-verify] write:', e.message); }
}

// Hunter's status for a stored verdict. Rows written before the status column
// carry it only in the detail text ("the verifier says accept_all").
function statusOf(row) {
  if (!row) return null;
  if (row.status) return String(row.status).toLowerCase();
  const m = String(row.detail || '').match(/the verifier says ([a-z_]+)/i);
  if (m) return m[1].toLowerCase();
  return row.result === 'valid' ? 'valid' : row.result === 'invalid' && row.source === 'mx' ? 'no-mx' : null;
}

// ── Step 1: MX ──────────────────────────────────────────────────────────────
// Per DOMAIN, not per address, and memoised for the life of the call: a batch of
// drafts for one business is one lookup, not five.
//
// RFC 5321 IMPLICIT MX. A domain with no MX record is not thereby dead: the
// standard says a sender falls back to the domain's own A or AAAA address and
// delivers there, and a few small businesses run mail exactly that way. So
// "no MX" is not a verdict on its own. The answer comes in three parts:
//   MX found            ok: true
//   no MX, but A/AAAA   ok: null, implicit: true. Unverified, never undeliverable:
//                       the address is still offered and the card says why.
//   no MX, no A, no AAAA, or NXDOMAIN
//                       ok: false. Nothing to deliver to.
// RFC 7505 NULL MX. A single MX whose exchange is "." (Node reports the root as
// "" or ".") is the domain saying, in the record itself, that it takes no
// mail. That is a real NO.
// A timeout or a resolver failure on any of the lookups is ok: null WITHOUT
// implicit: it could not be checked, and it is checked again next time.
const NOT_THERE = new Set(['ENOTFOUND', 'NXDOMAIN']);
const NO_DATA = new Set(['ENODATA']);
const codeOf = (e) => String(e && (e.code || e.message) || 'error');
const withTimeout = (p) => Promise.race([
  p, new Promise((_, rej) => setTimeout(() => rej(new Error('mx-timeout')), MX_TIMEOUT_MS)),
]);

let _bk = null;
function _backup() {
  if (!_bk) { _bk = new (require('dns').promises.Resolver)({ timeout: Math.min(MX_TIMEOUT_MS, 3000), tries: 2 }); _bk.setServers(['1.1.1.1', '8.8.8.8']); }
  return _bk;
}
function isNullMx(recs) {
  const real = recs.filter((r) => r && String(r.exchange || '').trim() !== '' && String(r.exchange).trim() !== '.');
  return recs.length > 0 && real.length === 0;
}

// Does the domain have an address record at all? 'yes' | 'no' | code (the
// lookup did not complete).
async function hasAddress(domain, resolve) {
  try {
    const recs = await withTimeout(resolve(domain));
    return (recs && recs.length) ? 'yes' : 'no';
  } catch (e) {
    const code = codeOf(e);
    return (NOT_THERE.has(code) || NO_DATA.has(code)) ? 'no' : code;
  }
}

async function implicitMx(domain) {
  const [a, aaaa] = await Promise.all([hasAddress(domain, (d) => dns.resolve4(d)), hasAddress(domain, (d) => dns.resolve6(d))]);
  if (a === 'yes' || aaaa === 'yes') {
    return { ok: null, implicit: true, why: 'the domain has no MX record but resolves, so it may still accept mail' };
  }
  if (a === 'no' && aaaa === 'no') return { ok: false, why: 'the domain publishes no mail server and no address (no MX, A or AAAA record)' };
  const code = a !== 'no' ? a : aaaa;
  return { ok: null, why: 'the address lookup did not complete (' + code + ')' };
}

async function hasMx(domain, memo) {
  if (!domain) return { ok: false, why: 'no domain' };
  if (memo && memo.has(domain)) return memo.get(domain);
  let out;
  try {
    const recs = await withTimeout(dns.resolveMx(domain));
    if (recs && recs.length) {
      out = isNullMx(recs)
        ? { ok: false, why: 'the domain declines all mail (null MX record)' }
        : { ok: true };
    } else {
      out = await implicitMx(domain);
    }
  } catch (e0) {
    // A SECOND RESOLVER BEFORE GIVING UP (Dec 9 2026). On Dec 8 night the
    // MX lookup failed to complete for hundreds of addresses at once, and
    // every one was dropped: Azel, Greydon, Cameron and Cayden got nothing.
    // A timeout or resolver error is asked again of public resolvers.
    let e = e0;
    if (process.env.MX_BACKUP !== 'off' && !NOT_THERE.has(codeOf(e0)) && !NO_DATA.has(codeOf(e0))) {
      try {
        const recs = await withTimeout(_backup().resolveMx(domain));
        if (recs && recs.length) { out = isNullMx(recs) ? { ok: false, why: 'the domain declines all mail (null MX record)' } : { ok: true }; if (memo) memo.set(domain, out); return out; }
        out = await implicitMx(domain); if (memo) memo.set(domain, out); return out;
      } catch (e1) { e = e1; }
    }
    const code = codeOf(e);
    if (NOT_THERE.has(code)) {
      out = { ok: false, why: 'the domain does not exist' };
    } else if (NO_DATA.has(code)) {
      // The name exists and simply has no MX record: the implicit MX rule.
      out = await implicitMx(domain);
    } else {
      // A timeout or a resolver failure says nothing about the domain.
      out = { ok: null, why: 'the MX lookup did not complete (' + code + ')' };
    }
  }
  if (memo) memo.set(domain, out);
  return out;
}

// ── Step 2: Hunter ──────────────────────────────────────────────────────────
// Hunter's verifier returns a `status`. Mapped conservatively: only `invalid`
// holds a card back, and everything ambiguous is unknown.
const HUNTER_INVALID = new Set(['invalid', 'disposable']);
const HUNTER_VALID = new Set(['valid']);

// `deliverability` is Hunter's `result` field. A webmail address (gmail,
// yahoo) comes back status 'webmail'; when Hunter could still check the
// mailbox it says deliverable, and that is a confirmed mailbox.
function mapHunter(status, deliverability) {
  const s = String(status || '').trim().toLowerCase();
  if (HUNTER_INVALID.has(s)) return { result: 'invalid', detail: `the verifier says ${s}` };
  if (HUNTER_VALID.has(s)) return { result: 'valid', detail: 'the verifier confirmed the mailbox' };
  if (s === 'webmail' && String(deliverability || '').toLowerCase() === 'deliverable') {
    return { result: 'valid', detail: 'the verifier confirmed the mailbox (webmail, deliverable)' };
  }
  // accept_all, webmail, unknown, and anything new Hunter adds later.
  return { result: 'unknown', detail: s ? `the verifier says ${s}` : 'the verifier could not say' };
}

// ── The one entry point ─────────────────────────────────────────────────────
// verifyMany(pool, emails, opts) -> Map(email -> { result, detail, source })
// opts.verifier lets a test supply Hunter's answer; production injects the real
// one from hunterLookup so this file never owns a key or a budget.
// CONCURRENCY, because a caller can now be a page load. This ran strictly one
// address at a time, which was fine behind an overnight job and is not fine in
// front of an agent waiting for Home: fifteen addresses became fifteen serial
// round trips. The work is almost entirely network wait, so a small fan-out
// costs nothing and turns the total into roughly the slowest one.
const CONCURRENCY = parseInt(process.env.EMAIL_VERIFY_CONCURRENCY, 10) || 5;

// A DEADLINE, because a page must not be able to hang on a resolver. Past it,
// addresses not yet checked come back `unknown` and nothing is written -- the
// same answer an outage gives, for the same reason.
async function verifyMany(pool, emails, opts = {}) {
  const list = Array.from(new Set((emails || []).map(norm).filter(Boolean)));
  const out = new Map();
  if (!list.length) return out;

  const known = opts.force ? new Map() : await cached(pool, list, opts.maxAgeDays);
  const memo = new Map();
  const deadline = opts.deadlineMs ? Date.now() + opts.deadlineMs : null;
  const outOfTime = () => deadline !== null && Date.now() > deadline;

  const one = async (email) => {
    const hit = known.get(email);
    if (hit) { out.set(email, { result: hit.result, detail: hit.detail, source: hit.source, status: statusOf(hit), cached: true }); return; }

    if (outOfTime()) {
      out.set(email, { result: 'unknown', detail: 'the check ran out of time', source: 'deadline' });
      return;
    }

    const mx = await hasMx(domainOf(email), memo);
    if (mx.ok === false) {
      await record(pool, email, 'invalid', mx.why, 'mx', 'no-mx');
      out.set(email, { result: 'invalid', detail: mx.why, source: 'mx', status: 'no-mx' });
      return;
    }
    if (mx.ok === null && typeof opts.verifier !== 'function') {
      // Could not check, or implicit MX, and no verifier to ask: unknown, not cached.
      out.set(email, { result: 'unknown', detail: mx.why, source: 'mx', implicit: mx.implicit === true });
      return;
    }
    // OUR LOOKUP FAILING IS NOT A VERDICT ON THE ADDRESS (Dec 9 2026). The MX
    // check is only a free filter in front of the verifier. When it could not
    // complete (even on the backup resolvers), or the domain has no MX record
    // but resolves, the verifier is asked: it checks the mail server itself,
    // and its answer is the one that counts.

    if (typeof opts.verifier !== 'function') {
      // MX passed and there is no verifier configured. That is genuinely all we
      // know, and it is not cached as a finding for the same reason.
      out.set(email, { result: 'unknown', detail: 'no mailbox verifier configured', source: 'mx' });
      return;
    }

    if (outOfTime()) {
      out.set(email, { result: 'unknown', detail: 'the check ran out of time', source: 'deadline' });
      return;
    }

    let v = null;
    try {
      // THE DEADLINE HAS TO BOUND THE CALL, NOT JUST PRECEDE IT. Checking the
      // clock and then awaiting an 8-second vendor timeout means the deadline
      // was never a deadline: one hung request and the page waits the full
      // eight. Raced against whatever time is left, so the worst case for a
      // caller in front of a page is the deadline it asked for.
      const left = deadline === null ? null : Math.max(0, deadline - Date.now());
      v = left === null
        ? await opts.verifier(email)
        : await Promise.race([
          opts.verifier(email),
          new Promise((res) => setTimeout(
            () => res({ ok: false, why: 'the verifier did not answer in time' }), left)),
        ]);
    } catch (e) {
      console.warn('[email-verify] verifier failed for ' + email + ': ' + e.message);
    }
    if (!v || v.ok === false) {
      // The call failed, or a budget refused it. Not a verdict, not cached.
      out.set(email, { result: 'unknown', detail: (v && v.why) || 'the verifier could not be reached', source: 'hunter', status: null, notRun: true, budget: !!(v && v.budget) });
      return;
    }
    const m = mapHunter(v.status, v.result);
    const st = v.status ? String(v.status).toLowerCase() : null;
    // source stays 'hunter' (it means "the mailbox verifier answered", and
    // callers branch on it); provider says which vendor it was.
    await record(pool, email, m.result, m.detail, 'hunter', st);
    out.set(email, { ...m, source: 'hunter', status: st, provider: v.provider || 'hunter' });
  };

  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= list.length) return;
      try { await one(list[i]); } catch (e) {
        // One bad address must not lose the whole batch.
        console.warn('[email-verify] ' + list[i] + ': ' + e.message);
        if (!out.has(list[i])) out.set(list[i], { result: 'unknown', detail: e.message, source: 'error' });
      }
    }
  };
  const lanes = Math.max(1, Math.min(opts.concurrency || CONCURRENCY, list.length));
  await Promise.all(Array.from({ length: lanes }, worker));
  return out;
}

module.exports = { verifyMany, hasMx, mapHunter, statusOf, cached, record, domainOf, norm, CACHE_DAYS, _isNullMx: isNullMx };
