'use strict';
// ── THE CLOSER ───────────────────────────────────────────────────────────────
//
// It builds the night's email batch, the agent approves it in ONE decision, and
// it releases each message into the send window on its own. The agent never
// picks a send time and never clicks send on an individual message.
//
// WHY BATCH APPROVAL AND NOT PER MESSAGE. Per-message approval is the feature
// that looks careful and is actually the product failing: forty clicks a night
// is not a review, it is data entry, and by message six nobody is reading. One
// decision the agent actually makes beats forty they rubber-stamp.
//
// So: approve all, or uncheck the few that are wrong and approve the rest.
//
// APPROVE MEANS SEND. There was a Tuesday-to-Thursday, 9:30-to-11:00 send
// window, and a release switch that was never turned on, so 41 approved emails
// sat unsent for days with nothing on screen to say so. Both are gone.
// Approving stamps the email due NOW; jobs/closerRelease drains the queue at
// once, one email per agent at a time with a short gap, so a bulk approve
// spreads out instead of firing from one mailbox in a second.
//
// releaseDue() is still the only thing that calls the provider, and the checks
// that run at send time are unchanged: a reply first, the suppression list, the
// compliance gate, the 4-day rule and the duplicate-subject rule. A held email
// carries its reason (send_hold_reason) so the card can say why it has not
// gone, and a not-before time (scheduled_send_at) so it is not re-examined
// every few seconds.

const sendGuard = require('./sendGuard');
const SG = require('./sendGate');
const PIPE = require('./pipeline');
const suppression = require('./suppression');
const sendRules = require('./sendRules');
// Namespaced card ids, so a call or DM card can never be mistaken for a draft.
const A = require('./actionable');

// ── THE CADENCE ──────────────────────────────────────────────────────────────
// One message rarely gets it done, and five is harassment. Three touches over a
// fortnight, each landing in the same window, stopping the moment they answer.
// The gaps widen: someone who ignored two is not going to be won by a third
// arriving the next morning.
// Each gap is from the touch before it (services/followUps.GAP_DAYS): touch 2
// four days after the first, touch 3 seven days after touch 2.
const CADENCE = [
  { touch: 1, afterDays: 0 },
  { touch: 2, afterDays: 4 },
  { touch: 3, afterDays: 7 },
];
const MAX_TOUCHES = CADENCE.length;

// Auto mode is not offered until the agent has approved this many pitches
// without editing any of them. Editing is the signal that the writing is not
// yet trusted, and offering autonomy before then is asking for permission we
// have not earned.
const AUTO_MODE_THRESHOLD = 30;

function laneOf(row) { return row && row.lane ? row.lane : 'local'; }

// ── Building tonight's batch ─────────────────────────────────────────────────
// Drafts that are ready to go out: written, addressed, not yet approved, not to
// a suppressed address, and inside the athlete's allocation.
// Every answer carries `from`: the mailbox the drafts send from, or that there
// is none (emailStore.sendingMailbox). Wrapped so no early return can drop it.
async function buildBatch(pool, agentId, opts = {}) {
  const out = await _buildBatch(pool, agentId, opts);
  let from = null;
  try { from = await require('./emailStore').sendingMailbox(agentId); }
  catch (e) { from = { address: null, connected: false, why: 'the mailbox could not be read: ' + e.message }; }
  return { ...out, from };
}
async function _buildBatch(pool, agentId, opts = {}) {
  const guard = await sendGuard.status(pool, agentId, opts);
  // THE ACCOUNT'S ROOM IS EVERY MAILBOX'S (services/teamRoom, Dec 16 2026):
  // with teammates sending from their own email, the owner's limit is one of
  // several. With no teammate mailbox this is the owner's remaining, as before.
  const R = await require('./teamRoom').room(pool, agentId, opts);
  const teamTotal = await R.total();
  if (guard.blocked && teamTotal < 1) {
    return { batch: [], budget: guard, blocked: true,
      note: `sending is stopped for today: ${guard.blockedReason}` };
  }
  if (teamTotal < 1) {
    return { batch: [], budget: guard, blocked: false,
      note: `tonight's ${guard.cap}-email ceiling is already used up` };
  }

  // THE 120 DRAFTS THAT ALREADY EXIST have no address, because the column was
  // never in the INSERT. New drafts are born with one now; this catches the
  // backlog, at batch time, so the pile drains instead of being rewritten.
  // Cheap: it only touches rows where the address is still NULL.
  try {
    const attached = await require('./draftAddress').attach(pool, { agentId, limit: 300 });
    if (attached.attached) {
      console.log(`[closer] attached ${attached.attached} address(es) to drafts that had none`
        + ` (${attached.missing} still have no cached address)`);
    }
  } catch (e) { console.error('[closer] address backfill:', e.message); }

  const alloc = require('./closerAllocator');
  const signals = await alloc.gatherSignals(pool, agentId, opts);
  const plan = alloc.allocate(signals, teamTotal, opts);
  if (!plan.picks.length) {
    return { batch: [], budget: guard, blocked: false, plan,
      note: plan.note || 'nothing to allocate tonight' };
  }

  const wanted = new Map(plan.picks.map((p) => [p.athleteId, p]));
  // WHAT THE AGENT HAS TO BE ABLE TO READ. The old batch carried a subject and a
  // brand name; an agent approved nineteen messages that went out under their own
  // name having read none of them. The row now carries who it is going to, where
  // they are, and the full body, so the page can show the message itself.
  //
  // lane and the contact name live on outreach_queue (the card the Scout built),
  // the street address on company_enrichment. Both are LEFT JOINs on the brand
  // name: a draft with no matching card still appears, just with less on it.
  const drafts = (await pool.query(
    `SELECT l.id, l.athlete_id, l.brand_name, l.brand_key, l.subject, l.body_html,
            l.sent_to_email, l.email_kind, l.angle, l.angle_key, l.category_key,
            l.touch_no, l.created_at, l.edited_before_approval,
            a.data->>'name' AS athlete_name,
            a.data->>'school' AS school, a.data->>'hometown' AS hometown, a.data->>'transferReason' AS "transferReason",
            COALESCE(c.email, l.sent_to_email) AS to_email,
            q.lane, q.contact_name, q.contact_title,
            a.data AS athlete_data,
            e.location AS biz_address
       FROM outreach_logs l
       JOIN athletes a ON a.id = l.athlete_id
       LEFT JOIN brand_contacts c ON c.id = l.contact_id
       LEFT JOIN company_enrichment e ON e.id = l.enrichment_id
       LEFT JOIN LATERAL (
         SELECT lane, contact_name, contact_title FROM outreach_queue q2
          WHERE q2.athlete_id = l.athlete_id AND LOWER(q2.brand_name) = LOWER(l.brand_name)
          ORDER BY q2.created_at DESC LIMIT 1
       ) q ON TRUE
       -- THE ADDRESS MUST BE FROM THIS ATHLETE'S MARKET, OR THERE IS NO ADDRESS.
       -- This matched on brand name alone and took the most recently refreshed
       -- row, ignoring the region that is part of every places cache key
       -- (placesLookup._key builds "<brand> | <canonicalRegion> | <v>"). The
       -- cache is global, so the row it found could have been written for a
       -- different athlete in a different state -- which is how one shared
       -- Liquid I.V. row printed "Sunnyvale" on cards for Maryland, Connecticut
       -- and Alabama at the same time.
       --
       -- The places fallback is resolved in a SECOND PASS below, not here. It
       -- has to be scoped to the ATHLETE'S OWN market key, and this query spans
       -- many athletes with different markets, so one bound parameter cannot do
       -- it -- and canonicalRegion, which builds the key, is JS. Enrichment
       -- (e.location) is per-draft and stays.
      WHERE l.agent_id = $1
        AND l.status = 'draft'
        AND l.approved_at IS NULL
        AND l.cadence_stopped_at IS NULL
        -- A FOLLOW-UP IS NOT READY UNTIL IT IS DUE. scheduleNextTouch writes
        -- touch 2 the moment touch 1 sends, stamped next_follow_up_at four
        -- days out -- and nothing read that stamp. The draft was in the next
        -- morning's batch, approved with everything else, and out the door in
        -- the next window: three "Re:" emails inside a week to a business
        -- that had not answered the first. The cadence is 4 and 9 days; this
        -- is where it is held to.
        AND (l.next_follow_up_at IS NULL OR l.next_follow_up_at <= $3)
        AND l.athlete_id = ANY($2::text[])
        -- Automatic sending asks for pitches only: its follow-ups go in their
        -- own pass (services/autoSend), so none takes an athlete's pitch slot.
        AND ($4::boolean IS NOT TRUE OR COALESCE(l.touch_no, 1) = 1)
      ORDER BY l.created_at ASC`,
    [agentId, [...wanted.keys()], opts.now ? new Date(opts.now) : new Date(), !!opts.pitchesOnly])).rows;

  // ── THE ADDRESS, FROM THIS ATHLETE'S MARKET ONLY ──────────────────────────
  // The places lane is a GLOBAL cache keyed "<brand> | <canonicalRegion> | <v>".
  // The old join matched on brand name alone and took the most recently
  // refreshed row, so one shared Liquid I.V. row printed "Sunnyvale" on cards
  // for Maryland, Connecticut and Alabama at the same time -- an address from
  // another athlete's market, presented as this business's location.
  //
  // Matched on the brand AND the athlete's own market key now. No row for this
  // brand in this market means no address and no city on the card, which is the
  // honest answer: we have not looked this business up here.
  await attachRegionalAddresses(pool, drafts);

  // ONE QUERY FOR THE BOUNCE LIST, not one per draft.
  const suppressed = await suppression.suppressedSet(pool, drafts.map((d) => d.to_email));

  const batch = [];
  const perAthlete = new Map();
  const dropped = [];
  for (const d of drafts) {
    const cap = wanted.get(d.athlete_id);
    if (!cap) continue;
    const used = perAthlete.get(d.athlete_id) || 0;
    if (used >= cap.count) continue;                       // athlete's allocation is full
    if (batch.length >= teamTotal) break;                  // the account's ceiling
    const addr = suppression.normalize(d.to_email);
    if (!addr) {
      // Says WHICH kind of nothing this is. "No email address on file" read as a
      // storage bug for weeks when it was in fact two different situations: a
      // business we have never checked, and one we checked and found nothing on.
      dropped.push({ id: d.id, brand: d.brand_name,
        why: 'no email found for this business yet — it stays a DM or call card' });
      continue;
    }
    if (suppressed.has(addr)) {
      dropped.push({ id: d.id, brand: d.brand_name, why: 'that address bounced before' });
      continue;
    }
    // The mailbox this athlete sends from has room left today, or it waits.
    if (!(await R.take(d.athlete_id))) continue;
    perAthlete.set(d.athlete_id, used + 1);
    batch.push({
      id: d.id, athleteId: d.athlete_id, athleteName: d.athlete_name,
      brand: d.brand_name, toEmail: addr, subject: d.subject,
      body: d.body_html, angle: d.angle, touch: d.touch_no || 1,
      why: cap.reason, floor: !!cap.floor,
      lane: laneLabel(d),
      // WHO IT IS ACTUALLY GOING TO. A named contact when we have one, and the
      // honest alternative when we do not -- "the general inbox" is a fact the
      // agent should see before it goes out under their name, not after.
      to: recipientOf(d),
      address: d.biz_address || null,
    });
  }

  // ── GROUPED BY ATHLETE, ORDERED BY URGENCY ───────────────────────────────
  // Nineteen flat rows with the athlete name repeated on every one is a list,
  // not a decision. The name belongs once, at the top of their businesses, with
  // the status line that explains why they are near the top at all.
  //
  // The order is the allocator's, not a second opinion: plan.picks is already
  // sorted by the same score the Closer allocates on, so a reply pending
  // outranks quiet, which outranks the weekly floor.
  const order = plan.picks.map((p) => p.athleteId);
  const groups = [];
  const byAthlete = new Map();
  for (const item of batch) {
    if (!byAthlete.has(item.athleteId)) {
      const pick = wanted.get(item.athleteId) || {};
      const g = {
        athleteId: item.athleteId, name: item.athleteName,
        // The status line is the allocator's own words for why this athlete
        // scored where they did.
        status: pick.reason || null,
        floor: !!pick.floor, score: pick.score || 0,
        items: [],
      };
      byAthlete.set(item.athleteId, g);
      groups.push(g);
    }
    byAthlete.get(item.athleteId).items.push(item);
  }
  groups.sort((a, b) => order.indexOf(a.athleteId) - order.indexOf(b.athleteId));
  for (const g of groups) g.count = g.items.length;

  return {
    batch, groups, dropped, plan, budget: guard, blocked: false,
    // ONE LINE, NOT A PARAGRAPH. The page said "Old Mill Co, Kessler Auto and
    // Hound & Co (that address bounced before)" and trailed off, which named
    // three of forty-five and explained none of them.
    heldBack: summariseDropped(dropped),
    note: batch.length ? null : 'no drafts are ready for the athletes allocated tonight',
  };
}

