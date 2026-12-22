'use strict';
// ── A CARD ID THAT IS NOT A NUMBER IS A CARD THAT DOES NOT EXIST ────────────
// Dec 21 2026: POST /api/agent/outreach-queue/not-a-number/skip reached
// Postgres as WHERE id = 'not-a-number', the integer cast threw, and the
// customer saw "something went wrong" (caught by the watchdog). A bad id is not
// a server fault: it is "Card not found", the same 404 a real id that is not
// theirs gets. Mounted once in front of every /api/agent/outreach-queue/:id
// route, so a route added later is covered the day it is added.
//
// `exempt` names the literal path words that live beside the ids
// (/outreach-queue/fill, /outreach-queue/fill/:runId) and must pass through.
function numericId(exempt = []) {
  const skip = new Set(exempt.map((s) => String(s).toLowerCase()));
  return function numericIdGuard(req, res, next) {
    const id = String((req.params && req.params.id) || '');
    if (skip.has(id.toLowerCase())) return next();
    // outreach_queue.id is SERIAL (a 4-byte integer): past 2147483647 the
    // cast throws just the same.
    if (/^[1-9]\d{0,9}$/.test(id) && Number(id) <= 2147483647) return next();
    return res.status(404).json({ error: 'Card not found' });
  };
}

module.exports = { numericId };
