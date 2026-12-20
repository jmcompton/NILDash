'use strict';
// No Anthropic API: every guarded client call is answered by DeepSeek, in
// Anthropic's shape, and nothing reaches Anthropic unless ANTHROPIC_ON=1.
const assert = require('assert');
const http = require('http');
let anthropicHits = 0, dsBodies = [];
const srv = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => b += c); req.on('end', () => {
    if (req.url.startsWith('/v1/messages')) { anthropicHits++; res.writeHead(500); return res.end('{}'); }
    const body = JSON.parse(b || '{}'); dsBodies.push(body);
    const wantsTool = body.tools && body.tools.length;
    const msg = wantsTool
      ? { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: body.tools[0].function.name, arguments: '{"x":1}' } }] }
      : { role: 'assistant', content: 'hello from deepseek' };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ model: 'deepseek-v4-flash', choices: [{ message: msg, finish_reason: wantsTool ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 3 } }));
  });
});
let pass = 0, fail = 0;
const t = async (n, fn) => { try { await fn(); pass++; console.log('ok  ', n); } catch (e) { fail++; console.log('FAIL', n, '\n     ', e.message); } };
srv.listen(0, async () => {
  const port = srv.address().port;
  process.env.DEEPSEEK_API_KEY = 'test'; process.env.DEEPSEEK_BASE_URL = 'http://127.0.0.1:' + port;
  delete process.env.ANTHROPIC_ON;
  const Anthropic = require('@anthropic-ai/sdk');
  const ai = require('../server/ai');
  const c = ai.guardAnthropic(new Anthropic({ apiKey: 'sk-test', baseURL: 'http://127.0.0.1:' + port, maxRetries: 0 }), 'test');
  await t('a plain call is answered by DeepSeek, in Anthropic shape', async () => {
    const m = await c.messages.create({ model: 'claude-sonnet-4-6', max_tokens: 100, system: [{ type: 'text', text: 'sys' }], messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] });
    assert.strictEqual(m.content[0].text, 'hello from deepseek'); assert.strictEqual(m.usage.output_tokens, 3);
    assert.strictEqual(dsBodies.at(-1).messages[0].role, 'system');
  });
  await t('a custom tool comes back as tool_use', async () => {
    const m = await c.messages.create({ model: 'x', max_tokens: 50, tools: [{ name: 'save', description: 'd', input_schema: { type: 'object' } }], tool_choice: { type: 'tool', name: 'save' }, messages: [{ role: 'user', content: 'go' }] });
    assert.strictEqual(m.stop_reason, 'tool_use'); assert.deepStrictEqual(m.content.find((b) => b.type === 'tool_use').input, { x: 1 });
  });
  await t('a stream emits text and finishes', async () => {
    let got = ''; const st = c.messages.stream({ model: 'x', max_tokens: 50, messages: [{ role: 'user', content: 'hi' }] });
    st.on('text', (x) => got += x); st.on('error', () => {}); await st.finalMessage();
    assert.strictEqual(got, 'hello from deepseek');
  });
  await t('an image is refused plainly, not sent anywhere', async () => {
    await assert.rejects(c.messages.create({ model: 'x', max_tokens: 50, messages: [{ role: 'user', content: [{ type: 'image', source: {} }] }] }), /image reading/);
  });
  await t('nothing reached Anthropic', async () => { assert.strictEqual(anthropicHits, 0); });
  await t('ANTHROPIC_ON=1 puts the real API back', async () => {
    process.env.ANTHROPIC_ON = '1';
    await c.messages.create({ model: 'x', max_tokens: 5, messages: [{ role: 'user', content: 'hi' }] }).catch(() => {});
    assert.strictEqual(anthropicHits, 1); delete process.env.ANTHROPIC_ON;
  });
  // Dec 20 2026: with no Anthropic key the in-app assistant failed at sign-in.
  await t('no Anthropic key is needed while Anthropic is off', async () => {
    const keep = process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_ON;
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'server', 'ai.js'), 'utf8');
    assert.ok(/anthropicOn\(\)\) throw new Error\('ANTHROPIC_API_KEY not set'\);\s*key = 'anthropic-off-no-key';/.test(src));
    if (keep) process.env.ANTHROPIC_API_KEY = keep;
  });
  console.log(`\n${pass} passed, ${fail} failures`); srv.close(); process.exit(fail ? 1 : 0);
});
