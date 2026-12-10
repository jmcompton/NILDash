'use strict';
// ── NO ANTHROPIC API (Dec 9 2026) ────────────────────────────────────────────
//
// The founder's rule after four auto-recharge receipts in two hours: NILDash
// does not use the Anthropic API. Every Anthropic client in the app is built
// through ai.guardAnthropic, so this is the one place that enforces it: while
// ANTHROPIC_ON is not "1", a call to messages.create or messages.stream never
// reaches Anthropic. It is answered by DeepSeek instead, in Anthropic's shape,
// so no caller changes:
//
//   plain text calls      one DeepSeek chat completion
//   web_search tool       the DeepSeek search loop over our own search
//                         provider (services/webSearchTool), as the fast tier
//                         already does
//   custom tools          DeepSeek function calling, tool_use blocks mapped
//                         both ways
//   images and PDFs       refused with a plain error: DeepSeek cannot read them
//   streams               a small stand-in with on('text'), on('error') and
//                         finalMessage(), the three things our streams use
//
// ANTHROPIC_ON=1 turns the real Anthropic API back on. Nothing else does.

const EventEmitter = require('events');

function anthropicOn() { return String(process.env.ANTHROPIC_ON || '').trim() === '1'; }

function systemText(sys) {
  if (!sys) return '';
  if (typeof sys === 'string') return sys;
  if (Array.isArray(sys)) return sys.map((b) => (b && b.text) || '').filter(Boolean).join('\n\n');
  return String(sys.text || '');
}

function unsupported(kind) {
  const e = new Error(`This step needs ${kind} reading, which is turned off while NILDash runs without the Anthropic API.`);
  e.status = 400; e.code = 'ANTHROPIC_OFF'; return e;
}

// Anthropic messages -> OpenAI-style messages for DeepSeek.
function toOpenAI(messages) {
  const out = [];
  for (const m of messages || []) {
    if (typeof m.content === 'string') { out.push({ role: m.role, content: m.content }); continue; }
    const blocks = Array.isArray(m.content) ? m.content : [];
    if (m.role === 'assistant') {
      const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      const calls = blocks.filter((b) => b.type === 'tool_use').map((b) => ({
        id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input || {}) } }));
      const msg = { role: 'assistant', content: text || (calls.length ? null : '') };
      if (calls.length) msg.tool_calls = calls;
      out.push(msg);
      continue;
    }
    const texts = [];
    for (const b of blocks) {
      if (b.type === 'text') texts.push(b.text);
      else if (b.type === 'tool_result') {
        const c = typeof b.content === 'string' ? b.content
          : Array.isArray(b.content) ? b.content.map((x) => x.text || '').join('\n') : JSON.stringify(b.content || '');
        out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: c || '' });
      } else if (b.type === 'image') throw unsupported('image');
      else if (b.type === 'document') throw unsupported('document');
    }
    if (texts.length) out.push({ role: 'user', content: texts.join('\n\n') });
  }
  return out;
}

function isWebSearch(t) { return t && typeof t.type === 'string' && /^web_search/.test(t.type); }

function shape(text, usage, extra) {
  return Object.assign({
    id: 'ds_' + Date.now().toString(36), type: 'message', role: 'assistant', model: 'deepseek',
    content: [{ type: 'text', text: String(text || '') }],
    stop_reason: 'end_turn', stop_sequence: null,
    usage: { input_tokens: (usage && usage.inputTokens) || 0, output_tokens: (usage && usage.outputTokens) || 0 },
  }, extra || {});
}

async function create(params, where) {
  const DS = require('./deepseek');
  const p = params || {};
  const system = systemText(p.system);
  const tools = Array.isArray(p.tools) ? p.tools : [];
  const ctx = (() => { try { return require('./scanMeter').ctx(); } catch (_) { return {}; } })();

  // A web-search call: the same search loop the fast tier uses.
  if (tools.some(isWebSearch)) {
    const WST = require('./webSearchTool');
    const prompt = toOpenAI(p.messages).filter((m) => m.role === 'user').map((m) => m.content).join('\n\n');
    const ws = tools.find(isWebSearch) || {};
    const r = await WST.searchLoop({ prompt, system: system || 'You are a precise research assistant.',
      maxSearches: Math.min(Number(ws.max_uses) || 3, 5), maxTokens: p.max_tokens || 2000, ctx });
    return shape(r.text, r.usage);
  }

  const fnTools = tools.filter((t) => t && t.name && t.input_schema).map((t) => ({
    type: 'function', function: { name: t.name, description: t.description || '', parameters: t.input_schema } }));
  let toolChoice;
  if (p.tool_choice && fnTools.length) {
    if (p.tool_choice.type === 'tool') toolChoice = { type: 'function', function: { name: p.tool_choice.name } };
    else if (p.tool_choice.type === 'any') toolChoice = 'required';
  }
  const r = await DS.chat({
    system, messages: toOpenAI(p.messages),
    // DeepSeek V4 Flash thinks before it answers, and the thinking counts
    // against max_tokens. The pitch writer asks for 700: all of it went on
    // thinking and the answer came back empty ("the writer returned nothing
    // usable"). Only tokens used are billed, so a floor costs nothing extra.
    maxTokens: Math.min(Math.max(p.max_tokens || 2000, 4000), 8000),
    temperature: typeof p.temperature === 'number' ? p.temperature : undefined,
    tools: fnTools.length ? fnTools : undefined, toolChoice,
    ledger: { ctx, site: (ctx && ctx.site) || where || 'anthropic-off' },
  });
  const calls = r.toolCalls || [];
  if (calls.length) {
    const content = [];
    if (r.text) content.push({ type: 'text', text: r.text });
    for (const c of calls) {
      let input = {};
      try { input = JSON.parse((c.function && c.function.arguments) || '{}'); } catch (_) {}
      content.push({ type: 'tool_use', id: c.id || ('tu_' + Math.random().toString(36).slice(2)), name: c.function && c.function.name, input });
    }
    return shape('', r.usage, { content, stop_reason: 'tool_use' });
  }
  return shape(r.text, r.usage);
}

// The stand-in stream: emits the whole answer as one 'text' event.
function stream(params, where) {
  const em = new EventEmitter();
  let done;
  const final = new Promise((resolve, reject) => { done = { resolve, reject }; });
  setImmediate(() => {
    create(params, where).then((msg) => {
      const t = (msg.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
      if (t) em.emit('text', t);
      em.emit('end'); done.resolve(msg);
    }, (e) => {
      if (em.listenerCount('error')) em.emit('error', e);
      done.reject(e);
    });
  });
  em.finalMessage = () => final.catch((e) => { if (em.listenerCount('error')) return null; throw e; });
  em.done = em.finalMessage;
  return em;
}

module.exports = { anthropicOn, create, stream, toOpenAI, systemText };
