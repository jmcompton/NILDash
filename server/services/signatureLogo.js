'use strict';
// ── THE SIGNATURE WITH A LOGO (Dec 9 2026) ───────────────────────────────────
//
// An agent can add a logo to the signature. The plain-text signature stays the
// source of truth (it is what the writer appends to every pitch and follow-up,
// byte for byte); this only changes how it LOOKS on the wire: when the agent
// has a logo, the signature's last paragraph in the outgoing HTML is swapped
// for a small table, logo on the left, an accent rule, then the lines.
//
//   line 1   name      bold, accent color
//   line 2   title     grey
//   line 3   company   capitals, spaced, accent color
//   the rest           a web address, an email or a phone becomes a link; any
//                      other last line is a tagline in italics
//
// SAFE BY DESIGN. The swap only happens when the email's LAST paragraph is a
// signature: the saved one word for word, or any multi-line block that opens
// with the agent's name on its own line (a draft written before the signature
// was changed). That block becomes the CURRENT saved signature, so Settings
// is the truth. A last paragraph that merely mentions the name is left alone,
// and nothing above the last paragraph is ever touched.
//
// The logo is stored here (a small PNG, resized in the browser before upload)
// and served from /sig/<user>/<version>.png on our own domain, so it is one
// image from one known host, not a hotlink to the agent's website.

const MAX_BYTES = 300 * 1024;
const DEFAULT_ACCENT = '#1E3A8A';

