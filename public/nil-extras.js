

async function openClientProfile(id) {
  const a = window.athletes ? window.athletes.find(x => x.id === id) : null;
  if (!a) return;

  const API_BASE = window.API_BASE || '';
  let deals = [];
  try {
    const r = await fetch(`${API_BASE}/api/athletes/${id}/deals`, { credentials: 'include' });
    if (r.ok) deals = await r.json();
  } catch(e) { console.error('Failed to load deals:', e); }

  const contracts = JSON.parse(localStorage.getItem('nilDashContracts') || '[]')
    .filter(c => c.athleteId === id || c.athlete === a.name);

  const totalNIL = deals.reduce((sum, d) => {
    return sum + (parseInt(d.value) || 0);
  }, 0);

  const commRate = parseFloat(localStorage.getItem('nilCommissionRate') || '15') / 100;
  const commission = deals.reduce((sum, d) => {
    const val = parseInt(d.value) || 0;
    return sum + (val * commRate);
  }, 0);

  const activeDealCount = deals.filter(d => d.stage && d.stage !== 'Closed').length;

  const initials = (a.name||'?').split(' ').map(n=>n[0]).join('').substring(0,2).toUpperCase();

  const dealRows = deals.length ? deals.map(d => {
    const val = parseFloat((d.value||'').toString().replace(/[^0-9.]/g,'')) || 0;
    const stage = (d.stage||'active').toLowerCase();
    const badgeColor = stage === 'closed'
      ? 'background:var(--surface2);color:var(--muted);border:1px solid var(--border)'
      : stage === 'negotiating' || stage === 'expiring'
      ? 'background:rgba(245,158,11,0.12);color:#f59e0b'
      : 'background:rgba(74,222,128,0.12);color:#4ade80';
    const label = stage === 'closed' ? 'Closed' : stage === 'negotiating' ? 'Negotiating' : stage === 'expiring' ? 'Expiring' : 'Active';
    return `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;background:var(--surface2);border-radius:6px">
      <div>
        <div style="font-size:13px;font-weight:600;color:var(--text)">${d.brand || 'Unknown'} — ${d.dealType || d.type || ''}</div>
        <div style="font-size:11px;color:var(--muted);margin-top:2px">${d.date ? 'Added ' + d.date : ''}</div>
      </div>
      <div style="text-align:right">
        <div style="font-size:13px;font-weight:600;color:#4ade80">${val ? '$' + val.toLocaleString() : '—'}</div>
        <span style="font-size:10px;padding:1px 7px;border-radius:4px;${badgeColor}">${label}</span>
      </div>
    </div>`;
  }).join('') : '<div style="color:var(--muted);font-size:12px;padding:8px 0">No deals yet</div>';

  const contractRows = contracts.length ? contracts.map(c => {
    const signed = c.signed || c.status === 'signed';
    return `<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid var(--border)">
      <div>
        <div style="font-size:13px;color:var(--text)">${c.filename || c.brand + '_contract.pdf'}</div>
        <div style="font-size:11px;color:var(--muted)">Generated ${c.date || ''}</div>
      </div>
      <span style="font-size:10px;padding:1px 7px;border-radius:4px;${signed ? 'background:rgba(74,222,128,0.12);color:#4ade80' : 'background:rgba(245,158,11,0.12);color:#f59e0b'}">${signed ? 'Signed' : 'Unsigned'}</span>
    </div>`;
  }).join('') : '<div style="color:var(--muted);font-size:12px;padding:8px 0">No contracts yet</div>';

  const html = `<div style="font-family:var(--mono)">
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;flex-wrap:wrap;gap:10px">
      <div style="display:flex;align-items:center;gap:14px">
        <div style="width:52px;height:52px;border-radius:50%;background:rgba(74,222,128,0.15);display:flex;align-items:center;justify-content:center;font-size:16px;font-weight:700;color:#4ade80">${initials}</div>
        <div>
          <div style="font-size:18px;font-weight:700;color:var(--text)">${a.name}</div>
          <div style="font-size:13px;color:var(--muted)">${a.position || ''} · ${a.school || ''} · ${a.year || ''}</div>
        </div>
      </div>
      <div style="display:flex;gap:8px">
        <button onclick="selectAthlete('${a.id}');closeProfileModal()" style="background:var(--surface2);border:1px solid var(--border);border-radius:6px;color:var(--text);font-size:12px;padding:7px 14px;cursor:pointer">Set Active</button>
        <button onclick="closeProfileModal();setTimeout(()=>showView('contract',document.querySelectorAll('.nav-item')[8]),100)" style="background:rgba(200,241,53,0.1);border:1px solid rgba(200,241,53,0.3);border-radius:6px;color:var(--accent);font-size:12px;padding:7px 14px;cursor:pointer">Generate Contract</button>
      </div>
    </div>

    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:18px">
      <div style="background:var(--surface2);border-radius:8px;padding:12px">
        <div style="font-size:10px;color:var(--muted);text-transform:uppercase;letter-spacing:0.05em;margin-bottom:5px">NIL Earned</div>
        <div style="font-size:20px;font-weight:700;color:#4ade80">${totalNIL >= 1000 ? '$' + (totalNIL/1000).toFixed(1) + 'K' : '$' + totalNIL.toFixed(0)}</div>
        <div style="font-size:10px;color:var(--muted);margin-top:2px">Lifetime total</div>
      </div>
      <div style="background:var(--surface2);border-radius:8px;padding:12px">
        <div style="font-size:10px;color:var(--muted);text-transform:uppercase;letter-spacing:0.05em;margin-bottom:5px">Active Deals</div>
        <div style="font-size:20px;font-weight:700;color:var(--text)">${activeDealCount}</div>
        <div style="font-size:10px;color:var(--muted);margin-top:2px">In progress</div>
      </div>
      <div style="background:var(--surface2);border-radius:8px;padding:12px">
        <div style="font-size:10px;color:var(--muted);text-transform:uppercase;letter-spacing:0.05em;margin-bottom:5px">Commission</div>
        <div style="font-size:20px;font-weight:700;color:var(--text)">${commission >= 1000 ? '$' + (commission/1000).toFixed(1) + 'K' : '$' + commission.toFixed(0)}</div>
        <div style="font-size:10px;color:var(--muted);margin-top:2px">Earned</div>
      </div>
      <div style="background:var(--surface2);border-radius:8px;padding:12px">
        <div style="font-size:10px;color:var(--muted);text-transform:uppercase;letter-spacing:0.05em;margin-bottom:5px">IG Followers</div>
        <div style="font-size:20px;font-weight:700;color:var(--text)">${(a.instagram||0).toLocaleString()}</div>
        <div style="font-size:10px;color:var(--muted);margin-top:2px">${a.engagement || 0}% engagement</div>
      </div>
    </div>

    <div style="display:grid;grid-template-columns:1.4fr 1fr;gap:14px">
      <div style="display:flex;flex-direction:column;gap:14px">
        <div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:14px">
          <div style="font-size:12px;font-weight:700;color:var(--text);margin-bottom:10px">Deals</div>
          <div style="display:flex;flex-direction:column;gap:7px">${dealRows}</div>
        </div>
        <div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:14px">
          <div style="font-size:12px;font-weight:700;color:var(--text);margin-bottom:10px">Contracts</div>
          ${contractRows}
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:14px">
        <div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:14px">
          <div style="font-size:12px;font-weight:700;color:var(--text);margin-bottom:10px">Client Info</div>
          <div style="display:flex;flex-direction:column;gap:7px;font-size:12px">
            ${[['Sport', a.sport],['Position', a.position],['School', a.school],['Year', a.year],['IG', (a.instagram||0).toLocaleString()],['TikTok', (a.tiktok||0).toLocaleString()],['Engagement', (a.engagement||0) + '%']].map(([k,v]) =>
              `<div style="display:flex;justify-content:space-between"><span style="color:var(--muted)">${k}</span><span style="color:var(--text)">${v||'—'}</span></div>`
            ).join('')}
          </div>
        </div>
        <div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:14px">
          <div style="font-size:12px;font-weight:700;color:var(--text);margin-bottom:8px">Notes</div>
          <div style="font-size:12px;color:var(--muted);line-height:1.6">${a.agentNote || 'No notes yet.'}</div>
        </div>
      </div>
    </div>
  </div>`;

  document.getElementById('profileModalBody').innerHTML = html;
  document.getElementById('profileModal').style.display = 'flex';
}

function closeProfileModal() {
  document.getElementById('profileModal').style.display = 'none';
}

document.addEventListener('DOMContentLoaded', function() {
  const modal = document.createElement('div');
  modal.id = 'profileModal';
  modal.style.cssText = 'display:none;position:fixed;inset:0;z-index:999;background:rgba(0,0,0,0.6);align-items:center;justify-content:center;padding:20px';
  modal.innerHTML = `<div style="background:var(--surface);border:1px solid var(--border);border-radius:14px;width:100%;max-width:820px;max-height:90vh;overflow-y:auto;padding:24px;position:relative">
    <button onclick="closeProfileModal()" style="position:absolute;top:14px;right:14px;background:var(--surface2);border:1px solid var(--border);border-radius:6px;color:var(--text);font-size:13px;padding:4px 10px;cursor:pointer">Close</button>
    <div id="profileModalBody"></div>
  </div>`;
  document.body.appendChild(modal);
  modal.addEventListener('click', function(e) { if (e.target === modal) closeProfileModal(); });

  if (typeof calcTotalNilEarned === 'function') calcTotalNilEarned();
});


// ── ATHLETE PORTALS ──────────────────────────────────────────