// local + the town, so "local" is never just a category. DTC and national have
// no city by definition and must not be given one.
// The badge on a card. The lane is READ, never assumed: this used to be
// `(d.lane || 'local')`, which printed "Local" over a national brand whose lane
// was never recorded -- the last of four places that turned an unknown into a
// fact, and the one the agent actually reads.
//
// Legacy rows written before the lane fix still carry NULL, so this has to say
// something. It says it does not know, which is checkable, rather than "Local",
// which is a claim about the world that may be false.
function laneLabel(d) {
  const raw = d && d.lane ? String(d.lane).toLowerCase() : null;
  if (!raw) return 'Lane not recorded';
  if (raw === 'social') return 'DTC';
  if (raw === 'national') return 'National';
  if (raw !== 'local') return raw.charAt(0).toUpperCase() + raw.slice(1);
  // Only a LOCAL card gets a city, and only its own -- see the region-scoped
  // join that produces biz_address. No address means no city, not a borrowed one.
  const city = cityOf(d.biz_address);
  return city ? 'Local · ' + city : 'Local';
}

// Fill d.biz_address from the places cache, matched on brand AND the athlete's
// own market key. Mutates the rows. Enrichment-supplied addresses are left
// alone: those are per-draft and already belong to this business.
//
// One query for the whole batch rather than one per draft, and it asks for the
// exact keys it wants rather than scanning by brand name -- the key IS the
// scope, so an exact-key lookup cannot borrow from another market by accident.
async function attachRegionalAddresses(pool, drafts) {
  const need = drafts.filter((d) => d && !d.biz_address && d.brand_name);
  if (!need.length) return;
  const AR = require('./athleteRecord');
  const { canonicalRegion } = require('./regionKey');
  const marketOf = new Map();                 // athlete_id -> canonical market key
  for (const d of need) {
    if (marketOf.has(d.athlete_id)) continue;
    let key = null;
    try {
      const rec = AR.resolveAthlete(d.athlete_data || { school: d.school });
      key = rec && rec.market ? canonicalRegion(rec.market) : null;
    } catch (_) { key = null; }
    marketOf.set(d.athlete_id, key);
  }
  // "<brand> | <region> | " is the prefix placesLookup._key builds; the version
  // suffix varies, so this matches the prefix and takes the freshest.
  const prefixes = [];
  for (const d of need) {
    const mk = marketOf.get(d.athlete_id);
    if (!mk) continue;
    d._placesPrefix = `${String(d.brand_name).trim().toLowerCase()} | ${String(mk).toLowerCase()} | `;
    prefixes.push(d._placesPrefix);
  }
  if (!prefixes.length) return;
  const rows = (await pool.query(
    `SELECT brand_key, evidence->>'address' AS address
       FROM brand_evidence_cache
      WHERE lane = 'places'
        AND evidence->>'address' IS NOT NULL
        AND LOWER(brand_key) LIKE ANY($1::text[])
      ORDER BY refreshed_at DESC`,
    [prefixes.map((p) => p + '%')])).rows;
  for (const d of need) {
    if (!d._placesPrefix) continue;
    const hit = rows.find((r) => String(r.brand_key).toLowerCase().startsWith(d._placesPrefix));
    if (hit) d.biz_address = hit.address;
    delete d._placesPrefix;
  }
}

function cityOf(address) {
  const s = String(address || '').trim();
  if (!s) return null;
  // "123 Main St, Auburn, AL 36830" -> "Auburn". Returns null rather than a
  // guess when the shape is not one we recognise.
  const m = s.match(/,\s*([^,]+?),\s*[A-Z]{2}\b/);
  return m ? m[1].trim() : null;
}

function recipientOf(d) {
  if (d.contact_name) {
    return { name: d.contact_name, title: d.contact_title || null, kind: 'person' };
  }
  if (d.email_kind === 'corporate') {
    return { name: 'the corporate inbox', title: null, kind: 'corporate' };
  }
  return { name: 'the general inbox', title: null, kind: 'inbox' };
}

// The held-back line. Counts by reason, leads with the biggest, and never names
// individual businesses -- that is what the link is for.
function summariseDropped(dropped) {
  const list = dropped || [];
  if (!list.length) return null;
  const byWhy = {};
  for (const d of list) byWhy[d.why] = (byWhy[d.why] || 0) + 1;
  const top = Object.keys(byWhy).sort((a, b) => byWhy[b] - byWhy[a])[0];
  const noAddress = list.filter((d) => /no email found/.test(d.why)).length;
  if (noAddress) {
    return {
      count: noAddress, total: list.length,
      line: `${noAddress} held back with no email address yet. They stay as DM or call cards.`,
    };
  }
  return { count: byWhy[top], total: list.length,
    line: `${byWhy[top]} held back: ${top}.` };
}

// ── The one decision ─────────────────────────────────────────────────────────
// approve everything in the batch except `skip`. The agent unchecks a few and
// approves the rest; that is the whole interaction.
// ── ONLY EMAIL DRAFTS COME THROUGH HERE ─────────────────────────────────────
//
// Home is a MIXED queue now: five cards an athlete drawn from outreach_logs
// (email drafts) and outreach_queue (call and DM cards). This function approves
// outreach_logs rows and nothing else, and the danger is that it cannot tell.
//
// outreach_logs.id is TEXT; outreach_queue.id is a SERIAL integer; the SELECT
// below matches `l.id = ANY($2::text[])`. Hand it a queue id and one of two
// things happens, both silent: it matches nothing and the card fails to approve
// with no error anywhere, or -- if a draft id ever collides with an integer --
// it approves an UNRELATED draft and a real email goes to a real business.
//
// So ids arrive namespaced (actionable.tagId) and anything not an email draft is
// REJECTED, not filtered. A filtered id is a no-op the caller reads as success;
// a thrown one reaches the agent as a sentence. The only tolerance is for a bare,
// unprefixed id: a page cached before this shipped posts those, and Home has only
// ever shown email drafts to such a page, so a bare id is read as an email draft.
function unwrapEmailIds(ids) {
  return (ids || []).map((raw) => {
    const { ns, rawId } = A.parseId(raw, A.NS.EMAIL);
    if (ns !== A.NS.EMAIL) {
      throw new A.BadId(
        `${raw} is a ${ns} card, not an email draft — it cannot be approved and sent. `
        + 'Call and DM cards are marked done on the card itself.');
    }
    return rawId;
  });
}

