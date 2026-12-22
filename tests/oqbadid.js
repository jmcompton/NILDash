'use strict';
// ── A CARD ID THAT IS NOT A NUMBER IS "CARD NOT FOUND", NOT A SERVER ERROR ──
// Dec 21 2026: POST /api/agent/outreach-queue/not-a-number/skip threw in
// Postgres and the customer saw "something went wrong". No database needed:
// the guard is checked on its own, on a real express app with the same mount,
// and against server/index.js so every /outreach-queue/<word> route stays
// exempt and the guard sits in front of the :id routes.
//
//   node tests/oqbadid.js
const path = require('path');
const fs = require('fs');
const http = require('http');
const REPO = path.join(__dirname, '..') + path.sep;
const express = require(REPO + 'node_modules/express');
const { numericId } = require(REPO + 'server/middleware/numericId.js');

let OUT = [], F = 0;
const ok = (n, c, g) => { if (c) OUT.push('PASS ' + n); else { F++; OUT.push('FAIL ' + n + (g !== undefined ? '  got=' + JSON.stringify(g).slice(0, 300) : '')); } };
const IDX = fs.readFileSync(REPO + 'server/index.js', 'utf8');

function call(port, method, p) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    r.on('error', reject); r.end();
  });
}

async function main() {
  // 1. The same mount as server/index.js, with handlers that would throw on a bad id.
  const app = express();
  const hits = [];
  app.use('/api/agent/outreach-queue/:id', numericId(['fill']));
  app.post('/api/agent/outreach-queue/fill', (req, res) => { hits.push('fill'); res.json({ ok: 1 }); });
  app.get('/api/agent/outreach-queue/fill/:runId', (req, res) => { hits.push('poll'); res.json({ ok: 1 }); });
  app.get('/api/agent/outreach-queue', (req, res) => { hits.push('list'); res.json({ ok: 1 }); });
  const db = (req, res) => {
    if (!/^\d+$/.test(req.params.id)) return res.status(500).json({ error: 'invalid input syntax for type integer' });
    hits.push('card ' + req.params.id); res.json({ id: Number(req.params.id) });
  };
  app.patch('/api/agent/outreach-queue/:id', db);
  app.post('/api/agent/outreach-queue/:id/sent', db);
  app.post('/api/agent/outreach-queue/:id/skip', db);
  app.post('/api/agent/outreach-queue/:id/outcome', db);
  const srv = app.listen(0);
  const port = srv.address().port;
  try {
    for (const [m, p] of [['POST', '/not-a-number/skip'], ['POST', '/abc/sent'], ['POST', '/12x/outcome'], ['PATCH', '/undefined'],
      ['POST', '/0/skip'], ['POST', '/-4/skip'], ['POST', '/99999999999/skip'], ['POST', '/2147483648/skip'], ['POST', '/1.5/skip']]) {
      const r = await call(port, m, '/api/agent/outreach-queue' + p);
      ok(`${m} ${p} is 404 Card not found`, r.status === 404 && /Card not found/.test(r.body), r);
    }
    for (const [m, p, h] of [['POST', '/42/skip', 'card 42'], ['POST', '/7/sent', 'card 7'], ['PATCH', '/2147483647', 'card 2147483647'], ['POST', '/9/outcome', 'card 9']]) {
      hits.length = 0;
      const r = await call(port, m, '/api/agent/outreach-queue' + p);
      ok(`${m} ${p} reaches its route`, r.status === 200 && hits[0] === h, { r, hits });
    }
    for (const [m, p, h] of [['POST', '/fill', 'fill'], ['GET', '/fill/run-abc', 'poll'], ['GET', '', 'list']]) {
      hits.length = 0;
      const r = await call(port, m, '/api/agent/outreach-queue' + p);
      ok(`${m} ${p || '(list)'} is not blocked`, r.status === 200 && hits[0] === h, { r, hits });
    }
  } finally { srv.close(); }

  // 2. server/index.js: mounted once, before the first :id route.
  const mount = IDX.indexOf("app.use('/api/agent/outreach-queue/:id', require('./middleware/numericId')");
  const firstId = IDX.search(/app\.(get|post|patch|put|delete)\('\/api\/agent\/outreach-queue\/:id/);
  ok('index.js mounts the guard', mount > -1);
  ok('the guard is in front of the first /outreach-queue/:id route', mount > -1 && firstId > mount, { mount, firstId });
  // 3. Every literal word that sits where an id would is exempt, so no route is cut off.
  const exempt = ((IDX.slice(mount).match(/numericId\(\[([^\]]*)\]\)/) || [])[1] || '').match(/'([^']+)'/g) || [];
  const ex = new Set(exempt.map((s) => s.replace(/'/g, '')));
  const words = new Set();
  const re = /app\.(?:get|post|patch|put|delete)\('\/api\/agent\/outreach-queue\/([^/':]+)/g;
  let m; while ((m = re.exec(IDX))) words.add(m[1]);
  for (const w of words) ok(`/outreach-queue/${w} is exempt from the id guard`, ex.has(w), [...ex]);
  ok('found the word routes to check', words.size >= 1, [...words]);
}

main().catch((e) => { F++; OUT.push('FAIL threw: ' + (e && e.stack || e)); }).finally(() => {
  const pass = OUT.filter((l) => l.startsWith('PASS')).length;
  console.log(OUT.join('\n'));
  console.log(`\n${pass} passed\nfailures: ${F}`);
  process.exit(F ? 1 : 0);
});