async function loadAthletePortals() {
  var list = document.getElementById("athlete-portals-list");
  if (!list) return;
  await new Promise(function(r){
    var tries = 0;
    var check = setInterval(function(){
      tries++;
      if ((window.athletes && window.athletes.length > 0) || tries > 20) {
        clearInterval(check); r();
      }
    }, 200);
  });
  var athletes = window.athletes || [];
  if (!athletes.length) {
    list.innerHTML = "<div style='color:var(--muted);text-align:center;padding:40px'>No clients yet. Add a client first.</div>";
    return;
  }
  var html = "";
  for (var i = 0; i < athletes.length; i++) {
    var a = athletes[i];
    var initials = (a.name||"?").split(" ").map(function(n){return n[0];}).join("").substring(0,2).toUpperCase();
    // What the athlete's page shows (server/services/clientView). Contracts and
    // compliance are not on it, so they are not offered as switches.
    var visControls = ["deals","rate","brands"].map(function(key){
      var labelMap = {deals:"Their deals",rate:"Deal dollar amounts",brands:"Names of businesses you contacted"};
      return "<div style='display:flex;justify-content:space-between;align-items:center;padding:7px 10px;background:var(--surface2);border-radius:6px'>" +
        "<span style='font-size:12px;color:var(--text)'>" + labelMap[key] + "</span>" +
        "<input type='checkbox' id='vis-" + a.id + "-" + key + "' onchange='updatePortalVisibility(" + JSON.stringify(a.id) + ")' style='width:16px;height:16px;accent-color:var(--accent);cursor:pointer'>" +
        "</div>";
    }).join("");
    html += "<div style='background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:16px' id='portal-card-" + a.id + "'>" +
      "<div style='display:flex;align-items:center;justify-content:space-between;margin-bottom:12px'>" +
        "<div style='display:flex;align-items:center;gap:10px'>" +
          "<div style='width:36px;height:36px;border-radius:50%;background:rgba(74,222,128,0.15);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;color:#4ade80'>" + initials + "</div>" +
          "<div>" +
            "<div style='font-size:13px;font-weight:600;color:var(--text)'>" + a.name + "</div>" +
            "<div style='font-size:11px;color:var(--muted)'>" + (a.sport||"") + " · " + (a.school||"School not set") + "</div>" +
          "</div>" +
        "</div>" +
        "<span id='portal-status-" + a.id + "' style='font-size:10px;padding:3px 10px;border-radius:40px;background:rgba(255,255,255,0.06);color:var(--muted)'>Loading...</span>" +
      "</div>" +
      "<div id='portal-controls-" + a.id + "' style='display:none'>" +
        // ── Tabs: Visibility / Calendar ────────────────────────────────────────
        "<div style='display:flex;gap:4px;margin-bottom:12px'>" +
          "<button id='ptab-vis-" + a.id + "' onclick='switchPortalTab(" + JSON.stringify(a.id) + ",\"vis\")' style='flex:1;padding:6px;font-size:11px;font-weight:700;border-radius:5px;border:1px solid var(--accent);background:var(--accent);color:#000;cursor:pointer'>Visibility</button>" +
          "<button id='ptab-cal-" + a.id + "' onclick='switchPortalTab(" + JSON.stringify(a.id) + ",\"cal\")' style='flex:1;padding:6px;font-size:11px;font-weight:700;border-radius:5px;border:1px solid var(--border);background:transparent;color:var(--muted);cursor:pointer'>Calendar</button>" +
        "</div>" +
        // Visibility panel
        "<div id='ptab-panel-vis-" + a.id + "'>" +
          "<div style='font-size:10px;color:var(--muted);text-transform:uppercase;letter-spacing:0.08em;margin-bottom:8px'>Visibility controls</div>" +
          "<div style='display:flex;flex-direction:column;gap:6px;margin-bottom:12px'>" + visControls + "</div>" +
          "<div id='portal-invite-section-" + a.id + "'></div>" +
        "</div>" +
        // Calendar panel (hidden by default)
        "<div id='ptab-panel-cal-" + a.id + "' style='display:none'>" +
          // Contract upload
          "<div style='margin-bottom:12px;padding:12px;background:var(--surface2);border-radius:8px;border:1px dashed var(--border)'>" +
            "<div style='font-size:11px;font-weight:700;color:var(--text);margin-bottom:6px'>Upload NIL Contract</div>" +
            "<div style='font-size:11px;color:var(--muted);margin-bottom:8px'>Upload a PDF or DOCX — AI extracts deliverables and adds them to this athlete's calendar.</div>" +
            "<input type='file' accept='.pdf,.docx,.doc' id='contract-file-" + a.id + "' style='display:none' onchange='uploadAthleteContract(" + JSON.stringify(a.id) + ")'>" +
            "<button onclick='document.getElementById(\"contract-file-" + a.id + "\").click()' id='contract-upload-btn-" + a.id + "' style='padding:7px 14px;background:var(--accent);border:none;border-radius:5px;color:#000;font-size:11px;font-weight:700;cursor:pointer'>Choose Contract File</button>" +
            "<span id='contract-upload-status-" + a.id + "' style='font-size:11px;color:var(--muted);margin-left:8px'></span>" +
          "</div>" +
          // Calendar view
          "<div id='athlete-calendar-" + a.id + "'>" +
            "<div style='font-size:11px;color:var(--muted);text-align:center;padding:16px'>No deliverables yet. Upload a contract to populate the calendar.</div>" +
          "</div>" +
        "</div>" +
      "</div>" +
      "<button onclick='togglePortalCard(" + JSON.stringify(a.id) + ")' style='width:100%;background:var(--surface2);border:1px solid var(--border);border-radius:6px;color:var(--text);font-size:12px;padding:7px;cursor:pointer;margin-top:8px' id='portal-expand-btn-" + a.id + "'>Manage portal</button>" +
    "</div>";
  }
  list.innerHTML = html;
  for (var j = 0; j < athletes.length; j++) {
    loadPortalStatus(athletes[j].id);
  }
}