async function approveBatch(pool, agentId, opts = {}) {
  // THROWS BEFORE ANY WRITE. Both lists are unwrapped up front so a bad id in
  // the skip list cannot quietly widen what gets approved.
  const skip = new Set(unwrapEmailIds(opts.skip || []).map(String));
  const ids = unwrapEmailIds(opts.ids || []).map(String).filter((id) => !skip.has(id));
  if (!ids.length) return { approved: 0, scheduled: 0, skipped: skip.size, note: 'nothing approved' };
  // Home approves ONE athlete at a time, and the scoping is enforced here rather
  // than trusted from the id list the browser posted. A client that sends
  // somebody else's draft ids gets them filtered out, not approved.
  const athleteId = opts.athleteId ? String(opts.athleteId) : null;

  const guard = await sendGuard.status(pool, agentId, opts);
  const R = await require('./teamRoom').room(pool, agentId, opts);
  const teamTotal = await R.total();
  if (guard.blocked && teamTotal < 1) return { approved: 0, scheduled: 0, blocked: true, note: guard.blockedReason };
  // REQUIRED BEFORE THE FIRST SEND: the agent's own business address
  // (services/canSpam.senderAddress). Refused up front, with the reason.
  const sa = await require('./canSpam').senderAddress(pool, agentId);
  if (!sa.ok) return { approved: 0, scheduled: 0, blocked: true, needsBusinessAddress: sa.code === 'NEEDS_BUSINESS_ADDRESS', note: sa.why };

  // Never approve more than the ceiling allows, even if the client posts more.
  // Each email is counted against the mailbox it will leave from
  // (services/teamRoom): a teammate's athletes use the teammate's limit.
  let allowed = ids.slice(0, teamTotal);
  if (opts.perMailbox !== false && allowed.length) {
    const who = new Map((await pool.query(`SELECT id, athlete_id FROM outreach_logs WHERE id = ANY($1::text[])`, [allowed])
      .catch(() => ({ rows: [] }))).rows.map((r) => [String(r.id), r.athlete_id]));
    const kept = [];
    for (const id of allowed) if (!who.has(id) || await R.take(who.get(id))) kept.push(id);
    allowed = kept;
  }
  const overflow = ids.length - allowed.length;

  const rows = (await pool.query(
    `SELECT l.id, l.body_html, l.subject, l.athlete_id, l.brand_name,
            -- Carried so the pipeline row records who the email actually went
            -- to, rather than creating a board entry with no contact on it.
            -- sent_to_email is the only recipient column outreach_logs has;
            -- there is no to_email, and selecting one would throw here and take
            -- every approve down with it.
            l.sent_to_email, l.touch_no, l.parent_id, l.agent_id,
            e.location AS biz_address, a.data->>'school' AS school, a.data->>'hometown' AS hometown, a.data->>'transferReason' AS "transferReason"
       FROM outreach_logs l
       JOIN athletes a ON a.id = l.athlete_id
       LEFT JOIN company_enrichment e ON e.id = l.enrichment_id
      WHERE l.agent_id = $1 AND l.id = ANY($2::text[])
        AND ($3::text IS NULL OR l.athlete_id = $3)
        AND l.status = 'draft' AND l.approved_at IS NULL
        AND l.cadence_stopped_at IS NULL
        -- Not while the editor's Send is sending it (routes/outreach claims
        -- the row first); a claim older than 15 minutes was a crash.
        AND (l.send_claimed_at IS NULL OR l.send_claimed_at < NOW() - INTERVAL '15 minutes')
        -- Same due-date rule as buildBatch: a follow-up posted early is not
        -- approvable yet, and is reported below as "not due yet".
        AND (l.next_follow_up_at IS NULL OR l.next_follow_up_at <= $4)`,
    [agentId, allowed, athleteId, opts.now ? new Date(opts.now) : new Date()])).rows;

  // ── THE MEDIA KIT IS A SETTING, NOT A DECISION MADE 45 TIMES A MORNING ────
  // It used to be a per-send toggle in the outreach modal that appended a line
  // to the body by hand. Home has no per-card actions, so the choice moved to
  // where a choice like this belongs: once, on the account. Off by default.
  //
  // Appended at APPROVAL, not at draft time, so flipping the setting changes
  // what goes out tonight rather than only what is written from tomorrow.
  let kitByAthlete = null;
  if (rows.length) {
    const on = (await pool.query(
      `SELECT COALESCE(attach_media_kit, false) AS on FROM users WHERE id = $1`, [agentId])
      .catch(() => ({ rows: [] }))).rows[0];
    if (on && on.on) {
      kitByAthlete = new Map();
      const kits = (await pool.query(
        `SELECT athlete_id, slug FROM media_kits
          WHERE athlete_id = ANY($1::text[]) AND slug IS NOT NULL`,
        [Array.from(new Set(rows.map((r) => r.athlete_id)))]).catch(() => ({ rows: [] }))).rows;
      for (const k of kits) kitByAthlete.set(k.athlete_id, k.slug);
    }
  }
  const KIT_BASE = process.env.APP_URL || 'https://mynildash.com';
  const kitLineFor = (r) => {
    if (!kitByAthlete) return null;
    const slug = kitByAthlete.get(r.athlete_id);
    if (!slug) return null;                       // no kit built yet: nothing to attach
    const url = `${KIT_BASE}/kit/${slug}`;
    // Never twice. A draft that already carries the link keeps the one it has.
    if (r.body_html && r.body_html.indexOf(url) !== -1) return null;
    return `<p>Media kit: <a href="${url}">${url}</a></p>`;
  };

  let scheduled = 0;
  const when = [];
  // THE ARITHMETIC HAS TO CLOSE. This reported `approved` and `scheduled` and
  // nothing else, so three populations vanished between what the agent clicked
  // and what went out: ids over the cap (explained by `note`), ids the SELECT
  // filtered away (already approved, cadence-stopped, another athlete's), and
  // rows that got no send slot. An agent approving 64 must never be shown a
  // number that silently accounts for 36 of them.
  const dropped = [];
  const foundIds = new Set(rows.map((r) => String(r.id)));
  const missing = allowed.filter((id) => !foundIds.has(String(id)));
  // Say WHICH kind of missing: a follow-up that is not due yet is a different
  // answer from a draft that was already approved or stopped.
  const notDue = new Set();
  if (missing.length) {
    const early = await pool.query(
      `SELECT id, next_follow_up_at FROM outreach_logs
        WHERE agent_id = $1 AND id = ANY($2::text[]) AND status = 'draft'
          AND next_follow_up_at IS NOT NULL AND next_follow_up_at > $3`,
      [agentId, missing, opts.now ? new Date(opts.now) : new Date()]).catch(() => ({ rows: [] }));
    for (const r of early.rows) notDue.add(String(r.id));
    for (const r of early.rows) {
      dropped.push({ id: r.id, why: `not due until ${new Date(r.next_follow_up_at).toISOString().slice(0, 10)} (the follow-up cadence is 4 and 9 days)` });
    }
  }
  for (const id of missing) {
    if (!notDue.has(String(id))) dropped.push({ id, why: 'not an approvable draft any more' });
  }
  const dueNow = opts.now ? new Date(opts.now) : new Date();
  // IN THE ORDER THE AGENT SAW THEM. Each gets its own approved_at in this
  // order, and the queue sends oldest approval first, so a bulk approve goes
  // out top to bottom rather than in whatever order the table returned.
  const pos = new Map(allowed.map((id, i) => [String(id), i]));
  rows.sort((x, y) => (pos.get(String(x.id)) ?? 1e9) - (pos.get(String(y.id)) ?? 1e9));
  // ── NO ADDRESS, NO APPROVAL (services/draftChannel, cardChannel) ─────────
  // Approve means send. A draft first takes the address already on file for
  // it; one that still has none is NOT approved -- it used to be, and died in
  // the release queue as "no address to send to" with nobody told. It is
  // refused here with the reason, and becomes the call or DM card behind it.
  const DC = require('./draftChannel');
  const addr = await DC.fillAddress(pool, rows.map((r) => String(r.id)));
  const refused = [];
  for (const r of rows.filter((x) => !addr.has(String(x.id)))) refused.push({ id: r.id, brand: r.brand_name, why: await DC.refusalFor(pool, r.id) });
  if (refused.length) {
    await DC.convert(pool, { agentId, ids: refused.map((x) => String(x.id)) }).catch((e) => console.error('[closer] convert address-less drafts:', e.message));
    const out = new Set(refused.map((x) => String(x.id)));
    for (let i = rows.length - 1; i >= 0; i--) if (out.has(String(rows[i].id))) rows.splice(i, 1);
  }
  // ── A HARD RULE, NO APPROVAL (compliance: HARD AND SOFT) ─────────────────
  // Approve means send, and at send only a hard rule can stop an approved
  // email (state law, a school rule, an athlete the law cannot be checked
  // for, a trade the law blocks for a minor). So a draft one of those would
  // stop is refused HERE with the reason, and stays a draft: an agent never
  // approves what cannot send. A check that cannot run does not refuse; the
  // send gate still runs, fail closed.
  const hardRefused = [];
  for (const r of rows) {
    try {
      const ax = (await pool.query(
        `SELECT a.data->>'name' AS athlete_name, a.data->>'school' AS school, a.data->>'hometown' AS hometown, a.data->>'transferReason' AS "transferReason", a.data->>'dob' AS dob,
                a.data->>'over18' AS over18, a.data->'schoolRestrictions' AS school_restrictions,
                a.athlete_type, a.data->>'athleteType' AS athlete_type_data, a.data->>'city' AS city,
                (a.id IS NULL) AS athlete_missing,
                (SELECT b.evidence FROM brand_evidence_cache b
                  WHERE b.lane = 'places' AND LOWER(b.brand) = LOWER(l.brand_name)
                  ORDER BY b.refreshed_at DESC LIMIT 1) AS places_evidence
           FROM outreach_logs l LEFT JOIN athletes a ON a.id = l.athlete_id WHERE l.id = $1`, [r.id])).rows[0] || {};
      const hard = await require('./compliance').hardFindingsFor(pool, { ...r, ...ax }, { now: opts.now });
      if (hard.length) hardRefused.push({ id: r.id, brand: r.brand_name, why: `${hard[0].ruleLabel}: ${hard[0].reason}` });
    } catch (e) { console.error(`[closer] approve: hard-rule check failed for ${r.id}, the send gate decides:`, e.message); }
  }
  if (hardRefused.length) {
    const out = new Set(hardRefused.map((x) => String(x.id)));
    for (let i = rows.length - 1; i >= 0; i--) if (out.has(String(rows[i].id))) rows.splice(i, 1);
    for (const x of hardRefused) dropped.push({ id: x.id, why: 'cannot be sent: ' + x.why, hard: true });
  }
  // ── THE SEND GATE, AT APPROVAL (services/sendGate) ────────────────────
  // APPROVE MEANS SEND. The release queue runs the send gate and the shared
  // send rules on every email, and until now it ran them only there: an agent
  // approved info@, an address with no person's name, or a subject already
  // sent to that address, and hours later the queue stopped it with nobody
  // watching. 31 of them sat in the morning alert on Nov 13. The same checks
  // run here, before anything is approved. A refusal is final: the draft
  // stops, says why, and its card becomes the call or DM behind it, now, on
  // the page the agent is looking at. A check that could not run does not
  // refuse (the queue verifies again before it sends and holds, never drops).
  const gateRefused = [];
  for (const r of rows) {
    const email = addr.get(String(r.id)) || r.sent_to_email || null;
    let who = null, verdict = null;
    try {
      if (SG.ON()) {
        who = await SG.contactNameFor(pool, r).catch(() => null);
        verdict = await SG.check(pool, { email, contactName: who, agentId, athleteId: r.athlete_id, business: r.brand_name,
          now: opts.now, deadlineMs: 8000 }, opts.gateDeps || {});
      } else {
        verdict = SG.platformCheck(email);
      }
    } catch (e) { verdict = { ok: false, retry: true, why: 'the address check failed on our side: ' + e.message }; }
    if (verdict && !verdict.ok && !verdict.retry) { gateRefused.push({ r, email, who, verdict }); continue; }
    const rule = await sendRules.check(pool, { email, subject: r.subject, agentId: r.agent_id,
      system: Number(r.touch_no || 1) > 1 ? 'follow-up' : 'closer', now: opts.now ? new Date(opts.now) : new Date(), refId: r.id })
      .catch(() => ({ ok: true }));
    if (!rule.ok && rule.kind !== 'window') gateRefused.push({ r, email, who, rule: true, verdict: { ok: false, code: rule.kind, why: rule.reason } });
  }
  if (gateRefused.length) {
    const out = new Set(gateRefused.map((x) => String(x.r.id)));
    for (let i = rows.length - 1; i >= 0; i--) if (out.has(String(rows[i].id))) rows.splice(i, 1);
    for (const x of gateRefused) {
      // A repeated subject is a stop, as in the release queue (the business
      // already has this email); an address that cannot take it is a call or DM.
      const b = x.rule ? (await stop(pool, x.r, x.verdict.why), null)
        : await SG.blockAndOffer(pool, { ...x.r, sent_to_email: x.email, agent_id: agentId }, x.verdict, { contactName: x.who })
          .catch((e) => { console.error('[closer] approve: block ' + x.r.id + ':', e.message); return null; });
      dropped.push({ id: x.r.id, brand: x.r.brand_name, why: 'cannot be sent: ' + x.verdict.why, gate: true,
        offer: b ? b.offer : null, converted: !!(b && b.converted) });
    }
  }
  for (const r of rows) {
    // DUE NOW. No slot, no window: the release queue picks it up at once and
    // spaces it behind whatever this agent already has going out.
    const kit = kitLineFor(r);
    // ── STILL A DRAFT, OR NOTHING ────────────────────────────────────────
    // The SELECT above and this write are two statements, and a second click
    // (or a second tab) runs the same pair. This matched on id alone, so the
    // later request re-approved a row the first had already approved -- and
    // cleared send_claimed_at, the release queue's claim, on an email it might
    // be sending at that moment, letting the queue claim and send it again.
    // Now the write itself requires the draft, so exactly one request wins and
    // the other counts it as no longer waiting on approval.
    const upd = await pool.query(
      `UPDATE outreach_logs
          SET status = 'approved', approved_at = NOW(), approved_by = $2,
              scheduled_send_at = $3, send_timezone = NULL,
              send_hold_reason = NULL, send_hold_at = NULL, send_claimed_at = NULL, send_failures = 0,
              body_html = COALESCE($4, body_html), updated_at = NOW()
        WHERE id = $1 AND status = 'draft' AND approved_at IS NULL AND sent_at IS NULL
          AND (send_claimed_at IS NULL OR send_claimed_at < NOW() - INTERVAL '15 minutes')
        RETURNING id`,
      [r.id, agentId, dueNow,
        kit ? String(r.body_html || '') + kit : null]);
    if (!upd.rowCount) { dropped.push({ id: r.id, why: 'not an approvable draft any more' }); continue; }
    scheduled++;
    when.push({ id: r.id, brand: r.brand_name, at: dueNow });

    // ── THE QUEUE SLOT THIS DRAFT CAME FROM IS NOW WORKED ────────────────────
    // A nightly email card writes an outreach_logs draft and holds its id
    // (jobs/outreachQueue.insertCard). Approving the draft is the agent acting on
    // that card, so the slot frees the same way marking a DM sent frees one --
    // otherwise an email card would hold its slot forever and the athlete would
    // lose one of five for good.
    //
    // 'SENDING', NOT 'SENT'. The card said Sent the moment it was approved,
    // while the email itself could sit unsent for days. It says Sending until
    // releaseDue gives the email a sent_at, and marks the card sent then.
    //
    // Best-effort: a failure here must not unschedule an email that is already
    // approved. It costs a slot until the next run, and it says so.
    await pool.query(
      `UPDATE outreach_queue
          SET state = 'sending', sent_via = 'email', updated_at = NOW()
        WHERE outreach_log_id = $1 AND state = 'queued'`, [r.id])
      .catch((e) => console.error('[closer] could not free the queue slot for ' + r.id + ':', e.message));

    // THE PIPELINE BOARD MOVES WHEN THE EMAIL LEAVES, not at approval: it
    // says "Outreach Sent", and until the email has a sent_at that is not
    // true. releaseDue writes it on the successful send.
  }
  // Every id posted lands in exactly one bucket: scheduled, unchecked, over the
  // cap, or dropped with a reason. scheduled + skipped + overflow + dropped
  // equals what came in, and the note says so in words.
  const bits = [];
  if (refused.length) {
    bits.push(`${refused.length} ${refused.length === 1 ? 'has' : 'have'} no email address and ${refused.length === 1 ? 'was' : 'were'} not approved: there is nothing to send ${refused.length === 1 ? 'it' : 'them'} to`
      + ` (${refused.map((x) => x.brand).slice(0, 5).join(', ')}${refused.length > 5 ? ', ...' : ''})`);
  }
  if (overflow > 0) {
    bits.push(`${overflow} left for tomorrow: approving them would have gone past tonight's ${guard.cap}-email ceiling`);
  }
  if (dropped.length) {
    const noSlot = dropped.filter((d) => /send slot/.test(d.why)).length;
    if (noSlot) bits.push(`${noSlot} had no send time in the next window and stay as drafts`);
    const early = dropped.filter((d) => /not due until/.test(d.why)).length;
    if (early) bits.push(`${early} ${early === 1 ? 'is a follow-up that is' : 'are follow-ups that are'} not due yet (4 and 9 days after the last touch) and stay as drafts`);
    const hardN = dropped.filter((d) => d.hard);
    if (hardN.length) bits.push(`${hardN.length} cannot be sent and ${hardN.length === 1 ? 'was' : 'were'} not approved: ${hardN.slice(0, 3).map((d) => d.why.replace(/^cannot be sent: /, '')).join('; ')}`);
    const gateN = dropped.filter((d) => d.gate);
    if (gateN.length) {
      const conv = gateN.filter((d) => d.converted && d.offer);
      bits.push(`${gateN.length} could not be emailed and ${gateN.length === 1 ? 'was' : 'were'} not approved (${gateN.slice(0, 3).map((d) => `${d.brand}: ${d.why.replace(/^cannot be sent: /, '')}`).join('; ')}${gateN.length > 3 ? '; ...' : ''})`
        + (conv.length ? `. ${conv.length === 1 ? 'It is' : `${conv.length} are`} now a call or DM card on Home` : ''));
    }
    const stale = dropped.length - noSlot - early - hardN.length - gateN.length;
    if (stale) bits.push(`${stale} were no longer waiting on approval`);
  }
  return {
    approved: scheduled, scheduled, skipped: skip.size, overflow,
    dropped, refused, requested: ids.length, when,
    note: bits.length
      ? bits.join('. ').replace(/^./, (ch) => ch.toUpperCase()) + '.'
      : null,
  };
}

