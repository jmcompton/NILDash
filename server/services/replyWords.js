'use strict';
// ── A REPLY ALWAYS SHOWS ITS WORDS (Dec 15 2026) ─────────────────────────────
// Festivities Event Center answered one of Zane's follow-ups with "please
// stop", and NILDash showed the reply blank. Zane had to text to find out what
// it said. Two ways a reply lost its words:
//   1. The email had only an HTML part. The inbound route stored the text
//      part, which was empty, and never read the HTML.
//   2. Fetching the full email from Resend failed or came back empty (it can
//      lag the webhook by a few seconds), and nothing ever asked again.
// Here: the words are the text part, else the HTML read as text; the fetch is
// tried again before giving up; and any reply still without words is filled
// in later from the stored HTML or a fresh fetch of the same email.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// HTML read as plain text.
function htmlToText(html) {
  const h = String(html || '');
  if (!h.trim()) return '';
  return h.replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d|blockquote)>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#39;|&rsquo;|&lsquo;/g, "'").replace(/&quot;|&ldquo;|&rdquo;/g, '"').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// The words of an email: its text part, or its HTML read as text. '' if none.
function wordsOf({ text, html } = {}) {
  const t = String(text || '').trim();
  if (t) return t;
  return htmlToText(html);
}

// The full received email from Resend, tried again while it is missing or
// empty. -> { text, html, headers, data } (fields '' / null when it never came)
async function fetchInbound(resend, emailId, { tries = 3, waitMs = [1500, 5000], wait = sleep } = {}) {
  let last = null, lastErr = null;
  for (let i = 0; i < tries; i++) {
    try {
      const got = await resend.emails.receiving.get(emailId);
      if (got && got.error) throw new Error(got.error.message || JSON.stringify(got.error));
      const d = got && got.data ? got.data : got;
      last = d || null;
      // Here when it has a body, or headers: a delivery report can be headers
      // and nothing else. Missing altogether is what Resend's lag looks like.
      if (d && (String(d.text || '').trim() || String(d.html || '').trim() || (Array.isArray(d.headers) ? d.headers.length : d.headers))) break;
    } catch (e) { lastErr = e; }
    if (i < tries - 1) await wait(waitMs[Math.min(i, waitMs.length - 1)]);
  }
  if (!last && lastErr) console.error('[replyWords] receiving.get(' + emailId + ') failed after ' + tries + ' tries:', lastErr.message);
  return { text: (last && last.text) || '', html: (last && last.html) || '', headers: (last && last.headers) || null, data: last };
}

// Every reply of the last `days` days still without words: read from its
// stored HTML, else fetched again from Resend by the inbound email's id.
// -> number filled
async function refillBlank(pool, { resend = null, days = 30, limit = 100, fetchOpts } = {}) {
  const rows = (await pool.query(
    `SELECT l.id, l.reply_html,
            (SELECT m.email_id FROM inbound_messages m
              WHERE m.matched_outreach_id = l.id AND m.classification = 'reply' AND m.email_id IS NOT NULL
              ORDER BY m.id DESC LIMIT 1) AS email_id
       FROM outreach_logs l
      WHERE l.replied_at IS NOT NULL AND l.replied_at > NOW() - ($1 || ' days')::interval
        AND COALESCE(BTRIM(l.reply_text), '') = ''
      ORDER BY l.replied_at DESC LIMIT $2`, [String(days), limit]).catch((e) => { console.error('[replyWords] scan:', e.message); return { rows: [] }; })).rows;
  let n = 0;
  for (const r of rows) {
    let text = htmlToText(r.reply_html), html = null;
    if (!text && r.email_id && resend) {
      const got = await fetchInbound(resend, r.email_id, { tries: 2, ...(fetchOpts || {}) });
      text = wordsOf(got); html = got.html || null;
    }
    if (!text) continue;
    await pool.query(`UPDATE outreach_logs SET reply_text = $2, reply_html = COALESCE(reply_html, $3), updated_at = NOW() WHERE id = $1`,
      [r.id, text.slice(0, 20000), html]).catch((e) => console.error('[replyWords] fill:', e.message));
    n++;
    // A "please stop" that arrived without words is honored once the words are here.
    try {
      const S = require('./suppression');
      if (S.isStopRequest && S.isStopRequest(text)) {
        const log = (await pool.query('SELECT id, agent_id, reply_from, sent_to_email FROM outreach_logs WHERE id = $1', [r.id])).rows[0];
        const addr = ((String(log.reply_from || '').match(/[^\s<>"]+@[^\s<>"]+/) || [])[0] || log.sent_to_email || '').toLowerCase();
        if (addr) await S.optOut(pool, addr, { reason: 'they asked us to stop', agentId: log.agent_id, outreachId: log.id });
      }
    } catch (e) { console.error('[replyWords] opt-out check:', e.message); }
  }
  return n;
}

module.exports = { htmlToText, wordsOf, fetchInbound, refillBlank };