// ── Updated portal status — uses new athlete_invite_tokens + athletes.onboarding_complete ──
async function loadPortalStatus(athleteId) {
  try {
    var API_BASE = window.API_BASE || "";
    // New status endpoint first (new token system)
    var newStatus = await fetch(API_BASE + "/api/agents/athletes/" + athleteId + "/invite-status").then(function(r){return r.json();}).catch(function(){return null;});
    // Legacy fallback
    var legacy = await fetch(API_BASE + "/api/athlete-portal/invite/" + athleteId).then(function(r){return r.json();}).catch(function(){return {};});

    var statusEl = document.getElementById("portal-status-" + athleteId);
    if (!statusEl) return;

    var isActivated = (newStatus && newStatus.activated) || legacy.hasAccount;
    var hasToken    = (newStatus && newStatus.has_token && !newStatus.token_used && !newStatus.token_expired);
    var inviteUrl   = (newStatus && newStatus.invite_url) || legacy.inviteUrl;

    if (isActivated) {
      statusEl.textContent = "Account Active";
      statusEl.style.cssText = "font-size:10px;padding:3px 10px;border-radius:40px;background:rgba(74,222,128,0.12);color:#4ade80";
    } else if (hasToken || legacy.invited) {
      statusEl.textContent = "Link created";
      statusEl.style.cssText = "font-size:10px;padding:3px 10px;border-radius:40px;background:rgba(245,158,11,0.12);color:#f59e0b";
    } else {
      statusEl.textContent = "No link yet";
      statusEl.style.cssText = "font-size:10px;padding:3px 10px;border-radius:40px;background:rgba(255,255,255,0.06);color:var(--muted)";
    }

    // Visibility checkboxes from legacy invite
    if (legacy.visibility) {
      ["rate","deals","brands"].forEach(function(key){
        var el = document.getElementById("vis-" + athleteId + "-" + key);
        if (el) el.checked = legacy.visibility[key] || false;
      });
    }

    // Invite section
    var invSection = document.getElementById("portal-invite-section-" + athleteId);
    if (!invSection) return;

    if (isActivated) {
      invSection.innerHTML = "<div style='display:flex;align-items:center;gap:8px;padding:10px 12px;background:rgba(74,222,128,0.08);border:1px solid rgba(74,222,128,0.2);border-radius:8px'>" +
        "<span style='font-size:14px'>✅</span>" +
        "<div><div style='font-size:12px;font-weight:600;color:#4ade80'>Account Active</div>" +
        "<div style='font-size:11px;color:var(--muted)'>Athlete has activated their NILDash account.</div></div></div>" +
        "<button onclick='regenerateInviteLink(" + JSON.stringify(athleteId) + ")' style='width:100%;margin-top:8px;padding:7px;background:transparent;border:1px solid var(--border);border-radius:6px;color:var(--muted);font-size:11px;cursor:pointer'>Regenerate Link (new invite)</button>";
    } else if (inviteUrl) {
      var daysAgo = newStatus && newStatus.created_at ? Math.floor((Date.now() - new Date(newStatus.created_at)) / 86400000) : null;
      invSection.innerHTML =
        "<div style='font-size:12px;color:var(--muted);margin-bottom:8px'>Copy this signup link and send it to the athlete yourself" + (daysAgo !== null ? " · Link created " + daysAgo + " day" + (daysAgo !== 1 ? "s" : "") + " ago" : "") + ":</div>" +
        "<div style='display:flex;gap:6px;margin-bottom:8px'>" +
          "<input style='flex:1;font-size:11px;padding:7px 10px;background:var(--surface2);border:1px solid var(--border);border-radius:6px;color:var(--text)' readonly value='" + inviteUrl + "' id='invite-url-" + athleteId + "'>" +
          "<button onclick='copyInviteLink(" + JSON.stringify(athleteId) + ")' style='padding:7px 12px;background:var(--accent);border:none;border-radius:6px;color:#000;font-size:11px;font-weight:700;cursor:pointer'>Copy</button>" +
        "</div>" +
        "<button onclick='regenerateInviteLink(" + JSON.stringify(athleteId) + ")' style='width:100%;padding:7px;background:transparent;border:1px solid var(--border);border-radius:6px;color:var(--muted);font-size:11px;cursor:pointer'>🔄 Regenerate Link</button>";
    } else {
      // The athlete's email, when the agent has one, offers a second button that
      // sends it. "Get invite link" never emails anyone (Dec 9 2026).
      var _ath = (typeof athletes !== "undefined" && athletes || []).find(function (x) { return String(x.id) === String(athleteId); }) || {};
      var _em = _ath.email && String(_ath.email).indexOf("@") > 0 ? String(_ath.email) : "";
      invSection.innerHTML = "<div style='font-size:12px;color:var(--muted);margin-bottom:8px;line-height:1.5'>Your athlete gets their own page: what you are doing for them, their deals, deliverables and media kit. They never see your roster, pitches or billing.</div>"
        + "<button onclick='sendAthleteInvite(" + JSON.stringify(athleteId) + ")' style='width:100%;padding:9px;background:var(--accent);border:none;border-radius:6px;color:#000;font-size:12px;font-weight:700;cursor:pointer'>Get an invite link to send yourself</button>"
        + (_em ? "<button onclick='if(confirm(\"Email the invite to " + _em.replace(/[\"'<>]/g, "") + " now?\"))sendAthleteInvite(" + JSON.stringify(athleteId) + ",true)' style='width:100%;margin-top:8px;padding:9px;background:transparent;border:1px solid var(--border);border-radius:6px;color:var(--text);font-size:12px;font-weight:600;cursor:pointer'>Email the invite to " + _em.replace(/[<>&]/g, "") + "</button>" : "");
    }
  } catch(e) { console.error("Portal status error:", e); }
}

function togglePortalCard(athleteId) {
  var controls = document.getElementById("portal-controls-" + athleteId);
  var btn = document.getElementById("portal-expand-btn-" + athleteId);
  if (!controls) return;
  var isOpen = controls.style.display !== "none";
  controls.style.display = isOpen ? "none" : "block";
  btn.textContent = isOpen ? "Manage portal" : "Close";
  if (!isOpen) {
    loadAthleteDeliverables(athleteId);
  }
}

function switchPortalTab(athleteId, tab) {
  var tabs = ["vis", "cal"];
  tabs.forEach(function(t) {
    var panel = document.getElementById("ptab-panel-" + t + "-" + athleteId);
    var btn   = document.getElementById("ptab-" + t + "-" + athleteId);
    if (!panel || !btn) return;
    var active = (t === tab);
    panel.style.display = active ? "block" : "none";
    btn.style.background = active ? "var(--accent)" : "transparent";
    btn.style.color       = active ? "#000" : "var(--muted)";
    btn.style.borderColor = active ? "var(--accent)" : "var(--border)";
  });
  if (tab === "cal") loadAthleteDeliverables(athleteId);
}

// Generate new invite token (new system)
async function sendAthleteInvite(athleteId, send) {
  var API_BASE = window.API_BASE || "";
  try {
    var r = await fetch(API_BASE + "/api/agents/athletes/" + athleteId + "/invite-token", {
      method: "POST", headers: {"Content-Type":"application/json"},
      body: JSON.stringify({ send: send === true })
    }).then(function(r){return r.json();});
    if (r.ok) {
      showToast(r.emailed
        ? ("Invite emailed to " + (r.email || "the athlete"))
        : ("Invite link created for " + (r.athleteName || "athlete") + ". Copy and send it."));
      loadPortalStatus(athleteId);
    } else showToast("Error: " + (r.error || "Failed to create invite"));
  } catch(e) { showToast("Error creating invite"); }
}

// Regenerate = invalidates old token + creates new one
async function regenerateInviteLink(athleteId) {
  if (!confirm("Regenerating will invalidate the old invite link. Continue?")) return;
  await sendAthleteInvite(athleteId);
}

async function updatePortalVisibility(athleteId) {
  var API_BASE = window.API_BASE || "";
  var visibility = {};
  ["rate","deals","contracts","brands","compliance"].forEach(function(key){
    var el = document.getElementById("vis-" + athleteId + "-" + key);
    if (el) visibility[key] = el.checked;
  });
  await fetch(API_BASE + "/api/athlete-portal/visibility/" + athleteId, {
    method: "PATCH", headers: {"Content-Type":"application/json"},
    body: JSON.stringify({ visibility: visibility })
  });
  showToast("Visibility updated");
}

function copyInviteLink(athleteId) {
  var el = document.getElementById("invite-url-" + athleteId);
  if (el) { navigator.clipboard.writeText(el.value); showToast("Invite link copied!"); }
}

async function loadAthleteDashboard() {
  const API_BASE = window.API_BASE || '';
  try {
    const data = await fetch(API_BASE + '/api/athlete-portal/dashboard').then(function(r){return r.json();});
    if (data.error) return;
    var a = data.athlete;
    var deals = data.deals || [];
    var vis = data.visibility || {};
    var rate = data.rate || {};
    var content = document.getElementById('ath-dash-content');
    var greeting = document.getElementById('ath-dash-greeting');
    if (greeting) greeting.textContent = 'Hey, ' + (a.name ? a.name.split(' ')[0] : 'there');
    var html = '<div style="display:flex;flex-direction:column;gap:16px">';

    if (vis.rate) {
      html += '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">' +
        '<div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:14px">' +
          '<div style="font-size:10px;color:var(--muted);text-transform:uppercase;letter-spacing:0.06em;margin-bottom:4px">Your NIL rate</div>' +
          '<div style="font-size:22px;font-weight:700;color:var(--accent)">$' + (rate.low ? rate.low.toLocaleString() + '–$' + rate.high.toLocaleString() : '—') + '</div>' +
          '<div style="font-size:11px;color:var(--muted);margin-top:2px">Per IG Reel estimate</div>' +
        '</div>' +
        '<div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:14px">' +
          '<div style="font-size:10px;color:var(--muted);text-transform:uppercase;letter-spacing:0.06em;margin-bottom:4px">Active deals</div>' +
          '<div style="font-size:22px;font-weight:700;color:var(--text)">' + deals.filter(function(d){return d.stage!=='Closed';}).length + '</div>' +
          '<div style="font-size:11px;color:var(--muted);margin-top:2px">In progress</div>' +
        '</div>' +
      '</div>';
    }

    if (vis.deals && deals.length) {
      html += '<div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:14px">' +
        '<div style="font-size:11px;font-weight:700;color:var(--text);margin-bottom:10px">Your deals</div>' +
        '<div style="display:flex;flex-direction:column;gap:7px">' +
        deals.map(function(d) {
          var isClosed = d.stage === 'Closed';
          return '<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;background:var(--surface2);border-radius:6px">' +
            '<div>' +
              '<div style="font-size:13px;font-weight:600;color:var(--text)">' + (d.brand||'Brand') + '</div>' +
              '<div style="font-size:11px;color:var(--muted)">' + (d.stage||'Active') + '</div>' +
            '</div>' +
            '<div style="text-align:right">' +
              '<div style="font-size:13px;font-weight:600;color:' + (isClosed?'var(--muted)':'#4ade80') + '">$' + ((d.value||0)).toLocaleString() + '</div>' +
              '<span style="font-size:10px;padding:1px 7px;border-radius:4px;background:' + (isClosed?'rgba(255,255,255,0.06)':'rgba(74,222,128,0.12)') + ';color:' + (isClosed?'var(--muted)':'#4ade80') + '">' + (isClosed?'Closed':'Active') + '</span>' +
            '</div>' +
          '</div>';
        }).join('') +
        '</div></div>';
    }

    if (vis.compliance) {
      html += '<div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:14px">' +
        '<div style="font-size:11px;font-weight:700;color:var(--text);margin-bottom:10px">Compliance</div>' +
        '<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;background:var(--surface2);border-radius:6px">' +
          '<span style="font-size:13px;color:var(--text)">SPARTA status</span>' +
          '<span style="font-size:10px;padding:2px 8px;border-radius:4px;background:rgba(74,222,128,0.12);color:#4ade80">Clear</span>' +
        '</div>' +
      '</div>';
    }

    html += '<div style="font-size:11px;color:var(--muted);text-align:center;padding:8px">Questions about your deals? Contact your agent.</div>';
    html += '</div>';
    if (content) content.innerHTML = html;
  } catch(e) { console.error('Athlete dashboard error:', e); }
}


// ─────────────────────────────────────────────────────────────────────────────
// NILViewVal v5 Scores Panel
// ─────────────────────────────────────────────────────────────────────────────
async function showNILViewValScores(athleteId, containerEl) {
  if (!containerEl) return;
  containerEl.innerHTML = '<div style="text-align:center;padding:20px;color:var(--muted);font-size:13px">Loading NIL scores...</div>';
  try {
    const r = await fetch('/api/nilviewval/' + athleteId);
    const data = await r.json();
    if (data.error) { containerEl.innerHTML = '<div style="color:#f87171;padding:12px">' + data.error + '</div>'; return; }

    const s = data.scores;
    const cats = (data.sponsorCategories || []).slice(0, 3);
    const pts = (data.brandPartnershipTypes || []).slice(0, 3);

    function scoreColor(n) {
      if (n >= 80) return '#4ade80';
      if (n >= 60) return '#f59e0b';
      return '#f87171';
    }
    function scoreBar(n) {
      const color = scoreColor(n);
      return '<div style="background:var(--surface2);border-radius:4px;height:6px;margin-top:4px"><div style="width:' + n + '%;background:' + color + ';height:6px;border-radius:4px;transition:width 0.5s"></div></div>';
    }

    containerEl.innerHTML = '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:16px">' +
      ['Marketability','Sponsorship Readiness','Audience Quality','Confidence'].map((label, i) => {
        const vals = [s.marketabilityScore, s.sponsorshipReadiness, s.audienceQuality, s.confidenceScore];
        const val = vals[i] || 0;
        return '<div style="background:var(--surface2);border-radius:8px;padding:12px">' +
          '<div style="font-size:11px;color:var(--muted);margin-bottom:2px">' + label + '</div>' +
          '<div style="font-size:20px;font-weight:700;color:' + scoreColor(val) + '">' + val + '<span style="font-size:12px;color:var(--muted)">/100</span></div>' +
          scoreBar(val) +
        '</div>';
      }).join('') +
    '</div>' +

    (cats.length ? '<div style="margin-bottom:12px"><div style="font-size:11px;color:var(--muted);margin-bottom:6px;text-transform:uppercase;letter-spacing:.5px">Top Sponsorship Categories</div>' +
      cats.map(c => '<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 10px;background:var(--surface2);border-radius:6px;margin-bottom:4px">' +
        '<span style="font-size:12px;color:var(--text)">' + c.name + '</span>' +
        '<span style="font-size:10px;padding:1px 7px;border-radius:4px;background:rgba(74,222,128,0.12);color:#4ade80">' + (c.fit||'Good') + '</span>' +
      '</div>').join('') +
    '</div>' : '') +

    (pts.length ? '<div><div style="font-size:11px;color:var(--muted);margin-bottom:6px;text-transform:uppercase;letter-spacing:.5px">Ideal Deal Types</div>' +
      pts.map(p => '<div style="padding:6px 10px;background:var(--surface2);border-radius:6px;margin-bottom:4px">' +
        '<div style="font-size:12px;font-weight:600;color:var(--text)">' + p.type + '</div>' +
        '<div style="font-size:11px;color:var(--muted);margin-top:2px">' + p.description + '</div>' +
      '</div>').join('') +
    '</div>' : '');
  } catch(e) {
    containerEl.innerHTML = '<div style="color:#f87171;padding:12px">Failed to load NIL scores</div>';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// AI Athlete Brand Kit Modal
// ─────────────────────────────────────────────────────────────────────────────

async function openBrandKitModal(athleteId, athleteName) {
  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.7);z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px';
  const modal = document.createElement('div');
  modal.style.cssText = 'background:var(--surface);border:1px solid var(--border);border-radius:12px;width:100%;max-width:700px;max-height:90vh;overflow-y:auto;padding:24px';
  modal.innerHTML =
    '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px">' +
      '<div>' +
        '<div style="font-size:16px;font-weight:700;color:var(--text)">📊 Pitch Deck — ' + (athleteName||'Athlete') + '</div>' +
        '<div style="font-size:12px;color:var(--muted);margin-top:2px">AI-generated pitch deck & marketing materials</div>' +
      '</div>' +
      '<button id="bk-close-btn" style="background:var(--surface2);border:none;color:var(--muted);cursor:pointer;padding:6px 12px;border-radius:6px;font-size:12px">✕ Close</button>' +
    '</div>' +
    '<div id="brandKitContent" style="color:var(--muted);text-align:center;padding:30px">Generating pitch deck... <br><small>This takes about 15 seconds</small></div>';
  overlay.appendChild(modal);
  document.body.appendChild(overlay);
  document.getElementById('bk-close-btn').addEventListener('click', function() { overlay.remove(); });

  try {
    const r = await fetch('/api/ai/brand-kit', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ athleteId })
    });
    const kit = await r.json();
    if (kit.error) throw new Error(kit.error);

    const bkContent = document.getElementById('brandKitContent');
    if (!bkContent) return;

    function section(title, body, icon) {
      return '<div style="margin-bottom:16px;padding:14px;background:var(--surface2);border-radius:8px">' +
        '<div style="font-size:11px;font-weight:700;color:var(--accent);text-transform:uppercase;letter-spacing:.5px;margin-bottom:8px">' + icon + ' ' + title + '</div>' +
        '<div style="font-size:13px;color:var(--text);line-height:1.6">' + body + '</div>' +
      '</div>';
    }
    function bullets(arr) {
      if (!Array.isArray(arr)) return '<p style="margin:0">' + arr + '</p>';
      return '<ul style="margin:0;padding-left:16px">' + arr.map(function(i){ return '<li style="margin-bottom:4px">' + i + '</li>'; }).join('') + '</ul>';
    }

    bkContent.innerHTML =
      section('Brand Summary', kit.brandSummary || '—', '✨') +
      section('Sponsorship Positioning', kit.sponsorshipPositioning || '—', '🎯') +
      section('Athlete Bio (Media Kit)', kit.athleteBio || '—', '📋') +
      section('Outreach Talking Points', bullets(kit.outreachTalkingPoints), '💬') +
      section('Social Content Strategy', (kit.socialContentStrategy || '—') + (kit.contentPillars ? '<br><br><strong>Content Pillars:</strong><br>' + bullets(kit.contentPillars) : ''), '📱') +
      section('Campaign Suggestions', bullets(kit.campaignSuggestions), '🚀') +
      section('Ideal Sponsorship Categories', bullets(kit.idealSponsorshipCategories), '🏷️');

    const copyBtn = document.createElement('button');
    copyBtn.textContent = '📋 Copy Full Pitch Deck';
    copyBtn.style.cssText = 'width:100%;padding:10px;background:var(--accent);color:#000;border:none;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;margin-top:4px';
    copyBtn.addEventListener('click', function() {
      navigator.clipboard.writeText(bkContent.innerText).then(function(){ if(typeof showToast==='function') showToast('Pitch deck copied!'); else alert('Copied!'); });
    });
    bkContent.appendChild(copyBtn);

  } catch(e) {
    const c = document.getElementById('brandKitContent');
    if (c) c.innerHTML = '<div style="color:#f87171">Error generating pitch deck: ' + e.message + '</div>';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Generate Outreach Modal
// ─────────────────────────────────────────────────────────────────────────────
async function openOutreachModal(athleteId, athleteName) {
  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.7);z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px';
  const modal = document.createElement('div');
  modal.style.cssText = 'background:var(--surface);border:1px solid var(--border);border-radius:12px;width:100%;max-width:680px;max-height:90vh;overflow-y:auto;padding:24px';
  modal.innerHTML =
    '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px">' +
      '<div>' +
        '<div style="font-size:16px;font-weight:700;color:var(--text)">📨 Generate Outreach — ' + (athleteName||'Athlete') + '</div>' +
        '<div style="font-size:12px;color:var(--muted);margin-top:2px">AI-generated sponsorship emails, DMs, and proposals</div>' +
      '</div>' +
      '<button id="or-close-btn" style="background:var(--surface2);border:none;color:var(--muted);cursor:pointer;padding:6px 12px;border-radius:6px;font-size:12px">✕ Close</button>' +
    '</div>' +
    '<div style="display:grid;gap:10px;margin-bottom:16px">' +
      '<div>' +
        '<label style="font-size:11px;color:var(--muted);display:block;margin-bottom:4px">Brand/Company Name</label>' +
        '<input id="outreachBrand" placeholder="e.g. Celsius, Jim Hudson Toyota, Ghost Energy" style="width:100%;padding:8px 12px;background:var(--surface2);border:1px solid var(--border);border-radius:6px;color:var(--text);font-size:13px;box-sizing:border-box">' +
      '</div>' +
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">' +
        '<div><label style="font-size:11px;color:var(--muted);display:block;margin-bottom:4px">Category</label>' +
          '<select id="outreachCategory" style="width:100%;padding:8px 12px;background:var(--surface2);border:1px solid var(--border);border-radius:6px;color:var(--text);font-size:13px">' +
            '<option value="nutrition">Nutrition / Supplements</option>' +
            '<option value="apparel">Apparel / Footwear</option>' +
            '<option value="food">Food / Restaurant</option>' +
            '<option value="auto">Automotive</option>' +
            '<option value="finance">Finance / Banking</option>' +
            '<option value="tech">Tech / Gaming</option>' +
            '<option value="grooming">Grooming / Beauty</option>' +
            '<option value="general">General</option>' +
          '</select>' +
        '</div>' +
        '<div><label style="font-size:11px;color:var(--muted);display:block;margin-bottom:4px">Deal Goal ($)</label>' +
          '<input id="outreachGoal" type="number" placeholder="e.g. 2500" style="width:100%;padding:8px 12px;background:var(--surface2);border:1px solid var(--border);border-radius:6px;color:var(--text);font-size:13px;box-sizing:border-box">' +
        '</div>' +
      '</div>' +
      '<button id="or-generate-btn" style="padding:10px;background:var(--accent);color:#000;border:none;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer">Generate Outreach →</button>' +
    '</div>' +
    '<div id="outreachResult"></div>';
  overlay.appendChild(modal);
  document.body.appendChild(overlay);
  document.getElementById('or-close-btn').addEventListener('click', function() { overlay.remove(); });
  document.getElementById('or-generate-btn').addEventListener('click', function() { runOutreachGeneration(athleteId); });
}

async function runOutreachGeneration(athleteId) {
  const brandEl = document.getElementById('outreachBrand');
  const categoryEl = document.getElementById('outreachCategory');
  const goalEl = document.getElementById('outreachGoal');
  const resultEl = document.getElementById('outreachResult');
  const brand = brandEl ? brandEl.value.trim() : '';
  const category = categoryEl ? categoryEl.value : 'general';
  const goal = goalEl ? goalEl.value : '';
  if (!brand) { if(typeof showToast==='function') showToast('Enter a brand name'); else alert('Enter a brand name'); return; }
  if (resultEl) resultEl.innerHTML = '<div style="text-align:center;padding:20px;color:var(--muted);font-size:13px">Generating outreach... takes ~15 seconds</div>';

  try {
    const r = await fetch('/api/ai/generate-outreach', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ athleteId, brand, category, outreachType: 'full', goal })
    });
    const data = await r.json();
    if (data.error) throw new Error(data.error);

    function outreachBox(title, icon, bodyText) {
      const boxId = 'ob-' + Math.random().toString(36).substr(2,6);
      const wrapper = document.createElement('div');
      wrapper.style.cssText = 'margin-bottom:12px;padding:14px;background:var(--surface2);border-radius:8px';
      const header = document.createElement('div');
      header.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:8px';
      const label = document.createElement('span');
      label.style.cssText = 'font-size:12px;font-weight:700;color:var(--accent)';
      label.textContent = icon + ' ' + title;
      const copyBtn = document.createElement('button');
      copyBtn.textContent = 'Copy';
      copyBtn.style.cssText = 'font-size:10px;padding:2px 8px;background:var(--surface);border:1px solid var(--border);color:var(--muted);border-radius:4px;cursor:pointer';
      const bodyDiv = document.createElement('div');
      bodyDiv.id = boxId;
      bodyDiv.style.cssText = 'font-size:12px;color:var(--text);line-height:1.6;white-space:pre-wrap';
      bodyDiv.textContent = bodyText;
      copyBtn.addEventListener('click', function() {
        navigator.clipboard.writeText(bodyDiv.textContent).then(function(){ if(typeof showToast==='function') showToast('Copied!'); else alert('Copied!'); });
      });
      header.appendChild(label);
      header.appendChild(copyBtn);
      wrapper.appendChild(header);
      wrapper.appendChild(bodyDiv);
      return wrapper;
    }

    if (resultEl) {
      resultEl.innerHTML = '';
      if (data.sponsorshipEmail) resultEl.appendChild(outreachBox('Sponsorship Email', '📧', 'SUBJECT: ' + (data.sponsorshipEmail.subject||'') + '\n\n' + (data.sponsorshipEmail.body||'')));
      if (data.instagramDm) resultEl.appendChild(outreachBox('Instagram DM', '📲', data.instagramDm));
      if (data.partnershipProposal) resultEl.appendChild(outreachBox('Partnership Proposal', '📄', data.partnershipProposal));
      if (data.followUpEmail) resultEl.appendChild(outreachBox('Follow-up Email', '🔁', 'SUBJECT: ' + (data.followUpEmail.subject||'') + '\n\n' + (data.followUpEmail.body||'')));
    }
  } catch(e) {
    if (resultEl) resultEl.innerHTML = '<div style="color:#f87171;padding:12px">Error: ' + e.message + '</div>';
  }
}