// ── SKIP ONE DRAFT ───────────────────────────────────────────────────────────
// SKIPPED, NOT DELETED. It stops the cadence for this one business and says
// why, so "where did that pitch go" is answerable.
//
// This was the body of PATCH /api/agent/closer/draft/:id and nothing else could
// reach it. One-tap Skip from the digest email has to do the identical thing --
// not "the same thing written twice", which is how two paths drift until one of
// them stops honouring a rule the other added. The route calls this now, and so
// does the email. Approve already had approveBatch; skip has this.
//
// Returns { ok, skipped } or { ok:false, reason }. It never throws on a draft
// that is simply gone: a pitch approved in the dashboard three minutes ago is
// an expected outcome for an emailed link, not an error.
const SKIP_REASON = 'you skipped it';
// opts.why: why it was skipped, when it was not the business (services/
// decisionLessons): 'wording', 'wrong_athlete', 'duplicate', 'already_contacted',
// or 'fit'. Absent means the agent did not want this business.
async function skipDraft(pool, agentId, id, opts = {}) {
  if (!id) return { ok: false, reason: 'no draft named' };
  const _why = require('./decisionLessons').normWhy(opts && opts.why);
  const r = await pool.query(
    `UPDATE outreach_logs
        SET cadence_stopped_at = NOW(), cadence_stop_reason = $3, updated_at = NOW()
      WHERE id = $1 AND agent_id = $2 AND status = 'draft' AND approved_at IS NULL
        AND cadence_stopped_at IS NULL
      RETURNING id, brand_name, athlete_id`,
    [String(id), agentId, SKIP_REASON]);
  const row = r.rows[0];
  if (!row) return { ok: false, reason: 'not an open draft any more' };
  if (_why) {
    await require('./decisionLessons').ensureColumns(pool).catch(() => {});
    await pool.query(`UPDATE outreach_logs SET skip_why = $2 WHERE id = $1`, [row.id, _why])
      .catch((e) => console.error('[closer] could not record why ' + row.id + ' was skipped:', e.message));
  }

  // ── THE QUEUE SLOT GOES BACK ───────────────────────────────────────────
  // Approving frees the nightly slot as 'sent'. Skipping is the agent acting
  // on the card too, so the slot must not stay 'queued' forever -- that is an
  // athlete permanently down one of five. Best-effort, like the approve side:
  // a failure here costs a slot until the next run and says so.
  //
  // RETURNING, because the row it just closed is also the record of what was
  // skipped: the identity, the kind of business and the lane are all on it
  // already. Reading them here is what lets the skip become feedback instead of
  // a state change nothing looks at.
  const q = await pool.query(
    `UPDATE outreach_queue
        SET state = 'skipped', updated_at = NOW()
      WHERE outreach_log_id = $1 AND state = 'queued'
      RETURNING athlete_id, brand_key, identity_key, brand_name, business_category, lane`, [row.id])
    .catch((e) => {
      console.error('[closer] could not free the queue slot for ' + row.id + ':', e.message);
      return { rows: [] };
    });

  // ── AND THE SKIP IS RECORDED ───────────────────────────────────────────
  // Both skip paths reach here -- the dashboard route and the one-tap link in
  // the digest email -- which is the whole reason skipDraft was extracted, and
  // the reason this only has to be written once.
  const qr = (q && q.rows && q.rows[0]) || null;
  const BC = require('./businessCategory');
  await require('../store').recordCardSkip({
    agentId, athleteId: row.athlete_id || (qr && qr.athlete_id) || null,
    brandKey: qr ? qr.brand_key : null,
    identityKey: qr ? qr.identity_key : null,
    brandName: row.brand_name || (qr && qr.brand_name) || null,
    // The stored category when the card carried one; otherwise one last read of
    // the name, which is a guess and is allowed to be null.
    category: (qr && qr.business_category)
      || BC.categoryOf({ brand_name: row.brand_name || (qr && qr.brand_name) || null }).category,
    lane: qr ? qr.lane : null,
    reason: _why,
  });

  return { ok: true, skipped: true, id: row.id, brand: row.brand_name, athleteId: row.athlete_id, why: _why };
}

