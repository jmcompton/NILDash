'use strict';
// The logo signature: the swap happens only on an exact signature, whichever
// converter wrote the draft; anything else is sent as written.
const assert = require('assert');
const SL = require('../server/services/signatureLogo');
const SIG = require('../server/services/signature');
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('ok  ', name); } catch (e) { fail++; console.log('FAIL', name, '\n     ', e.message); } };

const sig = SIG.signatureOf({ signature_text: 'Jamond DuBose\nFounder & Chief Executive Officer\nTrue Path Management\nwww.truepathmanagement.com\n(919) 417-7560\nYour Path. Your Purpose. Your Legacy.' });
const logo = { version: 'v1', width: 220, height: 184, accent: '#1F3A93' };
const src = 'https://mynildash.com/sig/u1/v1.png';
const body = 'Hi Greg,\n\nWe think Ja\'Marcus would be a great fit.\n\nDo you have time this week?';
const full = SIG.appendText(body, sig);

const sendPath = (t) => t.split(/\n\s*\n+/).map((p) => p.trim()).filter(Boolean).map((p) => '<p>' + p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\n/g, '<br>') + '</p>').join('');
const prewarm = (t) => t.split(/\n\s*\n/).map((p) => p.trim().replace(/\n/g, ' ')).filter(Boolean).map((p) => '<div>' + p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</div>').join('<div><br></div>');

t('swaps on the send-path converter', () => {
  const out = SL.brand(sendPath(full), sig, logo, src);
  assert.ok(out.includes('<table'), 'no table'); assert.ok(out.includes(src));
  assert.ok(out.startsWith('<p>Hi Greg,</p>'));
  assert.ok(!out.includes('<p>Jamond DuBose<br>'), 'plain sig left behind');
  assert.ok(out.includes('Do you have time this week?</p><table'));
});
t('swaps on the prewarm converter and drops the spacer', () => {
  const out = SL.brand(prewarm(full), sig, logo, src);
  assert.ok(out.includes('<table')); assert.ok(!/<div><br><\/div><table/.test(out));
});
t('links web, phone; tagline italic; & escaped', () => {
  const out = SL.richHtml(sig, logo, src);
  assert.ok(out.includes('href="https://www.truepathmanagement.com"'));
  assert.ok(out.includes('href="tel:+19194177560"'));
  assert.ok(/font-style:italic[^>]*>Your Path\. Your Purpose\. Your Legacy\./.test(out));
  assert.ok(out.includes('Founder &amp; Chief Executive Officer'));
  assert.ok(out.includes('alt="True Path Management"'));
});
t('an edited signature block becomes the saved one', () => {
  const edited = sendPath(full.replace('(919) 417-7560', '(919) 000-0000'));
  const out = SL.brand(edited, sig, logo, src);
  assert.ok(out.includes('tel:+19194177560')); assert.ok(!out.includes('000-0000'));
});
t('no signature at the end, left alone', () => {
  const h = sendPath(body); assert.strictEqual(SL.brand(h, sig, logo, src), h);
});
t('name mentioned earlier does not confuse it', () => {
  const h = sendPath('Hi,\n\nJamond DuBose here.\n\n' + SIG.appendText('Thanks', sig));
  const out = SL.brand(h, sig, logo, src);
  assert.ok(out.includes('<p>Jamond DuBose here.</p>')); assert.ok(out.includes('<table'));
});
t('an older signature (same name first) is replaced by the current one', () => {
  const old = SIG.signatureOf({ signature_text: 'Jamond DuBose\nTrue Path Management\n(919) 417-7560' });
  const h = sendPath(SIG.appendText(body, old));
  const out = SL.brand(h, sig, logo, src);
  assert.ok(out.includes('<table')); assert.ok(out.includes('Founder &amp; Chief'));
  assert.ok(!out.includes('<p>Jamond DuBose<br>'));
});
t('a last paragraph that only mentions the name is not a signature', () => {
  const h = sendPath(body + '\n\nJamond DuBose will follow up.');
  assert.strictEqual(SL.brand(h, sig, logo, src), h);
});
t('no logo, no change', () => { const h = sendPath(full); assert.strictEqual(SL.brand(h, sig, null, src), h); });
t('parseImage reads PNG size and refuses junk', () => {
  const png = Buffer.alloc(24); Buffer.from([0x89, 0x50, 0x4E, 0x47]).copy(png, 0); png.writeUInt32BE(220, 16); png.writeUInt32BE(184, 20);
  const r = SL.parseImage('data:image/png;base64,' + png.toString('base64'));
  assert.ok(r.ok); assert.strictEqual(r.width, 220); assert.strictEqual(r.height, 184);
  assert.ok(!SL.parseImage('data:image/svg+xml;base64,PHN2Zz4=').ok);
  assert.ok(!SL.parseImage('javascript:alert(1)').ok);
});
t('accent must be a hex color', () => { assert.strictEqual(SL.validAccent('#1f3a93'), '#1F3A93'); assert.strictEqual(SL.validAccent('red;x'), ''); });
console.log(`\n${pass} passed, ${fail} failures`);
process.exit(fail ? 1 : 0);