window.openBrandKitModal = openBrandKitModal;
window.openOutreachModal = openOutreachModal;
window.runOutreachGeneration = runOutreachGeneration;
window.showNILViewValScores = showNILViewValScores;


// ─────────────────────────────────────────────────────────────────────────────
// MARKETING TAB — switchMarketingTab, runMarketingBrandKit, runMarketingOutreach, runMarketingScores
// ─────────────────────────────────────────────────────────────────────────────

function switchMarketingTab(tab) {
  const tabs = ['brandkit', 'outreach', 'scores'];
  tabs.forEach(function(t) {
    const btn = document.getElementById('mkt-tab-' + t);
    const panel = document.getElementById('mkt-panel-' + t);
    if (btn) {
      btn.style.borderBottom = t === tab ? '2px solid var(--accent)' : '2px solid transparent';
      btn.style.color = t === tab ? 'var(--accent)' : 'var(--muted)';
    }
    if (panel) panel.style.display = t === tab ? '' : 'none';
  });
}

async function runMarketingBrandKit() {
  if (!selectedAthleteId) {
    if (typeof showToast === 'function') showToast('Select an athlete first');
    else alert('Select an athlete first');
    return;
  }
  const btn = document.getElementById('mkt-brandkit-btn');
  const loading = document.getElementById('mkt-brandkit-loading');
  const result = document.getElementById('mkt-brandkit-result');
  if (btn) btn.disabled = true;
  if (loading) loading.style.display = '';
  if (result) { result.style.display = 'none'; result.innerHTML = ''; }
  try {
    const res = await fetch('/api/ai/brand-kit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ athleteId: selectedAthleteId, targetBrand: (document.getElementById('mkt-pitch-brand') || {}).value || null, athletePhoto: window._pitchPhotoDataUrl || null })
    });
    const deck = await res.json();
    if (deck.error) throw new Error(deck.error);
    if (loading) loading.style.display = 'none';
    if (result) {
      result.style.display = '';
      const athlete = (window.athletes || []).find(function(a){ return a.id === selectedAthleteId; }) || {};
      const athleteName = athlete.name || 'Athlete';
      const school = athlete.school || '';
      const sport = athlete.sport || '';

      // ── Styles ──────────────────────────────────────────────────────────
      const base = 'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;';
      const cardStyle = 'background:#fff;border:1px solid #e2e8f0;border-radius:4px;margin-bottom:2px;overflow:hidden;';
      const headerStyle = 'background:#0f172a;padding:12px 20px;display:flex;align-items:center;justify-content:space-between;';
      const slideNumStyle = 'color:#64748b;font-size:10px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;';
      const slideTitleStyle = 'color:#94a3b8;font-size:10px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;';
      const bodyStyle = 'padding:24px 28px;';
      const labelStyle = 'font-size:10px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#64748b;margin-bottom:6px;';
      const headlineStyle = 'font-size:20px;font-weight:700;color:#0f172a;line-height:1.25;margin-bottom:12px;';
      const bodyTextStyle = 'font-size:13px;color:#334155;line-height:1.65;margin:0;';
      const bulletStyle = 'font-size:13px;color:#334155;line-height:1.65;padding:5px 0 5px 16px;position:relative;border-bottom:1px solid #f1f5f9;margin:0;';
      const statStyle = 'font-size:13px;color:#0f172a;font-weight:600;padding:8px 0;border-bottom:1px solid #f1f5f9;';
      const accentBar = 'width:3px;background:#22c55e;border-radius:2px;flex-shrink:0;';
      const metricBox = 'background:#f8fafc;border:1px solid #e2e8f0;border-radius:4px;padding:12px 16px;text-align:center;';

      function slide(num, title, bodyHTML) {
        return '<div style="' + cardStyle + '">' +
          '<div style="' + headerStyle + '">' +
            '<span style="' + slideNumStyle + '">SLIDE ' + num + '</span>' +
            '<span style="' + slideTitleStyle + '">' + title + '</span>' +
          '</div>' +
          '<div style="' + bodyStyle + '">' + bodyHTML + '</div>' +
        '</div>';
      }

      function divider() { return '<div style="height:1px;background:#f1f5f9;margin:14px 0;"></div>'; }

      // ── Slide 1: Athlete Snapshot ────────────────────────────────────────
      const s1 = deck.slide1 || {};
      const s1Body =
        '<div style="display:flex;gap:16px;align-items:flex-start;">' +
          '<div style="' + accentBar + 'margin-top:4px;height:auto;min-height:48px;"></div>' +
          '<div>' +
            '<div style="font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:#64748b;margin-bottom:6px;">' + sport.toUpperCase() + (school ? ' &middot; ' + school.toUpperCase() : '') + '</div>' +
            '<div style="font-size:26px;font-weight:800;color:#0f172a;letter-spacing:-.01em;margin-bottom:10px;">' + athleteName + '</div>' +
            '<div style="font-size:15px;font-weight:500;color:#1e293b;line-height:1.4;margin-bottom:12px;">' + (s1.headline || '') + '</div>' +
            divider() +
            '<p style="' + bodyTextStyle + '">' + (s1.intro || '') + '</p>' +
          '</div>' +
        '</div>';

      // ── Slide 2: Why This Athlete ────────────────────────────────────────
      const s2 = deck.slide2 || {};
      const bullets2 = (s2.bullets || []).map(function(b, i) {
        return '<div style="' + bulletStyle + (i === (s2.bullets.length - 1) ? 'border-bottom:none;' : '') + '">' +
          '<span style="position:absolute;left:0;top:5px;color:#22c55e;font-size:11px;font-weight:700;">&#x2014;</span>' + b + '</div>';
      }).join('');
      const s2Body = '<div style="' + labelStyle + '">What sets this athlete apart</div>' + bullets2;

      // ── Slide 3: Athletic Performance ────────────────────────────────────
      const s3 = deck.slide3 || {};
      const stats3 = (s3.stats || []).map(function(s, i) {
        return '<div style="' + statStyle + (i === (s3.stats.length - 1) ? 'border-bottom:none;' : '') + '">' + s + '</div>';
      }).join('');
      const s3Body =
        '<div style="' + labelStyle + '">Key Stats & Achievements</div>' +
        stats3 +
        (s3.role ? divider() + '<div style="' + labelStyle + '">Team Role</div><p style="' + bodyTextStyle + '">' + s3.role + '</p>' : '');

      // ── Slide 4: Audience & Social ───────────────────────────────────────
      const s4 = deck.slide4 || {};
      const metricsHTML =
        '<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;margin-bottom:16px;">' +
          '<div style="' + metricBox + '">' +
            '<div style="font-size:19px;font-weight:800;color:#0f172a;">' + (s4.instagram || '—') + '</div>' +
            '<div style="font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.08em;color:#64748b;margin-top:2px;">Instagram</div>' +
          '</div>' +
          '<div style="' + metricBox + '">' +
            '<div style="font-size:19px;font-weight:800;color:#0f172a;">' + (s4.tiktok || '—') + '</div>' +
            '<div style="font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.08em;color:#64748b;margin-top:2px;">TikTok</div>' +
          '</div>' +
          '<div style="' + metricBox + '">' +
            '<div style="font-size:19px;font-weight:800;color:#22c55e;">' + (s4.engagement || '—') + '</div>' +
            '<div style="font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.08em;color:#64748b;margin-top:2px;">Engagement</div>' +
          '</div>' +
        '</div>';
      const s4Body =
        metricsHTML +
        '<div style="' + labelStyle + '">Audience Profile</div>' +
        '<p style="' + bodyTextStyle + 'margin-bottom:12px;">' + (s4.audienceSummary || '') + '</p>' +
        (s4.growthSignal ? '<div style="background:#f0fdf4;border-left:3px solid #22c55e;padding:10px 14px;border-radius:0 4px 4px 0;font-size:12px;color:#166534;font-weight:500;">' + s4.growthSignal + '</div>' : '');

      // ── Slide 5: Brand Fit ───────────────────────────────────────────────
      const s5 = deck.slide5 || {};
      const cats5 = (s5.categories || []).map(function(c, i) {
        return '<div style="display:flex;align-items:flex-start;gap:14px;padding:10px 0;border-bottom:1px solid #f1f5f9;' + (i === (s5.categories.length - 1) ? 'border-bottom:none;' : '') + '">' +
          '<div style="width:28px;height:28px;background:#0f172a;border-radius:3px;display:flex;align-items:center;justify-content:center;flex-shrink:0;font-size:10px;font-weight:700;color:#22c55e;margin-top:1px;">' + (i + 1) + '</div>' +
          '<div><div style="font-size:13px;font-weight:700;color:#0f172a;margin-bottom:2px;">' + (c.name || c) + '</div>' +
          '<div style="font-size:12px;color:#64748b;line-height:1.5;">' + (c.reason || '') + '</div></div>' +
        '</div>';
      }).join('');
      const s5Body = '<div style="' + labelStyle + '">Ideal Sponsorship Categories</div>' + cats5;

      // ── Slide 6: Activation Ideas ─────────────────────────────────────
      const s6 = deck.slide6 || {};
      const acts6 = (s6.activations || []).map(function(a, i) {
        const colors = ['#0f172a', '#1e3a5f', '#14532d'];
        return '<div style="background:' + colors[i % 3] + ';border-radius:4px;padding:18px 20px;margin-bottom:8px;">' +
          '<div style="font-size:10px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#94a3b8;margin-bottom:6px;">CONCEPT ' + (i + 1) + '</div>' +
          '<div style="font-size:14px;font-weight:700;color:#fff;margin-bottom:6px;">' + (a.title || '') + '</div>' +
          '<div style="font-size:12px;color:#cbd5e1;line-height:1.6;">' + (a.description || '') + '</div>' +
        '</div>';
      }).join('');
      const s6Body = '<div style="' + labelStyle + '">Campaign Concepts</div>' + acts6;

      // ── Assemble ────────────────────────────────────────────────────────
      const deckHeader =
        '<div style="background:#0f172a;border-radius:4px 4px 0 0;padding:20px 28px;margin-bottom:2px;">' +
          '<div style="font-size:10px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;color:#22c55e;margin-bottom:4px;">SPONSORSHIP PITCH DECK</div>' +
          '<div style="font-size:22px;font-weight:800;color:#fff;letter-spacing:-.01em;">' + athleteName.toUpperCase() + '</div>' +
          '<div style="font-size:12px;color:#64748b;margin-top:4px;">' + (sport ? sport.charAt(0).toUpperCase() + sport.slice(1) : '') + (school ? ' &middot; ' + school : '') + ' &middot; NIL Sponsorship Opportunity</div>' +
        '</div>';

      const exportBtn =
        '<button onclick="printPitchDeck()" style="width:100%;margin-top:10px;padding:12px;background:#0f172a;color:#fff;border:none;border-radius:4px;font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;cursor:pointer;">Export as PDF</button>';

      result.innerHTML =
        '<div style="' + base + 'max-width:720px;">' +
          deckHeader +
          slide(1, 'ATHLETE SNAPSHOT', s1Body) +
          slide(2, 'WHY THIS ATHLETE', s2Body) +
          slide(3, 'ATHLETIC PERFORMANCE', s3Body) +
          slide(4, 'AUDIENCE & SOCIAL PRESENCE', s4Body) +
          slide(5, 'BRAND FIT', s5Body) +
          slide(6, 'ACTIVATION IDEAS', s6Body) +
          exportBtn +
        '</div>';
    }
  } catch(e) {
    if (loading) loading.style.display = 'none';
    if (result) { result.style.display = ''; result.innerHTML = '<div style="padding:16px;color:#ef4444;font-size:13px;border:1px solid #fecaca;border-radius:4px;">Error generating pitch deck: ' + e.message + '</div>'; }
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function runMarketingOutreach() {
  if (!selectedAthleteId) {
    if (typeof showToast === 'function') showToast('Select an athlete first');
    else alert('Select an athlete first');
    return;
  }
  const brand = (document.getElementById('mkt-or-brand') || {}).value || '';
  if (!brand.trim()) {
    if (typeof showToast === 'function') showToast('Enter a brand name first');
    else alert('Enter a brand name first');
    return;
  }
  const category = (document.getElementById('mkt-or-category') || {}).value || 'general';
  const goal = (document.getElementById('mkt-or-goal') || {}).value || '';
  const btn = document.getElementById('mkt-outreach-btn');
  const loading = document.getElementById('mkt-outreach-loading');
  const result = document.getElementById('mkt-outreach-result');
  if (btn) btn.disabled = true;
  if (loading) loading.style.display = '';
  if (result) result.style.display = 'none';
  try {
    const res = await fetch('/api/ai/generate-outreach', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ athleteId: selectedAthleteId, brand: brand.trim(), category, goal })
    });
    const data = await res.json();
    if (data.error) throw new Error(data.error);
    if (loading) loading.style.display = 'none';
    if (result) {
      result.style.display = '';
      function outreachBox(label, content, icon) {
        if (!content) return '';
        return '<div style="margin-bottom:14px;padding:14px;background:var(--surface2);border-radius:8px">' +
          '<div style="font-size:11px;font-weight:700;color:var(--accent);text-transform:uppercase;letter-spacing:.5px;margin-bottom:8px">' + icon + ' ' + label + '</div>' +
          '<pre style="font-size:12px;color:var(--text);white-space:pre-wrap;line-height:1.5;margin:0;font-family:var(--mono,monospace)">' + content + '</pre>' +
          '<button onclick="navigator.clipboard.writeText(this.previousElementSibling.textContent).then(function(){if(typeof showToast===\'function\')showToast(\'Copied!\');else alert(\'Copied!\');})" style="margin-top:8px;padding:6px 12px;background:var(--surface);border:1px solid var(--border);color:var(--muted);border-radius:6px;font-size:11px;cursor:pointer">📋 Copy</button>' +
        '</div>';
      }
      result.innerHTML =
        outreachBox('Cold Email', data.email, '📧') +
        outreachBox('Instagram DM', data.instagramDm || data.dm, '📱') +
        outreachBox('Partnership Proposal', data.proposal, '📄') +
        outreachBox('Follow-Up Message', data.followUp || data.followup, '🔁');
    }
  } catch(e) {
    if (loading) loading.style.display = 'none';
    if (result) { result.style.display = ''; result.innerHTML = '<div style="color:#f87171;padding:12px">Error: ' + e.message + '</div>'; }
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function runMarketingScores() {
  if (!selectedAthleteId) {
    if (typeof showToast === 'function') showToast('Select an athlete first');
    else alert('Select an athlete first');
    return;
  }
  const btn = document.getElementById('mkt-scores-btn');
  const loading = document.getElementById('mkt-scores-loading');
  const result = document.getElementById('mkt-scores-result');
  if (btn) btn.disabled = true;
  if (loading) loading.style.display = '';
  if (result) result.style.display = 'none';
  try {
    const res = await fetch('/api/ai/rate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ athleteId: selectedAthleteId, targetBrand: (document.getElementById('mkt-pitch-brand') || {}).value || null, athletePhoto: window._pitchPhotoDataUrl || null })
    });
    const data = await res.json();
    if (data.error) throw new Error(data.error);
    if (loading) loading.style.display = 'none';
    if (result) {
      result.style.display = '';
      function scoreBadge(label, score, max, color) {
        const pct = Math.round((score / max) * 100);
        return '<div style="margin-bottom:12px;padding:14px;background:var(--surface2);border-radius:8px">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">' +
            '<span style="font-size:12px;font-weight:600;color:var(--text)">' + label + '</span>' +
            '<span style="font-size:16px;font-weight:700;color:' + color + '">' + score + '<span style="font-size:11px;color:var(--muted)">/' + max + '</span></span>' +
          '</div>' +
          '<div style="background:var(--border);border-radius:4px;height:6px">' +
            '<div style="background:' + color + ';width:' + pct + '%;height:6px;border-radius:4px;transition:width 0.5s"></div>' +
          '</div></div>';
      }
      // /api/ai/rate spreads nilViewVal result directly - use exact field names
      const overall = Math.round(((data.marketabilityScore || 0) + (data.sponsorshipReadiness || 0) + (data.audienceQuality || 0)) / 3);
      const cats = data.sponsorCategories || [];
      const catNames = cats.map(function(c){ return typeof c === 'string' ? c : (c.name || c); }).slice(0,5).join(', ');
      const rateInfo = (data.mid || data.low) ? '<div style="margin-top:12px;padding:14px;background:var(--surface2);border-radius:8px"><div style="font-size:11px;font-weight:700;color:var(--accent);text-transform:uppercase;margin-bottom:8px">💰 Estimated IG Reel Rate</div><div style="font-size:16px;font-weight:700;color:var(--text)">$' + (data.low||0).toLocaleString() + ' – $' + (data.high||0).toLocaleString() + '</div><div style="font-size:11px;color:var(--muted);margin-top:4px">Mid: $' + (data.mid||0).toLocaleString() + '</div></div>' : '';
      result.innerHTML =
        '<div style="font-size:13px;font-weight:700;color:var(--text);margin-bottom:12px">NILViewVal v5.2 Composite Scores</div>' +
        scoreBadge('Marketability', data.marketabilityScore || 0, 100, '#34d399') +
        scoreBadge('Sponsorship Readiness', data.sponsorshipReadiness || 0, 100, '#60a5fa') +
        scoreBadge('Audience Quality', data.audienceQuality || 0, 100, '#f59e0b') +
        scoreBadge('Overall NIL Score', overall, 100, '#a78bfa') +
        rateInfo +
        (catNames ? '<div style="margin-top:12px;padding:14px;background:var(--surface2);border-radius:8px"><div style="font-size:11px;font-weight:700;color:var(--accent);text-transform:uppercase;margin-bottom:8px">🏷️ Top Brand Categories</div><div style="font-size:13px;color:var(--text)">' + catNames + '</div></div>' : '') +
        (data.archetypeScore ? '<div style="margin-top:12px;padding:14px;background:var(--surface2);border-radius:8px"><div style="font-size:11px;font-weight:700;color:var(--accent);text-transform:uppercase;margin-bottom:8px">⚡ Archetype Score</div><div style="font-size:13px;color:var(--text)">' + data.archetypeScore + '</div></div>' : '');
    }
  } catch(e) {
    if (loading) loading.style.display = 'none';
    if (result) { result.style.display = ''; result.innerHTML = '<div style="color:#f87171;padding:12px">Error: ' + e.message + '</div>'; }
  } finally {
    if (btn) btn.disabled = false;
  }
}