// ── RELEASE: the job that actually sends ─────────────────────────────────────
// Nothing read scheduled_send_at before this existed. Runs on a tick, sends what
// is due and inside the window, and stops the moment the provider says stop.
// ── THE GATE, in one function ────────────────────────────────────────────────
// Returns { clear } and nothing else matters to the caller. Every branch that is
// not an explicit pass returns clear:false, including the ones that error.
//
// ORDER MATTERS. It reads the RECORD first, not the rules: an agent who
// overrode a hold this morning must not be stopped by the same rule this
// evening, and a hard block must not be walkable by re-running the gate against
// changed data. The record is the decision; evaluate() only creates it.
const RANK = { pass: -1, note: 0, hold: 1, block: 2 };

async function complianceGate(pool, log, opts = {}) {
  const compliance = require('./compliance');

  // College or pro. The column is authoritative when it says 'pro'; the data
  // field is what the Add Client form writes, and either is enough.
  const athleteType = (log.athlete_type === 'pro' || log.athlete_type_data === 'pro') ? 'pro' : 'college';
  // The agent's over-18 answer, used only when no date of birth is on file. A
  // date of birth, when we have one, always wins over it.
  const over18 = log.over18 === true || log.over18 === 'true' ? true
    : (log.over18 === false || log.over18 === 'false' ? false : undefined);

  // 0. A HOLD FILED ON AN UNKNOWN AGE DOES NOT OUTLIVE THE ANSWER.
  //    Step 1 stops at any open hold before re-reading the athlete, which is
  //    right for a decision an agent still owes -- and wrong for a hold whose
  //    only reason was "we do not hold a date of birth". The agent ticks "18 or
  //    over", the row saves, and the draft stays held on a fact that is no
  //    longer true, every tick, forever. Ticking the box looked like it did
  //    nothing. So: when the age is known NOW, every open hold that was filed
  //    with age.known=false is resolved as auto-cleared and the gate runs
  //    again below on the current record. A category that still holds for an
  //    adult (alcohol) is re-filed with the true reason; a coffee shop sends.
  const ageNow = compliance.ageFrom(log.dob || null, opts.now, { over18, pro: athleteType === 'pro' });
  if (ageNow.known) await compliance.autoClearAgeHolds(pool, log.id);

  // 0b. A HOLD FILED BECAUSE WE COULD NOT LOOK DOES NOT OUTLIVE A LOOK.
  //    No Places record for this business: look once (compliance.fillCategory),
  //    and when the record found names this business, the "could not be
  //    verified" hold is cleared and the gate below runs on the record.
  if (!log.places_evidence || log.places_evidence.found === false) {
    const filled = await compliance.fillCategory(pool, log).catch(() => null);
    if (filled) log.places_evidence = filled;
  }

  // 0c. APPROVAL WINS ON SOFT RULES (compliance: HARD AND SOFT). The agent
  //     approved this email; an open hold that is a judgment (not a sponsor,
  //     a category we could not verify, supplements) is resolved as approved
  //     by the agent. Only a hard rule (state law, a school rule, an athlete
  //     the law cannot be checked for, a trade the law blocks for a minor)
  //     goes on to stop it below.
  if (log.approved_at) {
    const soft = await compliance.resolveSoftForApproved(pool, log.id, log.approved_by || log.agent_id);
    if (soft.length) console.log(`[closer] ${log.id}: approved by the agent, soft hold(s) resolved: ${soft.join(', ')}`);
  }

  // 1. Anything already open on this outreach stops it, whatever it is.
  const open = await compliance.openHoldsFor(pool, log.id);
  if (open.length) {
    const blocking = open.find((h) => h.severity === 'block') || open[0];
    return { clear: false, severity: blocking.severity,
      why: `${blocking.rule_label}: ${blocking.reason}` };
  }

  // 2. Evaluate. This cannot throw -- it returns a hold instead -- but the
  //    caller wraps it anyway, because "cannot throw" is a claim about today's
  //    code and the fail-closed guarantee should not depend on it staying true.
  // State rules for this athlete's state, if any have been entered. The table
  // ships empty, so this is normally {} and the gate behaves exactly as it does
  // today -- holding. It is loaded before evaluate() rather than inside it so a
  // lookup failure is visible here and holds, instead of being swallowed.
  const stateRule = {};
  // From the school for a college athlete, from the city for a pro -- and a
  // note saying which is missing when neither yields a state. evaluate() turns
  // that note into a block; it is never a quiet "no state rules applied".
  const st = await compliance.stateCodeFor(pool, { athleteType, school: log.school, city: log.city, hometown: log.hometown, transferReason: log.transferReason });
  const stateCode = st.stateCode;
  if (stateCode) {
    for (const c of compliance.CATEGORIES) {
      const row = await compliance.stateRuleFor(pool, stateCode, c.key);
      if (row) stateRule[c.key] = row;
    }
  }

  let result = await compliance.evaluate(pool, {
    stateRule, stateCode,
    brandName: log.brand_name,
    // The address it is going to rides with the Places record, so a .edu
    // mailbox (a university department) is refused at the send too.
    evidence: { ...(log.places_evidence || {}), email: log.sent_to_email || null },
    dob: log.dob || null,
    over18,
    // Carried so the gate can tell "this athlete has no birthday on file" from
    // "this athlete does not exist". Different faults, different fixes, and they
    // must not both read as a hold.
    athleteUnreadable: !!log.athlete_missing,
    athleteUnreadableDetail: log.athlete_missing
      ? `outreach_logs row ${log.id} points at athlete_id ${log.athlete_id}, which has no row in athletes`
      : null,
    schoolRestrictions: log.school_restrictions || [],
    athleteName: log.athlete_name || null,
    school: log.school || null,
    athleteType, city: log.city || null,
    stateNote: st.note, stateSource: st.source,
    now: opts.now,
  });

  if (result.decision === 'pass') return { clear: true };

  // 2b. APPROVED: SOFT FINDINGS ARE THE AGENT'S CALL. Written to the record
  //     once, resolved as approved by the agent, and dropped; the hard ones
  //     stand. (A draft cannot be approved with a hard one: closer.approve.)
  if (log.approved_at) {
    const already = await compliance.overriddenRulesFor(pool, log.id);
    const soft = result.findings.filter((f) => f.severity !== 'note' && !compliance.isHard(f));
    const fresh = soft.filter((f) => !already.has(f.ruleKey));
    if (fresh.length) {
      await compliance.recordApproved(pool, {
        agentId: log.agent_id, athleteId: log.athlete_id, outreachLogId: log.id,
        brandName: log.brand_name, brandKey: log.brand_key, evidence: log.places_evidence || null,
        dob: log.dob || null, over18, schoolRestrictions: log.school_restrictions || [],
        athleteType, school: log.school || null, city: log.city || null, stateCode, stateSource: st.source, now: opts.now,
      }, fresh);
      console.log(`[closer] ${log.id}: approved by the agent, soft finding(s) recorded and passed: ${fresh.map((f) => f.ruleKey).join(', ')}`);
    }
    const softKeys = new Set(soft.map((f) => f.ruleKey));
    result = Object.assign({}, result, { findings: result.findings.filter((f) => !softKeys.has(f.ruleKey)) });
    if (!result.findings.some((f) => f.severity === 'hold' || f.severity === 'block')) return { clear: true };
    result.decision = result.findings.reduce((acc, f) => (RANK[f.severity] > RANK[acc] ? f.severity : acc), 'pass');
  }

  // 3. DROP FINDINGS THE AGENT HAS ALREADY DECIDED. An override that the gate
  //    re-derives on the next tick is not an override -- the hold would resolve
  //    and immediately reappear from the same unchanged data, forever. A BLOCK
  //    can never reach here as overridden: overrideHold refuses to resolve one.
  const decided = await compliance.overriddenRulesFor(pool, log.id);
  if (decided.size) {
    result = Object.assign({}, result, {
      findings: result.findings.filter((f) => !decided.has(f.ruleKey)),
    });
    if (!result.findings.length) return { clear: true };
    result.decision = result.findings.reduce(
      (acc, f) => (RANK[f.severity] > RANK[acc] ? f.severity : acc), 'pass');
    if (result.decision === 'pass') return { clear: true };
  }

  // 4. WRITE BEFORE DECIDING. If the record cannot be written the send does not
  //    happen: an unrecorded hold is indistinguishable from no hold at all, and
  //    the record is the whole point.
  await compliance.recordFindings(pool, {
    agentId: log.agent_id, athleteId: log.athlete_id, outreachLogId: log.id,
    brandName: log.brand_name, brandKey: log.brand_key,
    evidence: log.places_evidence || null, dob: log.dob || null,
    // THE CHECKBOX WAS NOT HANDED TO THE RECORD. evaluate() got over18 and
    // decided correctly; recordFindings() did not, so every hold on an attested
    // adult was written down as "age not known". That misfiled the missing-age
    // worklist, and it would have made the auto-clear above re-clear the same
    // hold every tick.
    over18,
    schoolRestrictions: log.school_restrictions || [],
    school: log.school || null, stateCode, now: opts.now,
    athleteType, city: log.city || null, stateSource: st.source,
  }, result);

  // A note proceeds. It is on the record and it does not stop anything.
  if (result.decision === 'note') return { clear: true, noted: true };

  const worstFinding = result.findings.find((f) => f.severity === 'block')
    || result.findings.find((f) => f.severity === 'hold');
  return { clear: false, severity: result.decision,
    why: `${worstFinding.ruleLabel}: ${worstFinding.reason}` };
}