async function ensureTable(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS agent_signature_logos (
    user_id TEXT PRIMARY KEY,
    png BYTEA NOT NULL,
    mime TEXT NOT NULL DEFAULT 'image/png',
    width INT, height INT,
    accent TEXT,
    version TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function validAccent(v) {
  const s = String(v == null ? '' : v).trim();
  return /^#[0-9a-f]{6}$/i.test(s) ? s.toUpperCase() : '';
}

// PNG or JPEG only, as a data URL, under the size cap. Width and height come
// from the file's own header, not from what the page says.
function parseImage(dataUrl) {
  const m = String(dataUrl || '').match(/^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=\s]+)$/);
  if (!m) return { ok: false, why: 'Upload a PNG or JPG image.' };
  const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  if (!buf.length) return { ok: false, why: 'That image is empty.' };
  if (buf.length > MAX_BYTES) return { ok: false, why: 'That image is too large. Keep it under 300 KB.' };
  let width = null, height = null;
  if (m[1] === 'image/png') {
    if (buf.slice(1, 4).toString('ascii') !== 'PNG') return { ok: false, why: 'That file is not a PNG.' };
    width = buf.readUInt32BE(16); height = buf.readUInt32BE(20);
  } else {
    if (buf[0] !== 0xFF || buf[1] !== 0xD8) return { ok: false, why: 'That file is not a JPG.' };
    for (let i = 2; i < buf.length - 9;) {
      if (buf[i] !== 0xFF) { i++; continue; }
      const marker = buf[i + 1];
      if (marker >= 0xC0 && marker <= 0xC3) { height = buf.readUInt16BE(i + 5); width = buf.readUInt16BE(i + 7); break; }
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  if (!width || !height || width > 2000 || height > 2000) return { ok: false, why: 'That image could not be read.' };
  return { ok: true, buf, mime: m[1], width, height };
}

async function get(pool, userId) {
  try {
    await ensureTable(pool);
    const r = await pool.query(`SELECT width, height, accent, version, mime FROM agent_signature_logos WHERE user_id = $1`, [String(userId)]);
    return r.rows[0] || null;
  } catch (_) { return null; }
}

async function save(pool, userId, dataUrl, accent) {
  const img = parseImage(dataUrl);
  if (!img.ok) return img;
  await ensureTable(pool);
  const version = Date.now().toString(36);
  await pool.query(
    `INSERT INTO agent_signature_logos (user_id, png, mime, width, height, accent, version, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
     ON CONFLICT (user_id) DO UPDATE SET png = EXCLUDED.png, mime = EXCLUDED.mime, width = EXCLUDED.width,
       height = EXCLUDED.height, accent = COALESCE(EXCLUDED.accent, agent_signature_logos.accent),
       version = EXCLUDED.version, updated_at = NOW()`,
    [String(userId), img.buf, img.mime, img.width, img.height, validAccent(accent) || null, version]);
  return { ok: true, version };
}

async function setAccent(pool, userId, accent) {
  const a = validAccent(accent);
  if (!a) return { ok: false, why: 'Pick a color like #1E3A8A.' };
  await ensureTable(pool);
  await pool.query(`UPDATE agent_signature_logos SET accent = $2, updated_at = NOW() WHERE user_id = $1`, [String(userId), a]);
  return { ok: true };
}

async function remove(pool, userId) {
  await ensureTable(pool);
  await pool.query(`DELETE FROM agent_signature_logos WHERE user_id = $1`, [String(userId)]);
  return { ok: true };
}

async function image(pool, userId, version) {
  await ensureTable(pool);
  const r = await pool.query(`SELECT png, mime, version FROM agent_signature_logos WHERE user_id = $1`, [String(userId)]);
  const row = r.rows[0];
  if (!row) return null;
  return { buf: row.png, mime: row.mime, current: row.version === String(version || '') };
}

function logoUrl(userId, logo, base) {
  const b = (base === '' ? '' : String(base || process.env.APP_URL || 'https://mynildash.com')).replace(/\/+$/, '');
  return b + '/sig/' + encodeURIComponent(String(userId)) + '/' + encodeURIComponent(logo.version) + '.png';
}

// One line of the signature, linked when it is a web address, an email or a phone.
function lineHtml(line, accent) {
  const t = String(line).trim();
  const a = 'color:' + accent + ';text-decoration:underline';
  if (/^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(t)) return '<a href="mailto:' + esc(t) + '" style="' + a + '">' + esc(t) + '</a>';
  if (/^(https?:\/\/)?(www\.)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(t) && !/^\d/.test(t)) {
    const href = /^https?:\/\//i.test(t) ? t : 'https://' + t;
    return '<a href="' + esc(href) + '" style="' + a + '">' + esc(t) + '</a>';
  }
  const digits = t.replace(/\D/g, '');
  if (/^[\d\s().+-]+$/.test(t) && digits.length >= 10 && digits.length <= 15) {
    return '<a href="tel:+' + (digits.length === 10 ? '1' + digits : digits) + '" style="' + a + '">' + esc(t) + '</a>';
  }
  return null;
}

// The table that replaces the plain signature. Tables and inline styles only:
// that is what Gmail, Outlook and Apple Mail all render the same way.
function richHtml(sig, logo, src, opts = {}) {
  const lines = String((sig && sig.text) || '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length || !logo || !src) return '';
  const accent = validAccent(logo.accent) || DEFAULT_ACCENT;
  const w = 96;
  const h = logo.width && logo.height ? Math.round(logo.height * w / logo.width) : w;
  const out = [];
  out.push('<div style="font-size:16px;font-weight:700;color:' + accent + ';line-height:1.3">' + esc(lines[0]) + '</div>');
  if (lines[1]) out.push('<div style="font-size:13px;color:#555555;line-height:1.5">' + esc(lines[1]) + '</div>');
  if (lines[2]) out.push('<div style="font-size:12px;font-weight:700;letter-spacing:3px;text-transform:uppercase;color:' + accent + ';line-height:1.8;margin-bottom:4px">' + esc(lines[2]) + '</div>');
  const rest = lines.slice(3);
  rest.forEach((l, i) => {
    const linked = lineHtml(l, accent);
    if (linked) out.push('<div style="font-size:13px;line-height:1.6">' + linked + '</div>');
    else if (i === rest.length - 1) out.push('<div style="font-size:13px;font-style:italic;color:' + accent + ';line-height:1.6;margin-top:4px">' + esc(l) + '</div>');
    else out.push('<div style="font-size:13px;color:#333333;line-height:1.6">' + esc(l) + '</div>');
  });
  if (sig.url) {
    const label = String(opts.linkLabel || 'Schedule a call');
    out.push('<div style="font-size:13px;line-height:1.6"><a href="' + esc(sig.url) + '" style="color:' + accent + ';text-decoration:underline">' + esc(label) + '</a></div>');
  }
  const company = lines[2] || lines[0];
  return '<table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;font-family:Arial,Helvetica,sans-serif;margin-top:8px">'
    + '<tr><td style="vertical-align:middle;padding:0 16px 0 0">'
    + '<img src="' + esc(src) + '" width="' + w + '" height="' + h + '" alt="' + esc(company) + '" style="display:block;border:0;width:' + w + 'px;height:' + h + 'px">'
    + '</td><td style="vertical-align:middle;border-left:2px solid ' + accent + ';padding:0 0 0 16px">'
    + out.join('') + '</td></tr></table>';
}

// Text of an HTML tail, for comparing: tags out, entities back, whitespace
// collapsed. Every converter in the app (send path, queue, prewarm, review)
// renders the signature slightly differently; they all read the same here.
function textOfTail(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();
}
const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim();

// Swap the trailing plain signature for the rich one. Untouched unless the
// HTML ends with the signature's exact words.
function brand(html, sig, logo, src, opts) {
  const h = String(html == null ? '' : html);
  if (!sig || !sig.text || !logo || !src) return h;
  const want = norm([sig.text, sig.url].filter(Boolean).join(' '));
  const first = String(sig.text).split('\n').map((l) => l.trim()).find(Boolean) || '';
  const firstEsc = first.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  let at = h.lastIndexOf(firstEsc);
  if (at === -1) at = h.lastIndexOf(first);
  if (at === -1) return h;
  const before = h.slice(0, at);
  const open = Math.max(before.lastIndexOf('<p'), before.lastIndexOf('<div'));
  if (open === -1) return h;
  // Nothing but the opening tag between it and the name.
  if (/[^\s]/.test(before.slice(open).replace(/^<(p|div)\b[^>]*>/i, ''))) return h;
  const tail = h.slice(open);
  const exact = textOfTail(tail) === want;
  // An OLDER signature (drafts written before the agent changed it) is still
  // the signature: the last paragraph, opening with the name on its own line.
  const body = tail.replace(/^<(p|div)\b[^>]*>\s*/i, '');
  const older = !exact && body.indexOf(firstEsc) === 0 && /^<br\s*\/?>/i.test(body.slice(firstEsc.length))
    && !/<\/(p|div)>\s*<(p|div)\b/i.test(tail) && /<\/(p|div)>$/i.test(tail.replace(/\s+$/, ''));
  if (!exact && !older) return h;
  const rich = richHtml(sig, logo, src, opts);
  if (!rich) return h;
  // A <div><br></div> spacer left dangling before the block goes too.
  const head = h.slice(0, open).replace(/(<div>\s*<br\s*\/?>\s*<\/div>\s*)+$/i, '');
  return head + rich;
}

// The send paths call this: the agent's signature and logo, read here.
// opts.sigUser: whose signature the email carries (a teammate sending for the
// agency, services/teamSender); the logo is always the agency's.
async function brandForSend(pool, agentId, html, opts = {}) {
  try {
    if (!agentId || !html) return html;
    const logo = await get(pool, agentId);
    if (!logo) return html;
    const u = (opts && opts.sigUser) || (await pool.query(`SELECT signature_text, scheduling_url FROM users WHERE id = $1`, [String(agentId)])).rows[0];
    if (!u) return html;
    const sig = require('./signature').signatureOf(u);
    return brand(html, sig, logo, logoUrl(agentId, logo));
  } catch (e) {
    console.warn('[signatureLogo] left the plain signature:', e.message);
    return html;
  }
}

module.exports = {
  MAX_BYTES, DEFAULT_ACCENT, ensureTable, parseImage, validAccent,
  get, save, setAccent, remove, image, logoUrl, richHtml, textOfTail, brand, brandForSend,
};