function printPitchDeck() {
  const el = document.getElementById('mkt-brandkit-result');
  if (!el) return;
  const html = el.innerHTML;
  const win = window.open('', '_blank', 'width=800,height=1000');
  win.document.write('<html><head><title>Sponsorship Pitch Deck</title><style>body{margin:0;padding:32px;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;}@media print{body{padding:0;background:#fff;}button{display:none!important;}}</style></head><body>' + html + '</body></html>');
  win.document.close();
  win.focus();
  setTimeout(function(){ win.print(); }, 500);
}

// ── Contract Upload + Athlete Deliverables Calendar ──────────────────────────

async function uploadAthleteContract(athleteId) {
  var fileInput = document.getElementById("contract-file-" + athleteId);
  var statusEl  = document.getElementById("contract-upload-status-" + athleteId);
  var btn       = document.getElementById("contract-upload-btn-" + athleteId);
  if (!fileInput || !fileInput.files || !fileInput.files.length) return;

  var file = fileInput.files[0];
  var formData = new FormData();
  formData.append("contract", file);

  statusEl.innerHTML = "<span style='color:var(--accent)'>⚙ Extracting deliverables...</span>";
  btn.disabled = true;
  btn.textContent = "Processing...";

  try {
    var API_BASE = window.API_BASE || "";
    var resp = await fetch(API_BASE + "/api/athletes/" + athleteId + "/contracts/extract", {
      method: "POST",
      body: formData,
    });
    var data = await resp.json();

    if (!resp.ok && resp.status !== 202) {
      statusEl.innerHTML = "<span style='color:#ef4444'>✗ " + (data.error || resp.statusText) + "</span>";
      btn.disabled = false;
      btn.textContent = "Choose Contract File";
      return;
    }

    if (data.duplicate) {
      statusEl.innerHTML = "<span style='color:var(--muted)'>↩ Already processed — showing existing data.</span>";
    } else if (data.extractionStatus === 'manual_review_required') {
      statusEl.innerHTML = "<span style='color:#f59e0b'>⚠ Queued for manual review — AI could not extract deliverables.</span>";
    } else {
      var msg = "✓ " + data.deliverableCount + " deliverables";
      if (data.calendarEventCount) msg += " → " + data.calendarEventCount + " calendar events";
      if (data.brand) msg += " (" + data.brand + ")";
      if (data.lowConfidenceCount) msg += " · " + data.lowConfidenceCount + " low-confidence";
      statusEl.innerHTML = "<span style='color:#4ade80'>" + msg + "</span>";
    }

    btn.disabled = false;
    btn.textContent = "Upload Another";
    fileInput.value = "";
    await loadAthleteCalendar(athleteId);
  } catch (e) {
    statusEl.innerHTML = "<span style='color:#ef4444'>✗ " + e.message + "</span>";
    btn.disabled = false;
    btn.textContent = "Choose Contract File";
  }
}