// ── HOW LONG A HELD EMAIL WAITS BEFORE IT IS LOOKED AT AGAIN ────────────────
// The release queue ticks every few seconds. A held email is not re-examined
// that often: its not-before time (scheduled_send_at) moves forward, and its
// reason is written where the card can show it.
// ── THE PACE OF ONE MAILBOX ─────────────────────────────────────────────────
// jobs/closerRelease sends one email per agent at a time, then waits a random
// gap in this range. 150 approved at once take about an hour and a half.
const MIN_GAP_MS = 20 * 1000;
const MAX_GAP_MS = 50 * 1000;

const RECHECK_COMPLIANCE_MS = 2 * 60 * 1000;    // the agent may fix the athlete or the business
const RECHECK_CEILING_MS = 30 * 60 * 1000;      // today's ceiling, or a quota block
const RECHECK_RULE_MS = 60 * 60 * 1000;         // the 4-day rule, when it gives no time
const FAIL_BACKOFF_MAX_MS = 60 * 60 * 1000;     // a failing provider, doubling to this
const CLAIM_STALE_MINUTES = 15;                 // a claim older than this was a crash

function failBackoffMs(failures) {
  return Math.min(FAIL_BACKOFF_MAX_MS, 60 * 1000 * Math.pow(2, Math.max(0, Number(failures) || 0)));
}

// Held: say why, and do not look again until `until`. Clears the claim.
async function hold(pool, log, why, until) {
  await pool.query(
    `UPDATE outreach_logs
        SET send_hold_reason = $2, send_hold_at = NOW(), scheduled_send_at = $3,
            send_claimed_at = NULL, updated_at = NOW()
      WHERE id = $1 AND status = 'approved' AND sent_at IS NULL`,
    [log.id, String(why || 'held').slice(0, 300), until]).catch((e) =>
    console.error('[closer] could not record the hold on ' + log.id + ':', e.message));
}

async function _isAuto(pool, agentId, cache) {
  if (cache.has(agentId)) return cache.get(agentId);
  let on = false;
  try {
    const { ELIGIBLE } = require('./autoSend');
    on = !!(await pool.query(`SELECT 1 FROM users WHERE id = $1 AND ${ELIGIBLE}`, [agentId])).rowCount;
  } catch (_) { on = false; }
  cache.set(agentId, on);
  return on;
}
async function backToDraft(pool, log, why, lead) {
  await pool.query(
    `UPDATE outreach_logs
        SET status = 'draft', approved_at = NULL, approved_by = NULL, scheduled_send_at = NULL,
            send_spread = FALSE, send_claimed_at = NULL, send_hold_at = NULL,
            send_hold_reason = $2, updated_at = NOW()
      WHERE id = $1 AND status = 'approved' AND sent_at IS NULL`,
    [log.id, ((lead || 'over the day\'s limit, back for the next morning: ') + String(why || '')).slice(0, 300)]).catch((e) =>
    console.error('[closer] could not put ' + log.id + ' back:', e.message));
}

async function releaseDue(pool, opts = {}) {
  const autoCache = new Map();
  const now = opts.now ? new Date(opts.now) : new Date();
  const nowMs = now.getTime();
  const limit = opts.limit || 200;
  const sendFn = opts.send;      // injected: (log) => provider result
  if (typeof sendFn !== 'function') throw new Error('releaseDue needs a send function');
  // ── PACING, SUPPLIED BY THE QUEUE ────────────────────────────────────────
  // perAgent: how many sends one agent may attempt in this call (the queue
  // passes 1). agentReady(agentId): whether this agent's gap since their last
  // send has passed. onAttempt(agentId): told after every send attempt, so the
  // queue can start the next gap. Absent, releaseDue sends everything due --
  // which is what a direct call (a script, a test) wants.
  const perAgent = Number.isFinite(opts.perAgent) ? opts.perAgent : Infinity;
  const agentReady = typeof opts.agentReady === 'function' ? opts.agentReady : null;
  const onAttempt = typeof opts.onAttempt === 'function' ? opts.onAttempt : null;

  const due = (await pool.query(
    `SELECT l.*, a.data->>'name' AS athlete_name, e.location AS biz_address,
            a.data->>'school' AS school, a.data->>'hometown' AS hometown, a.data->>'transferReason' AS "transferReason", a.data->>'dob' AS dob,
            a.data->>'over18' AS over18,
            a.data->'schoolRestrictions' AS school_restrictions,
            -- College or pro, and the pro's city: the gate resolves the state
            -- from whichever the athlete has.
            a.athlete_type, a.data->>'athleteType' AS athlete_type_data,
            a.data->>'city' AS city, a.data->>'team' AS team,
            -- The Places record for this business, for the compliance gate. Same
            -- join buildBatch already uses for the address; lane='places'
            -- evidence carries types and primaryType.
            -- WHETHER THE ATHLETE ROW EXISTS AT ALL, distinct from whether its
            -- fields are populated. See the LEFT JOIN below.
            (a.id IS NULL) AS athlete_missing,
            (SELECT b.evidence FROM brand_evidence_cache b
              WHERE b.lane = 'places' AND LOWER(b.brand) = LOWER(l.brand_name)
              ORDER BY b.refreshed_at DESC LIMIT 1) AS places_evidence
       FROM outreach_logs l
       -- LEFT JOIN, DELIBERATELY. An inner join makes a draft whose athlete row
       -- is missing DISAPPEAR from this query -- not held, not failed, not
       -- counted: absent. The send loop never sees it and nothing anywhere says
       -- a draft was skipped. If the roster table were empty this query would
       -- return zero rows and the whole send path would look idle and healthy.
       -- A missing athlete has to arrive here so it can be reported as a fault.
       LEFT JOIN athletes a ON a.id = l.athlete_id
       LEFT JOIN company_enrichment e ON e.id = l.enrichment_id
      WHERE l.status = 'approved'
        AND l.scheduled_send_at IS NOT NULL
        AND l.scheduled_send_at <= $1
        AND l.cadence_stopped_at IS NULL
        AND l.sent_at IS NULL
      -- Oldest approval first, within what is due: the order the agent said yes.
      ORDER BY l.scheduled_send_at ASC, l.approved_at ASC NULLS LAST
      LIMIT $2`, [now, limit])).rows;

  const out = { considered: due.length, sent: 0, held: 0, failed: 0, waiting: 0, stoppedAgents: [], detail: [] };
  const blockedAgents = new Set();
  const attempts = new Map();          // agentId -> sends attempted in this call
  const readiness = new Map();         // agentId -> agentReady answer, asked once

  // WHO SENDS IT (services/teamSender): the day's limit and a provider's
  // refusal belong to that mailbox, so a teammate at their limit does not stop
  // the owner's or another teammate's. Without senderKey, the agent's own.
  const senderKey = typeof opts.senderKey === 'function' ? opts.senderKey : null;
  // HOLIDAYS (services/noSendDays, Dec 18 2026): an automatic account sends
  // nothing today. Approved emails go back to draft and the next business
  // morning's run takes them in order. An agent's own approval still sends.
  const _holiday = opts.ignoreHolidays ? null : require('./noSendDays').holiday(now);
  for (const log of due) {
    if (_holiday && await _isAuto(pool, log.agent_id, autoCache)) {
      await backToDraft(pool, log, _holiday, 'no sending on holidays, back for the next business morning: ');
      out.held++;
      out.detail.push({ id: log.id, result: 'back to draft', why: 'holiday: ' + _holiday });
      continue;
    }
    const sk = senderKey ? String((await Promise.resolve(senderKey(log)).catch(() => null)) || log.agent_id) : log.agent_id;
    if (blockedAgents.has(sk)) { out.held++; continue; }
    // NOT THIS AGENT'S TURN YET. Not a hold and nothing is written: the email
    // is simply next in line behind the one this agent just sent.
    // PACED PER MAILBOX (Dec 16 2026): a team's mailboxes each keep their
    // own gap, so four teammates send side by side instead of in one line.
    if ((attempts.get(sk) || 0) >= perAgent) { out.waiting++; continue; }
    if (agentReady) {
      if (!readiness.has(sk)) readiness.set(sk, !!(await agentReady(sk, now)));
      if (!readiness.get(sk)) { out.waiting++; continue; }
    }

    // Late guards. All three can have become true since approval: the recipient
    // may have replied, the address may have bounced for another athlete, and
    // a follow-up may not be due yet.
    if (log.replied_at) {
      await stop(pool, log, 'they replied before this went out');
      out.held++; out.detail.push({ id: log.id, result: 'stopped', why: 'replied first' });
      continue;
    }
    // A FOLLOW-UP ASKS THE WHOLE THREAD. A reply lands on whichever touch it
    // answered, never on this unsent row, so its own replied_at says nothing.
    // Replied anywhere on the thread or in the mailbox, marked dead, signed,
    // suppressed, or three touches already out: it stops here.
    if (Number(log.touch_no || 1) > 1) {
      const why = await require('./followUps').stopForSend(pool, log).catch((e) => 'could not check the thread: ' + e.message);
      if (why) {
        await stop(pool, log, why);
        out.held++; out.detail.push({ id: log.id, result: 'stopped', why });
        continue;
      }
    }
    // NO ADDRESS ON THE ROW: look before giving up. The address on file for
    // this draft (its contact, its card) and our own address cache; the send
    // path used to stop here without asking either.
    if (!String(log.sent_to_email || log.to_email || '').trim()) {
      const got = await require('./draftChannel').fillAddress(pool, [String(log.id)]).catch(() => new Map());
      if (got.get(String(log.id))) log.sent_to_email = got.get(String(log.id));
    }
    const sup = await suppression.isSuppressed(pool, log.sent_to_email || log.to_email);
    // A BOUNCE LIST WE COULD NOT READ IS NOT A BOUNCE. isSuppressed fails
    // closed (it says suppressed), which is right for sending and wrong for
    // stopping: a passing database error used to stop the row for good. It is
    // held and checked again instead.
    if (sup.suppressed && /could not check/i.test(String(sup.reason || ''))) {
      await hold(pool, log, sup.reason, new Date(nowMs + RECHECK_CEILING_MS));
      out.held++; out.detail.push({ id: log.id, result: 'held', why: sup.reason });
      continue;
    }
    if (sup.suppressed) {
      await stop(pool, log, sup.reason);
      out.held++; out.detail.push({ id: log.id, result: 'stopped', why: sup.reason });
      continue;
    }
    // ── NOT BEFORE IT IS DUE ─────────────────────────────────────────────
    // The batch and the approval already refuse an early follow-up; this is
    // the late guard for one approved before that rule existed, or one whose
    // due date was edited after approval.
    if (log.next_follow_up_at && new Date(log.next_follow_up_at).getTime() > nowMs) {
      const why = `a follow-up, not due until ${new Date(log.next_follow_up_at).toISOString().slice(0, 10)}`;
      await hold(pool, log, why, new Date(log.next_follow_up_at));
      out.held++;
      out.detail.push({ id: log.id, result: 'held', why: `not due until ${new Date(log.next_follow_up_at).toISOString().slice(0, 10)}` });
      continue;
    }
    // ── THE SENDER'S POSTAL ADDRESS (services/canSpam.senderAddress) ─────
    // The agent's own, from Settings; the NILDash fallback only for an agent
    // who has sent before. Before an agent's first send with no address of
    // their own, the email is held with the reason and looked at again later.
    {
      const sa = await require('./canSpam').senderAddress(pool, log.agent_id);
      if (!sa.ok) {
        await hold(pool, log, sa.why, new Date(nowMs + RECHECK_CEILING_MS));
        out.held++; out.detail.push({ id: log.id, result: 'held', why: sa.why });
        continue;
      }
      log.footerAddress = sa.address;
    }
    // ── ONE GATE AT SEND TIME (services/sendGate, SEND_GATE_ON) ──────────
    // A named person's address with a valid mailbox verification no older
    // than 30 days, re-verified now if older. Not valid: the email stops, says
    // why, and its card offers a call or a DM instead. A check that could not
    // run holds it to be checked again; it never sends unchecked.
    // Gate on or off, a platform's own address (ce@squareup.com) never sends.
    let _gate = null, _who = null;
    if (SG.ON()) {
      _who = await SG.contactNameFor(pool, log).catch(() => null);
      _gate = await SG.check(pool, { email: log.sent_to_email || log.to_email, contactName: _who, agentId: log.agent_id,
        athleteId: log.athlete_id, business: log.brand_name, now }, opts.gateDeps || {})
        .catch((e) => ({ ok: false, code: 'not-run', retry: true, why: 'the address check failed on our side: ' + e.message }));
    } else {
      _gate = SG.platformCheck(log.sent_to_email || log.to_email);
    }
    if (_gate && !_gate.ok) {
      if (_gate.retry) {
        await hold(pool, log, 'address: ' + _gate.why, new Date(nowMs + RECHECK_CEILING_MS));
        out.held++; out.detail.push({ id: log.id, result: 'held', why: _gate.why, gate: _gate.code });
        continue;
      }
      const b = await SG.blockAndOffer(pool, log, _gate, { contactName: _who });
      out.held++; out.gated = (out.gated || 0) + 1;
      out.detail.push({ id: log.id, result: 'blocked', why: _gate.why, gate: _gate.code, offer: b.offer, converted: b.converted });
      continue;
    }
    // ── THE COMPLIANCE GATE ──────────────────────────────────────────────
    // BEFORE the reservation, because a held message must not consume the day's
    // allowance. This is the only place the provider is called from, so this is
    // the only place the gate has to be -- and it is a gate, not a warning:
    // nothing below runs unless it returns clear.
    //
    // FAIL CLOSED, TWICE OVER. compliance.evaluate() cannot throw and returns a
    // hold on any internal failure; and this block is itself wrapped, so a
    // failure to REACH it, record it, or read it back still holds. There is no
    // path from "the check errored" to "the email went out".
    let gate;
    try {
      gate = await complianceGate(pool, log, opts);
    } catch (e) {
      console.error(`[closer] compliance gate failed for ${log.id}, holding:`, e.message);
      gate = { clear: false, why: 'the compliance check could not run: ' + e.message, severity: 'hold' };
    }
    if (!gate.clear) {
      await hold(pool, log, 'compliance: ' + gate.why, new Date(nowMs + RECHECK_COMPLIANCE_MS));
      out.held++;
      out.compliance = (out.compliance || 0) + 1;
      out.detail.push({ id: log.id, result: 'held', why: gate.why, compliance: gate.severity });
      continue;
    }

    // ── THE RULES EVERY SYSTEM SHARES ────────────────────────────────────
    // Never the same subject twice to one address; never two emails to one
    // address inside four days, whoever sent the first. The 4-day rule is a
    // hold (it sends when the four days are up); the other two stop the draft.
    // AFTER the compliance gate, so a hold is on the record whatever these
    // say: compliance is a fact about the message, this is only about timing
    // and repetition.
    const rule = await sendRules.check(pool, {
      email: log.sent_to_email || log.to_email, subject: log.subject, agentId: log.agent_id,
      system: Number(log.touch_no || 1) > 1 ? 'follow-up' : 'closer', now, refId: log.id,
    });
    if (!rule.ok) {
      if (rule.kind === 'window') {
        const after = rule.retryAfter ? new Date(rule.retryAfter) : null;
        await hold(pool, log, rule.reason, after && after.getTime() > nowMs ? after : new Date(nowMs + RECHECK_RULE_MS));
        out.held++;
        out.detail.push({ id: log.id, result: 'held', why: rule.reason });
      } else {
        await stop(pool, log, rule.reason);
        out.held++; out.detail.push({ id: log.id, result: 'stopped', why: rule.reason });
      }
      continue;
    }

    // ── ONE SENDER PER EMAIL ─────────────────────────────────────────────
    // A deploy runs the old and the new server side by side for a moment, and
    // both drain the same table. The claim is one atomic UPDATE: whoever gets
    // the row sends it. A claim left by a process that died goes stale.
    const claimed = await pool.query(
      `UPDATE outreach_logs SET send_claimed_at = NOW()
        WHERE id = $1 AND status = 'approved' AND sent_at IS NULL
          AND (send_claimed_at IS NULL OR send_claimed_at < NOW() - ($2 || ' minutes')::interval)
        RETURNING id`, [log.id, String(CLAIM_STALE_MINUTES)]).catch(() => ({ rowCount: 0 }));
    if (!claimed.rowCount) { out.waiting++; continue; }

    // RESERVE BEFORE SENDING. The reservation is the ceiling.
    const res = await sendGuard.reserve(pool, sk, opts);
    if (!res.ok) {
      blockedAgents.add(sk);
      // AN AUTOMATIC ACCOUNT OVER ITS DAY GOES BACK TO DRAFT (Dec 15 2026).
      // Held, it would wait for the counter to reset at midnight and go out
      // then, ahead of the next morning's spread. Back as a draft, the next
      // morning's send takes it in order: pitches first, follow-ups after.
      if (await _isAuto(pool, log.agent_id, autoCache)) {
        await backToDraft(pool, log, res.reason);
        out.held++;
        out.detail.push({ id: log.id, result: 'back to draft', why: res.reason });
        continue;
      }
      await hold(pool, log, res.reason, new Date(nowMs + RECHECK_CEILING_MS));
      out.held++;
      out.detail.push({ id: log.id, result: 'held', why: res.reason });
      continue;
    }

    attempts.set(sk, (attempts.get(sk) || 0) + 1);
    const attempt = await sendGuard.sendWithRetry(() => sendFn(log), {
      sleep: opts.sleep, rnd: opts.rnd,
      onQuota: async (c) => {
        // The provider refused on quota. Stop this agent for the rest of the
        // day rather than walking the rest of their batch into the same wall --
        // retrying into a 403 is how a short refusal becomes a long one.
        blockedAgents.add(sk);
        out.stoppedAgents.push({ agentId: log.agent_id, why: c.detail });
        await sendGuard.blockForDay(pool, sk, c.detail, opts);
      },
      onRetry: (r) => console.log(`[closer] ${log.id} rate-limited, waiting ${r.waitMs}ms (attempt ${r.attempt})`),
    });
    if (onAttempt) { try { await onAttempt(sk, now); } catch (_) { /* pacing is advisory */ } }

    if (attempt.ok) {
      const r = attempt.result || {};
      await pool.query(
        `UPDATE outreach_logs
            SET status='sent', sent_at=NOW(), email_message_id=$2, message_id=$3,
                reply_to=$4, sent_to_email=$5, send_attempts=$6, send_error=NULL,
                send_hold_reason=NULL, send_hold_at=NULL, send_claimed_at=NULL, send_failures=0,
                sender_member_id=$7, updated_at=NOW()
          WHERE id=$1`,
        [log.id, r.providerMessageId || null, r.messageId || null, r.replyTo || null,
         suppression.normalize(log.sent_to_email || log.to_email), attempt.attempts,
         sk !== log.agent_id ? sk : null]);
      // ── AND ONTO THE PIPELINE BOARD, NOW THAT IT HAS GONE ─────────────────
      // Forward-only, so a follow-up to a brand already in Negotiating leaves
      // it there. Best-effort: the email has left, and a board write failing
      // must not make it look as though it did not. The backfill can recover
      // a missing row.
      try {
        await PIPE.enterOutreachSent(pool, {
          athleteId: log.athlete_id, agentId: log.agent_id,
          brandName: log.brand_name,
          contactEmail: log.sent_to_email || null,
          note: 'Email sent',
          source: 'outreach_logs',
        });
      } catch (e) {
        console.error('[closer] pipeline write failed for ' + log.id + ':', e.message);
      }
      // WHAT WAS KNOWN ABOUT THE ADDRESS AS IT LEFT, and the path it took
      // (admin script bounce-report). With the gate off, the cache as it stood.
      {
        const _st = _gate && _gate.ok ? { status: 'valid', checkedAt: _gate.checkedAt }
          : await SG.peek(pool, log.sent_to_email || log.to_email, null, { typed: true }).then((p) => ({ status: p.status, checkedAt: p.checkedAt })).catch(() => ({}));
        await SG.recordSend(pool, log.id, { ..._st, path: await SG.pathOf(pool, log).catch(() => null) });
      }
      // THE CARD SAYS SENT NOW, and not before: the email has a sent_at.
      await pool.query(
        `UPDATE outreach_queue SET state = 'sent', sent_at = NOW(), sent_via = 'email', updated_at = NOW()
          WHERE outreach_log_id = $1 AND state IN ('sending', 'queued')`, [log.id])
        .catch((e) => console.error('[closer] could not mark the card sent for ' + log.id + ':', e.message));
      out.sent++;
      out.detail.push({ id: log.id, result: 'sent', brand: log.brand_name });
      await sendRules.record(pool, {
        email: log.sent_to_email || log.to_email, subject: log.subject,
        system: Number(log.touch_no || 1) > 1 ? 'follow-up' : 'closer',
        agentId: log.agent_id, refId: log.id, now,
      });
      await scheduleNextTouch(pool, log, opts).catch((e) =>
        console.error('[closer] next touch failed:', e.message));
    } else {
      // THE RESERVATION GOES BACK. A failed send did not consume reputation and
      // must not consume the allowance either.
      await sendGuard.release(pool, sk, opts);
      out.failed++;
      const failures = (Number(log.send_failures) || 0) + 1;
      const detail = String(attempt.detail || attempt.kind);
      // SAID ON THE CARD, and retried on a doubling backoff rather than every
      // few seconds into the same wall.
      const why = attempt.kind === 'auth'
        ? 'the mailbox could not send (reconnect it in Settings): ' + detail
        : 'the send failed and will be retried: ' + detail;
      await pool.query(
        `UPDATE outreach_logs
            SET send_error=$2, send_attempts=$3, send_failures=$4,
                send_hold_reason=$5, send_hold_at=NOW(), scheduled_send_at=$6,
                send_claimed_at=NULL, updated_at=NOW()
          WHERE id=$1`,
        [log.id, detail.slice(0, 300), attempt.attempts, failures, why.slice(0, 300),
          new Date(nowMs + failBackoffMs(failures - 1))]).catch(() => {});
      if (attempt.kind === 'auth' || attempt.kind === 'quota' || attempt.kind === 'api-disabled') blockedAgents.add(log.agent_id);
      out.detail.push({ id: log.id, result: 'failed', why: attempt.detail || attempt.kind });
    }
  }
  return out;
}