// Load from the new /calendar endpoint (calendar events, not raw deliverables)
async function loadAthleteCalendar(athleteId) {
  var calEl = document.getElementById("athlete-calendar-" + athleteId);
  if (!calEl) return;
  calEl.innerHTML = "<div style='color:var(--muted);font-size:11px;padding:8px'>Loading calendar...</div>";
  try {
    var API_BASE = window.API_BASE || "";
    var viewYear  = calEl._calYear  || new Date().getFullYear();
    var viewMonth = calEl._calMonth != null ? calEl._calMonth : new Date().getMonth();

    var url = API_BASE + "/api/athletes/" + athleteId + "/calendar?year=" + viewYear + "&month=" + (viewMonth + 1);
    var resp = await fetch(url);
    var data = await resp.json();
    if (!resp.ok) {
      calEl.innerHTML = "<div style='color:#ef4444;font-size:11px;padding:8px'>Error loading calendar.</div>";
      return;
    }
    calEl._calYear  = viewYear;
    calEl._calMonth = viewMonth;
    calEl._events   = data.events || [];
    renderAthleteCalendar(athleteId, data.events || []);
  } catch (e) {
    calEl.innerHTML = "<div style='color:#ef4444;font-size:11px;padding:8px'>Error: " + e.message + "</div>";
  }
}