async function stop(pool, log, reason) {
  await pool.query(
    `UPDATE outreach_logs SET cadence_stopped_at=NOW(), cadence_stop_reason=$2, updated_at=NOW()
      WHERE id=$1 AND cadence_stopped_at IS NULL`,
    [log.id, String(reason || 'stopped').slice(0, 300)]).catch(() => {});
  await suppression.stopCadence(pool, log, reason).catch(() => {});
}

// ── The next touch ───────────────────────────────────────────────────────────
// ── NO LONGER WRITES A DRAFT ────────────────────────────────────────────────
// It wrote touch 2 here, at send time, with an EMPTY body nothing ever filled,
// and a created_at the 7-day draft expiry counted from -- so touch 3 (due at
// +9 days) expired before it was due, every time. No follow-up ever reached a
// business. services/followUps writes each touch when it is due, with its
// body, from the hourly poller. This now only says when the next one is due.
async function scheduleNextTouch(pool, log, opts = {}) {
  const touch = Number(log.touch_no || 1);
  if (touch >= MAX_TOUCHES) return null;
  const next = CADENCE.find((c) => c.touch === touch + 1);
  if (!next) return null;
  const root = log.parent_id || log.id;
  const id = `${root}-t${next.touch}`;
  const dueAt = new Date((opts.now ? new Date(opts.now) : new Date()).getTime()
    + next.afterDays * 86400000);
  return { id, touch: next.touch, dueAt };
}

// EVERY TOUCH HAS ITS OWN SUBJECT. The global rule (sendRules) never sends one
// address the same subject twice, so touch 3 cannot reuse touch 2's "Re: ...".
// It threads the same way and says it is the last one, which is also true.
function followUpSubject(subject, touch) {
  const s = String(subject || '').trim();
  const base = !s ? 'Following up' : (/^re:/i.test(s) ? s : 'Re: ' + s);
  if (Number(touch) >= 3) return /\(last note\)$/i.test(base) ? base : base + ' (last note)';
  return base;
}

// ── Auto mode, earned ────────────────────────────────────────────────────────
// Not offered until the agent has approved AUTO_MODE_THRESHOLD pitches without
// editing any of them. The progress is shown so the offer arrives as something
// they have built up to rather than a checkbox asking for trust on day one.
async function autoModeProgress(pool, agentId) {
  try {
    const r = await pool.query(
      `SELECT COUNT(*)::int AS approved,
              COUNT(*) FILTER (WHERE edited_before_approval)::int AS edited
         FROM outreach_logs
        WHERE agent_id = $1 AND approved_at IS NOT NULL`, [agentId]);
    const approved = Number(r.rows[0].approved) || 0;
    const edited = Number(r.rows[0].edited) || 0;
    const clean = approved - edited;
    return {
      approved, edited, clean,
      threshold: AUTO_MODE_THRESHOLD,
      eligible: edited === 0 && approved >= AUTO_MODE_THRESHOLD,
      remaining: Math.max(0, AUTO_MODE_THRESHOLD - clean),
      // An edit is not a permanent disqualification, but it does mean the run of
      // untouched approvals starts again -- that run is the entire evidence.
      note: edited > 0
        ? `${edited} of ${approved} approved pitches were edited first, so the writing is not being trusted unedited yet`
        : null,
    };
  } catch (e) {
    console.error('[closer] autoModeProgress:', e.message);
    return { approved: 0, edited: 0, clean: 0, threshold: AUTO_MODE_THRESHOLD,
      eligible: false, remaining: AUTO_MODE_THRESHOLD, note: null };
  }
}

async function autoModeFor(pool, agentId) {
  try {
    const r = await pool.query(
      `SELECT scope_kind, scope_id FROM agent_auto_mode WHERE agent_id = $1`, [agentId]);
    const athletes = new Set(), lanes = new Set();
    for (const row of r.rows) {
      if (row.scope_kind === 'athlete') athletes.add(row.scope_id);
      else if (row.scope_kind === 'lane') lanes.add(row.scope_id);
    }
    return { athletes, lanes, any: r.rows.length > 0 };
  } catch (_) { return { athletes: new Set(), lanes: new Set(), any: false }; }
}

// Is THIS message covered by auto mode? Never global: an agent who switched one
// athlete on has not switched the roster on.
function isAuto(auto, row) {
  if (!auto || !auto.any) return false;
  if (row.athlete_id && auto.athletes.has(row.athlete_id)) return true;
  return auto.lanes.has(laneOf(row));
}

async function setAutoMode(pool, agentId, { scopeKind, scopeId, enabled }) {
  if (scopeKind !== 'athlete' && scopeKind !== 'lane') {
    return { ok: false, error: 'auto mode is per athlete or per lane, never global' };
  }
  const progress = await autoModeProgress(pool, agentId);
  if (enabled && !progress.eligible) {
    return { ok: false, error: `auto mode unlocks after ${AUTO_MODE_THRESHOLD} approvals with no edits `
      + `(${progress.clean} so far)`, progress };
  }
  if (enabled) {
    await pool.query(
      `INSERT INTO agent_auto_mode (agent_id, scope_kind, scope_id) VALUES ($1,$2,$3)
       ON CONFLICT (agent_id, scope_kind, scope_id) DO NOTHING`, [agentId, scopeKind, scopeId]);
  } else {
    await pool.query(
      `DELETE FROM agent_auto_mode WHERE agent_id=$1 AND scope_kind=$2 AND scope_id=$3`,
      [agentId, scopeKind, scopeId]);
  }
  return { ok: true, progress };
}

// ── THE AGENT'S EDIT TO A DRAFT, BEFORE APPROVAL ─────────────────────────────
// One function for both doors: the dashboard's Save and the one-tap page's
// text box. Only an unapproved draft; marks edited_before_approval when the
// text changed. -> { ok, changed, body } | { ok:false }
async function editDraft(pool, agentId, id, body) {
  const before = await pool.query(
    `SELECT body_html FROM outreach_logs WHERE id = $1 AND agent_id = $2 AND status = 'draft'`, [id, agentId]);
  if (!before.rows[0]) return { ok: false };
  const changed = String(before.rows[0].body_html || '') !== body;
  const r = await pool.query(
    `UPDATE outreach_logs
        SET body_html = $3, updated_at = NOW(),
            edited_before_approval = edited_before_approval OR $4
      WHERE id = $1 AND agent_id = $2 AND status = 'draft' AND approved_at IS NULL
      RETURNING id, body_html`, [id, agentId, body, changed]);
  if (!r.rows[0]) return { ok: false };
  return { ok: true, changed, body: r.rows[0].body_html };
}

module.exports = { backToDraft,
  editDraft,
  buildBatch, laneLabel, cityOf, recipientOf, summariseDropped, approveBatch, skipDraft, SKIP_REASON, releaseDue, scheduleNextTouch, stop,
  complianceGate, hold, failBackoffMs, CLAIM_STALE_MINUTES, MIN_GAP_MS, MAX_GAP_MS,
  autoModeProgress, autoModeFor, isAuto, setAutoMode, followUpSubject,
  CADENCE, MAX_TOUCHES, AUTO_MODE_THRESHOLD,
};