// Legacy alias — called from older UI wiring that passes deliverables
async function loadAthleteDeliverables(athleteId) {
  await loadAthleteCalendar(athleteId);
}

// Color palette (deterministic brand hash — matches server-side brandColor)
var BRAND_COLORS = ['#6366f1','#8b5cf6','#ec4899','#ef4444','#f97316','#eab308','#22c55e','#14b8a6','#06b6d4','#3b82f6'];
function brandColor(brand) {
  if (!brand) return BRAND_COLORS[0];
  var h = 0;
  for (var i = 0; i < brand.length; i++) h = ((h * 31) + brand.charCodeAt(i)) >>> 0;
  return BRAND_COLORS[h % BRAND_COLORS.length];
}

function renderAthleteCalendar(athleteId, events) {
  var calEl = document.getElementById("athlete-calendar-" + athleteId);
  if (!calEl) return;

  if (!events.length) {
    calEl.innerHTML =
      "<div style='font-size:11px;color:var(--muted);text-align:center;padding:20px 16px'>" +
        "No deliverables yet.<br>Upload a contract to populate the calendar." +
      "</div>";
    return;
  }

  var now = new Date();
  var viewYear  = calEl._calYear  != null ? calEl._calYear  : now.getFullYear();
  var viewMonth = calEl._calMonth != null ? calEl._calMonth : now.getMonth();
  calEl._calYear  = viewYear;
  calEl._calMonth = viewMonth;
  calEl._events   = events;

  // Build date → events map
  var byDate  = {};
  var undated = [];
  events.forEach(function(ev) {
    var rawDate = ev.event_date || ev.due_date;
    if (rawDate) {
      var key = rawDate.split('T')[0];
      if (!byDate[key]) byDate[key] = [];
      byDate[key].push(ev);
    } else {
      undated.push(ev);
    }
  });

  var MONTH_NAMES = ["January","February","March","April","May","June",
                     "July","August","September","October","November","December"];
  var monthLabel  = MONTH_NAMES[viewMonth] + " " + viewYear;
  var firstDay    = new Date(viewYear, viewMonth, 1).getDay();
  var daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  var todayStr    = now.toISOString().split('T')[0];

  // Calendar grid
  var cells = "";
  ["Su","Mo","Tu","We","Th","Fr","Sa"].forEach(function(d) {
    cells += "<div style='text-align:center;font-size:9px;font-weight:700;color:var(--muted);padding:4px 0;text-transform:uppercase'>" + d + "</div>";
  });
  for (var i = 0; i < firstDay; i++) cells += "<div></div>";

  for (var day = 1; day <= daysInMonth; day++) {
    var dateStr = viewYear + "-" + String(viewMonth + 1).padStart(2,"0") + "-" + String(day).padStart(2,"0");
    var dayEvts = byDate[dateStr] || [];
    var isToday = (dateStr === todayStr);

    var dots = dayEvts.slice(0, 3).map(function(ev) {
      var c    = brandColor(ev.brand);
      var done = (ev.status === "done" || ev.status === "completed");
      var label = ev.brand || ev.title || "Event";
      var recIcon = ev.recurrence_instance ? " ↻" : "";
      var lowConf = (ev.ai_confidence_score > 0 && ev.ai_confidence_score < 70) ? " ⚠" : "";
      return "<div title='" + (ev.title||"").replace(/'/g,"&apos;") + "'" +
        " onclick='showCalendarEventDetail(" + JSON.stringify(ev) + ")'" +
        " style='margin-bottom:1px;font-size:8px;background:" + c + "20;" +
        "border-left:2px solid " + c + ";color:" + c + ";padding:1px 3px;border-radius:2px;" +
        "overflow:hidden;white-space:nowrap;text-overflow:ellipsis;cursor:pointer;" +
        (done ? "opacity:0.45;text-decoration:line-through;" : "") + "'>" +
        label + recIcon + lowConf +
      "</div>";
    }).join("");
    var hasMore = dayEvts.length > 3
      ? "<div style='font-size:7px;color:var(--muted)'>+" + (dayEvts.length - 3) + " more</div>"
      : "";

    cells += "<div style='min-height:54px;border-radius:4px;padding:3px;" +
      (isToday
        ? "background:rgba(200,241,53,0.08);border:1px solid rgba(200,241,53,0.3)"
        : "background:var(--surface2);border:1px solid var(--border)") +
      "'>" +
      "<div style='font-size:10px;font-weight:" + (isToday ? "700" : "500") + ";color:" +
        (isToday ? "var(--accent)" : "var(--text)") + ";margin-bottom:2px'>" + day + "</div>" +
      dots + hasMore +
    "</div>";
  }

  // Undated section
  var undatedHtml = "";
  if (undated.length) {
    undatedHtml = "<div style='margin-top:12px;padding:10px 12px;background:var(--surface2);border-radius:6px;border:1px solid var(--border)'>" +
      "<div style='font-size:10px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.06em;margin-bottom:6px'>No date assigned</div>" +
      undated.map(function(ev) {
        var c    = brandColor(ev.brand);
        var done = (ev.status === "done");
        return "<div style='display:flex;align-items:center;gap:8px;padding:5px 0;border-bottom:1px solid var(--border)'>" +
          "<div style='width:6px;height:6px;border-radius:50%;background:" + c + ";flex-shrink:0'></div>" +
          "<div style='flex:1;font-size:11px;color:" + (done ? "var(--muted)" : "var(--text)") + ";text-decoration:" + (done ? "line-through" : "none") + "'>" +
            (ev.title || ev.deliverable_description || "Deliverable") +
          "</div>" +
          "<div style='font-size:10px;color:" + c + "'>" + (ev.brand||"") + "</div>" +
          "<button onclick='toggleCalendarEventDone(" + JSON.stringify(ev.id) + "," + JSON.stringify(athleteId) + "," + JSON.stringify(ev.status) + ")'" +
            " style='font-size:9px;padding:2px 6px;border-radius:3px;border:1px solid var(--border);background:transparent;color:var(--muted);cursor:pointer'>" +
            (done ? "Undo" : "Done") +
          "</button>" +
        "</div>";
      }).join("") +
    "</div>";
  }

  // Brand legend
  var brands = [];
  events.forEach(function(ev) { if (ev.brand && brands.indexOf(ev.brand) === -1) brands.push(ev.brand); });
  var legendHtml = brands.map(function(b) {
    return "<span style='display:inline-flex;align-items:center;gap:4px;font-size:10px;color:var(--text);margin-right:8px'>" +
      "<span style='width:8px;height:8px;border-radius:50%;background:" + brandColor(b) + ";display:inline-block'></span>" + b +
    "</span>";
  }).join("");

  // Progress stats
  var doneCount    = events.filter(function(ev){ return ev.status === "done" || ev.status === "completed"; }).length;
  var pendingCount = events.length - doneCount;
  var pct = events.length ? Math.round(doneCount / events.length * 100) : 0;

  calEl.innerHTML =
    // Nav header
    "<div style='display:flex;align-items:center;justify-content:space-between;margin-bottom:8px'>" +
      "<button onclick='calNavMonth(" + JSON.stringify(athleteId) + ",-1)' style='background:transparent;border:1px solid var(--border);border-radius:4px;color:var(--text);padding:3px 8px;cursor:pointer;font-size:12px'>&lt;</button>" +
      "<span style='font-size:12px;font-weight:700;color:var(--text)'>" + monthLabel + "</span>" +
      "<button onclick='calNavMonth(" + JSON.stringify(athleteId) + ",1)' style='background:transparent;border:1px solid var(--border);border-radius:4px;color:var(--text);padding:3px 8px;cursor:pointer;font-size:12px'>&gt;</button>" +
    "</div>" +
    // Progress bar
    "<div style='margin-bottom:8px'>" +
      "<div style='display:flex;justify-content:space-between;margin-bottom:3px'>" +
        "<span style='font-size:10px;color:var(--muted)'>" + pendingCount + " pending</span>" +
        "<span style='font-size:10px;color:#4ade80'>" + doneCount + " done · " + pct + "%</span>" +
      "</div>" +
      "<div style='height:3px;background:var(--border);border-radius:2px'>" +
        "<div style='height:3px;width:" + pct + "%;background:#4ade80;border-radius:2px;transition:width .3s'></div>" +
      "</div>" +
    "</div>" +
    // Legend
    (legendHtml ? "<div style='margin-bottom:8px;display:flex;flex-wrap:wrap;gap:4px'>" + legendHtml + "</div>" : "") +
    // Grid
    "<div style='display:grid;grid-template-columns:repeat(7,1fr);gap:3px'>" + cells + "</div>" +
    // Undated
    undatedHtml +
    // Recurrence legend
    "<div style='margin-top:8px;font-size:9px;color:var(--muted)'>↻ = recurring &nbsp; ⚠ = low confidence</div>";
}

function calNavMonth(athleteId, delta) {
  var calEl = document.getElementById("athlete-calendar-" + athleteId);
  if (!calEl) return;
  var m = ((calEl._calMonth || 0) + delta + 12) % 12;
  var y = (calEl._calYear  || new Date().getFullYear()) + (delta > 0 && (calEl._calMonth || 0) === 11 ? 1 : delta < 0 && (calEl._calMonth || 0) === 0 ? -1 : 0);
  calEl._calMonth = m;
  calEl._calYear  = y;
  loadAthleteCalendar(athleteId);
}

function showCalendarEventDetail(ev) {
  // Build a modal overlay instead of alert()
  var existing = document.getElementById("cal-event-modal");
  if (existing) existing.remove();

  var c      = brandColor(ev.brand);
  var date   = (ev.event_date || ev.due_date) ? new Date((ev.event_date || ev.due_date)).toLocaleDateString("en-US",{month:"long",day:"numeric",year:"numeric"}) : "No date";
  var status = ev.status || "pending";
  var done   = status === "done" || status === "completed";
  var recStr = ev.recurrence_instance ? "<span style='color:var(--muted);font-size:10px'>↻ Recurring</span>" : "";
  var confStr = ev.ai_confidence_score
    ? "<span style='font-size:10px;color:" + (ev.ai_confidence_score >= 70 ? "#4ade80" : "#f59e0b") + "'>" +
      "AI confidence: " + ev.ai_confidence_score + "%</span>"
    : "";

  var overlay = document.createElement("div");
  overlay.id = "cal-event-modal";
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.65);z-index:9999;display:flex;align-items:center;justify-content:center;";
  overlay.onclick = function(e) { if (e.target === overlay) overlay.remove(); };
  overlay.innerHTML =
    "<div style='background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:24px;max-width:380px;width:90%;box-shadow:0 20px 60px rgba(0,0,0,.5)'>" +
      "<div style='display:flex;align-items:flex-start;justify-content:space-between;margin-bottom:14px'>" +
        "<div style='flex:1'>" +
          "<div style='width:10px;height:10px;border-radius:50%;background:" + c + ";margin-bottom:8px'></div>" +
          "<div style='font-size:13px;font-weight:700;color:var(--text);line-height:1.4'>" + (ev.title || ev.deliverable_description || "Deliverable") + "</div>" +
        "</div>" +
        "<button onclick='document.getElementById(\"cal-event-modal\").remove()' style='background:transparent;border:none;color:var(--muted);font-size:18px;cursor:pointer;padding:0 0 0 12px'>✕</button>" +
      "</div>" +
      "<div style='display:grid;gap:8px;font-size:11px'>" +
        "<div style='display:flex;justify-content:space-between'><span style='color:var(--muted)'>Brand</span><span style='color:" + c + ";font-weight:700'>" + (ev.brand || "—") + "</span></div>" +
        "<div style='display:flex;justify-content:space-between'><span style='color:var(--muted)'>Due</span><span style='color:var(--text)'>" + date + "</span></div>" +
        "<div style='display:flex;justify-content:space-between'><span style='color:var(--muted)'>Status</span>" +
          "<span style='color:" + (done ? "#4ade80" : "#f59e0b") + ";font-weight:700;text-transform:capitalize'>" + status + "</span></div>" +
        (recStr ? "<div>" + recStr + "</div>" : "") +
        (confStr ? "<div>" + confStr + "</div>" : "") +
      "</div>" +
      "<div style='margin-top:16px;display:flex;gap:8px'>" +
        "<button onclick='_markCalEventDone(" + JSON.stringify(ev) + ")' style='flex:1;padding:8px;border-radius:6px;border:1px solid " + (done ? "var(--border)" : "#4ade80") + ";background:" + (done ? "transparent" : "rgba(74,222,128,.12)") + ";color:" + (done ? "var(--muted)" : "#4ade80") + ";font-size:11px;cursor:pointer;font-weight:700'>" +
          (done ? "Mark Pending" : "Mark Done") +
        "</button>" +
        "<button onclick='document.getElementById(\"cal-event-modal\").remove()' style='padding:8px 16px;border-radius:6px;border:1px solid var(--border);background:transparent;color:var(--muted);font-size:11px;cursor:pointer'>Close</button>" +
      "</div>" +
    "</div>";
  document.body.appendChild(overlay);
}

async function _markCalEventDone(ev) {
  var newStatus = (ev.status === "done" || ev.status === "completed") ? "pending" : "done";
  var athleteId = ev.athlete_id;
  if (!athleteId) { document.getElementById("cal-event-modal")?.remove(); return; }
  try {
    var API_BASE = window.API_BASE || "";
    await fetch(API_BASE + "/api/athletes/" + athleteId + "/calendar/" + ev.id, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: newStatus }),
    });
    document.getElementById("cal-event-modal")?.remove();
    await loadAthleteCalendar(athleteId);
  } catch (e) { console.error("Mark done error:", e); }
}

// Legacy alias from undated list click handler
function showDeliverableDetail(d) {
  showCalendarEventDetail(d);
}

async function toggleCalendarEventDone(eventId, athleteId, currentStatus) {
  var newStatus = (currentStatus === "done") ? "pending" : "done";
  try {
    var API_BASE = window.API_BASE || "";
    await fetch(API_BASE + "/api/athletes/" + athleteId + "/calendar/" + eventId, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: newStatus }),
    });
    await loadAthleteCalendar(athleteId);
  } catch (e) { console.error("Toggle error:", e); }
}

// Legacy alias from inline button handlers
async function toggleDeliverableDone(deliverableId, athleteId, currentStatus) {
  await toggleCalendarEventDone(deliverableId, athleteId, currentStatus);
}
