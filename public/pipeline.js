// NILDash Pipeline — drag and drop kanban
(function() {
  // Inbound: inquiries from public media kits land here, first column
  // ── ONLY BUSINESSES THAT WROTE BACK (Dec 17 2026) ────────────────────────
  // JohnMark: 200 pitches for one agent made 200 cards, and the real deals were
  // buried. The board now holds conversations only: Inbound (a business wrote
  // in), Negotiating (they replied), Closing and Signed. A pitch still waiting
  // for an answer is one line above the board that opens into a list, and a
  // pitch with no answer after two weeks (the pitch and both follow-ups) moves
  // to its own "No reply" list. Nothing is deleted.
  var STAGES = ['Inbound','Negotiating','Closing','Closed'];
  var WAITING = { 'Prospecting': 1, 'Outreach Sent': 1 };
  var LABEL = { 'Closed': 'Signed' };
  var NO_REPLY_DAYS = 14;
  var athleteFilter = '';
  var lastAll = [], lastBoard = null, waitOpen = false, noReplyOpen = false;
  function lbl(st) { return LABEL[st] || st; }
  function ageDays(d) { var t = new Date(d.updatedAt || d.createdAt || 0).getTime(); return t ? (Date.now() - t) / 86400000 : 0; }
  function fmtDay(d) { var t = d.updatedAt || d.createdAt; return t ? new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : ''; }
  function urlFor(id) {
    var base = window.API_BASE || '';
    return String(id).indexOf('manual:') === 0 ? base + '/api/deals/' + encodeURIComponent(String(id).slice(7)) : base + '/api/agent/pipeline/' + encodeURIComponent(id);
  }
  function waitingRow(d) {
    return '<div class="nil-wait-row" style="display:grid;grid-template-columns:1.4fr 1fr 0.7fr auto;gap:12px;align-items:center;padding:10px 14px;border-top:1px solid var(--border);font-size:13px">'
      + '<div style="color:var(--text);font-weight:600">' + _e(d.brand || 'Unknown') + (d.contactName ? '<div style="font-size:11px;color:var(--muted);font-weight:400">' + _e(d.contactName) + '</div>' : '') + '</div>'
      + '<div style="color:var(--muted)">' + _e(d.athleteName || '') + '</div>'
      + '<div style="color:var(--muted)">' + _e(fmtDay(d)) + '</div>'
      + '<button onclick="NILPipeline.updateStage(\'' + _e(d.id) + '\',\'' + _e(d.athleteId) + '\',\'Negotiating\')" style="font-size:11px;padding:4px 10px;border-radius:8px;background:transparent;color:var(--accent);border:1px solid rgba(200,241,53,0.35);cursor:pointer;white-space:nowrap">They replied</button>'
      + '</div>';
  }
  function waitingHtml(waiting) {
    var fresh = waiting.filter(function (d) { return ageDays(d) < NO_REPLY_DAYS; });
    var cold = waiting.filter(function (d) { return ageDays(d) >= NO_REPLY_DAYS; });
    var sortBy = function (a, b) { return String(a.athleteName || '').localeCompare(String(b.athleteName || '')) || String(a.brand || '').localeCompare(String(b.brand || '')); };
    fresh.sort(sortBy); cold.sort(sortBy);
    var head = function (open, fn, title, n, sub) {
      return '<button onclick="NILPipeline.' + fn + '()" style="width:100%;display:flex;justify-content:space-between;align-items:center;gap:12px;padding:14px 16px;background:transparent;border:none;color:var(--text);cursor:pointer;text-align:left;font-family:inherit">'
        + '<span><span style="font-size:15px;font-weight:700">' + n + '</span> <span style="font-size:14px">' + title + '</span>'
        + (sub ? '<span style="display:block;font-size:12px;color:var(--muted);margin-top:2px">' + sub + '</span>' : '') + '</span>'
        + '<span style="font-size:12px;color:var(--accent);font-weight:700">' + (open ? 'Hide' : 'Show list') + '</span></button>';
    };
    var box = 'background:var(--surface);border:1px solid var(--border);border-radius:var(--r);margin-bottom:12px;overflow:hidden';
    var cols = '<div style="display:grid;grid-template-columns:1.4fr 1fr 0.7fr auto;gap:12px;padding:8px 14px;font-size:10px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:var(--muted);border-top:1px solid var(--border)"><div>Business</div><div>Athlete</div><div>Pitched</div><div></div></div>';
    var out = '<div style="' + box + '">' + head(waitOpen, 'toggleWaiting', fresh.length === 1 ? 'business pitched, waiting to hear back' : 'businesses pitched, waiting to hear back', fresh.length,
      'Follow-ups go out on their own. When one writes back, it moves onto the board below.')
      + (waitOpen && fresh.length ? cols + fresh.map(waitingRow).join('') : '') + '</div>';
    if (cold.length) out += '<div style="' + box + '">' + head(noReplyOpen, 'toggleNoReply', cold.length === 1 ? 'business with no reply' : 'businesses with no reply', cold.length,
      'No answer after the pitch and both follow-ups. Left alone; nothing more is sent.')
      + (noReplyOpen ? cols + cold.map(waitingRow).join('') : '') + '</div>';
    return out;
  }
  var BACK_TO = { 'Outreach Sent': 'Waiting for a reply' };
  function stageSelect(d, stage) {
    var opts = ['Outreach Sent'].concat(STAGES).map(function (st) {
      return '<option value="' + _e(st) + '"' + (st === stage ? ' selected' : '') + '>' + _e(BACK_TO[st] || lbl(st)) + '</option>';
    }).join('');
    return '<select aria-label="Stage" onchange="NILPipeline.updateStage(\'' + _e(d.id) + '\',\'' + _e(d.athleteId) + '\',this.value)" '
      + 'style="font-size:11px;padding:3px 6px;border-radius:6px;background:var(--surface);border:1px solid var(--border);color:var(--text);font-family:inherit">' + opts + '</select>';
  }
  // WHEN (Dec 22 2026, agent feedback): "filter by date, filter by athlete".
  var dateFilter = 0;
  var DATE_OPTS = [[0, 'Any time'], [7, 'Last 7 days'], [30, 'Last 30 days'], [90, 'Last 90 days']];
  function inDates(d) { return !dateFilter || ageDays(d) <= dateFilter; }
  function filtersRow(all) {
    var sel = 'font-size:13px;padding:7px 10px;border-radius:8px;background:var(--surface);border:1px solid var(--border);color:var(--text);font-family:inherit';
    var dates = '<select aria-label="Date" onchange="NILPipeline.setDate(this.value)" style="' + sel + '">'
      + DATE_OPTS.map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === dateFilter ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>';
    return '<div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin-bottom:10px">' + athleteSelect(all) + dates + '</div>';
  }
  function athleteSelect(all) {
    var names = {};
    all.forEach(function (d) { if (d.athleteId) names[d.athleteId] = d.athleteName || 'Athlete'; });
    var ids = Object.keys(names).sort(function (a, b) { return String(names[a]).localeCompare(String(names[b])); });
    if (ids.length < 2) return '';
    return '<select aria-label="Athlete" onchange="NILPipeline.setAthlete(this.value)" style="font-size:13px;padding:7px 10px;border-radius:8px;background:var(--surface);border:1px solid var(--border);color:var(--text);font-family:inherit">'
      + '<option value="">All athletes</option>' + ids.map(function (id) { return '<option value="' + _e(id) + '"' + (id === athleteFilter ? ' selected' : '') + '>' + _e(names[id]) + '</option>'; }).join('') + '</select>';
  }
  var STAGE_COLORS = {
    'Inbound': '#84CC16',
    'Prospecting': '#6b7280',
    'Outreach Sent': '#60a5fa',
    'Negotiating': '#C8F135',
    'Closing': '#4ade80',
    'Closed': '#a78bfa'
  };
  var draggedDeal = null;

  // ── THE DEAL'S STAGE AND NEXT STEP (CRM_ON, services/crm) ─────────────────
  // Drawn only when the server sent the words (window._crmVocab).
  function _e(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function crmLine(d) {
    var v = window._crmVocab;
    if (!v || !d || !d.crm || d.manualEntry) return '';
    var c = d.crm;
    var opts = '<option value="">None</option>' + (v.next || []).map(function (x) {
      return '<option value="' + _e(x.key) + '"' + (x.key === c.nextStep ? ' selected' : '') + '>' + _e(x.label) + '</option>';
    }).join('');
    return '<div style="font-size:10px;color:var(--muted);margin-bottom:6px">'
      + (c.stageLabel ? '<div>Stage: <span style="color:var(--text)">' + _e(c.stageLabel) + '</span></div>' : '')
      + (c.declineLabel ? '<div>Declined: ' + _e(c.declineLabel) + '</div>' : '')
      + '<label>Next step: <select onchange="NILPipeline.setNext(' + Number(c.dealId) + ', this)" style="font-size:10px;padding:2px 4px;border-radius:4px;background:var(--surface);border:1px solid var(--border);color:var(--text)">' + opts + '</select></label>'
      + '</div>';
  }

  window.NILPipeline = {
    setNext: function (dealId, sel) {
      if (typeof crmSetNext !== 'function') return;
      crmSetNext({ dealId: dealId }, sel.value, function () { if (typeof loadPipeline === 'function') loadPipeline(); });
    },
    // Split the deals: conversations on the board, pitches still waiting above it.
    split: function (allDeals) {
      var board = [], waiting = [];
      (allDeals || []).forEach(function (d) { (WAITING[d.stage] ? waiting : board).push(d); });
      return { board: board, waiting: waiting };
    },
    setAthlete: function (id) { athleteFilter = id || ''; NILPipeline.render(lastAll, lastBoard); },
    setDate: function (n) { dateFilter = parseInt(n, 10) || 0; NILPipeline.render(lastAll, lastBoard); },
    toggleWaiting: function () { waitOpen = !waitOpen; NILPipeline.render(lastAll, lastBoard); },
    toggleNoReply: function () { noReplyOpen = !noReplyOpen; NILPipeline.render(lastAll, lastBoard); },
    render: function(everyDeal, board) {
      if (!board) return;
      lastAll = everyDeal || []; lastBoard = board;
      var shown = (athleteFilter ? lastAll.filter(function (d) { return d.athleteId === athleteFilter; }) : lastAll).filter(inDates);
      var parts = NILPipeline.split(shown);
      var allDeals = parts.board;
      var top = document.getElementById('pipeWaiting');
      if (!top) { top = document.createElement('div'); top.id = 'pipeWaiting'; board.parentNode.insertBefore(top, board); }
      top.innerHTML = filtersRow(lastAll) + waitingHtml(parts.waiting);
      var stagesShown = STAGES.filter(function (st) { return st !== 'Inbound' || allDeals.some(function (d) { return d.stage === 'Inbound'; }); });
      board.style.cssText = 'display:grid;grid-template-columns:repeat(' + stagesShown.length + ',1fr);gap:12px;align-items:stretch';
      if (!allDeals.length) {
        board.style.cssText = 'display:block';
        board.innerHTML = '<div style="background:var(--surface);border:1px dashed var(--border);border-radius:var(--r);padding:28px;text-align:center;color:var(--muted);font-size:14px">No replies yet. When a business writes back, it shows up here as a deal.</div>';
        return;
      }

      board.innerHTML = stagesShown.map(function(stage) {
        var stageDeals = allDeals.filter(function(d) { return d.stage === stage; });
        var color = STAGE_COLORS[stage] || '#6b7280';
        var minH = stageDeals.length > 0 ? '300px' : '80px';
        var colHtml = '<div class="nil-pipe-col" data-stage="' + stage + '" ' +
          'style="background:var(--surface);border:1px solid var(--border);border-radius:var(--r);min-height:' + minH + ';' +
          'transition:background 0.15s" ' +
          'ondragover="NILPipeline.onDragOver(event)" ' +
          'ondrop="NILPipeline.onDrop(event)" ' +
          'ondragleave="NILPipeline.onDragLeave(event)">' +
          '<div style="padding:12px 14px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center">' +
            '<div style="display:flex;align-items:center;gap:6px">' +
              '<span style="width:8px;height:8px;border-radius:50%;background:' + color + ';display:inline-block"></span>' +
              '<span style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:var(--muted)">' + lbl(stage) + '</span>' +
            '</div>' +
            '<div style="text-align:right">' +
              '<div style="font-size:11px;font-weight:700;color:var(--text)">' + stageDeals.length + '</div>' +

            '</div>' +
          '</div>' +
          '<div style="padding:8px;display:flex;flex-direction:column;gap:8px">';

        stageDeals.forEach(function(d) {
          colHtml += '<div class="nil-pipe-card" draggable="true" data-deal-id="' + d.id + '" data-athlete-id="' + d.athleteId + '" data-stage="' + stage + '" ' +
            'ondragstart="NILPipeline.onDragStart(event)" ' +
            'ondragend="NILPipeline.onDragEnd(event)" ' +
            'style="background:var(--surface2);border:1px solid var(--border);border-radius:var(--r-sm);padding:14px;cursor:grab;transition:opacity 0.15s;user-select:none">' +
            '<div style="display:flex;align-items:center;gap:6px;margin-bottom:2px">' +
              '<div style="font-size:12px;font-weight:600;color:var(--text)">' + (d.brand||'Unknown') + '</div>' +
              (d.dealType ? '<span style="font-size:9px;padding:1px 5px;border-radius:3px;background:rgba(255,255,255,0.06);color:var(--muted)">' + (d.dealType||'').replace('-',' ') + '</span>' : '') +
            '</div>' +
            '<div style="font-size:11px;color:var(--muted);margin-bottom:4px">' + (d.athleteName||'') + '</div>' +

            (d.notes ? '<div style="font-size:10px;color:var(--muted);margin-bottom:6px;font-style:italic;opacity:0.7">' + (d.notes.length > 50 ? d.notes.substring(0,50)+'…' : d.notes) + '</div>' : '') +
            crmLine(d) +
            '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">' +
              // No dollar figure (Dec 17 2026, JohnMark: "we don't deal with dollar
              // amounts"): when this business was last talked to instead.
              '<div><div style="font-size:9px;text-transform:uppercase;letter-spacing:0.08em;color:var(--muted)">Last contact</div><div style="font-size:15px;font-weight:700;color:var(--accent)">' + (fmtDay(d) || '—') + '</div></div>' +
              '<span style="font-size:9px;padding:2px 6px;border-radius:3px;background:' + color + '20;color:' + color + ';font-weight:700">' + lbl(stage) + '</span>' +
            '</div>' +
            '<div style="display:flex;justify-content:space-between;align-items:center">' +
              // ANY STAGE, EITHER WAY (Dec 22 2026). The card only offered the
              // next stage, so a deal moved to Signed by mistake could not be
              // put back (agent feedback). The server already allows a hand move
              // backward; the card now offers every stage.
              stageSelect(d, stage) +
              // ── THE DEAL IS SIGNED ────────────────────────────────────────
              // The same one-tap log as My Brands and a sent pitch: it asks
              // the two optional questions and moves the card to Closed
              // through services/dealLog, so the deal is RECORDED rather than
              // only dragged. A card already in Closed does not offer it again.
              (stage !== 'Closed' && typeof dealSignedOpen === 'function' ?
                '<button onclick="dealSignedOpen(\'' + String(d.athleteId || '').replace(/'/g, "\\'") + '\',\'' + String(d.brand || '').replace(/'/g, "\\'") + '\')" ' +
                'style="font-size:10px;padding:2px 8px;border-radius:6px;background:transparent;color:var(--muted);border:1px dashed var(--border);cursor:pointer">Mark deal signed</button>' : '') +
              '<button onclick="NILPipeline.deleteCard(\'' + d.id + '\',\'' + d.athleteId + '\')" ' +
              'style="font-size:11px;color:#ef4444;background:transparent;border:none;cursor:pointer;padding:0">✕</button>' +
            '</div>' +
          '</div>';
        });

        colHtml += '</div></div>';
        return colHtml;
      }).join('');
    },

    onDragStart: function(e) {
      var card = e.target.closest('.nil-pipe-card') || e.target;
      draggedDeal = {
        id: card.dataset.dealId,
        athleteId: card.dataset.athleteId,
        stage: card.dataset.stage
      };
      card.style.opacity = '0.4';
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', card.dataset.dealId);
    },

    onDragEnd: function(e) {
      var card = e.target.closest('.nil-pipe-card') || e.target;
      card.style.opacity = '1';
      document.querySelectorAll('.nil-pipe-col').forEach(function(col) {
        col.style.background = '';
        col.style.border = '1px solid var(--border)';
      });
    },

    onDragOver: function(e) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      var col = e.currentTarget;
      col.style.background = 'rgba(200,241,53,0.05)';
      col.style.border = '1px solid rgba(200,241,53,0.3)';
    },

    onDragLeave: function(e) {
      var col = e.currentTarget;
      col.style.background = '';
      col.style.border = '1px solid var(--border)';
    },

    onDrop: async function(e) {
      e.preventDefault();
      var col = e.currentTarget;
      var newStage = col.dataset.stage;
      col.style.background = '';
      col.style.border = '1px solid var(--border)';
      if (!draggedDeal || draggedDeal.stage === newStage) return;

      // Optimistic UI: move the card into the target column immediately
      var card = document.querySelector('[data-deal-id="' + draggedDeal.id + '"]');
      var targetCards = col.querySelector('[style*="flex-direction:column"]') ||
                        col.querySelector('div:last-child');
      if (card && targetCards) {
        card.dataset.stage = newStage;
        card.style.opacity = '0.6';
        targetCards.appendChild(card);
        setTimeout(function(){ if(card) card.style.opacity = '1'; }, 300);
      }

      var snapshot = {id: draggedDeal.id, athleteId: draggedDeal.athleteId};
      draggedDeal = null;

      // Server patch + silent background reload
      NILPipeline.updateStage(snapshot.id, snapshot.athleteId, newStage);
    },

    moveNext: async function(dealId, athleteId, currentStage) {
      var idx = STAGES.indexOf(currentStage);
      var nextStage = STAGES[idx + 1];
      if (!nextStage) return;
      await NILPipeline.updateStage(dealId, athleteId, nextStage);
    },

    updateStage: async function(dealId, athleteId, newStage) {
      try {
        var base = window.API_BASE || '';
        var r = await fetch(urlFor(dealId), {
          method: 'PATCH', credentials: 'include',
          headers: {'Content-Type':'application/json'},
          body: JSON.stringify({stage: newStage})
        });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        if (typeof showToast === 'function') showToast('Moved to ' + lbl(newStage));
        if (typeof loadKPIs === 'function') loadKPIs();
        // Reload pipeline in background after short delay — don't block UI
        if (typeof loadPipeline === 'function') setTimeout(loadPipeline, 400);
        if (newStage === 'Closed') {
          if (typeof renderCommission === 'function') setTimeout(renderCommission, 300);
          // Reload analytics if it's the current view
          var analyticsBody = document.getElementById('analytics-body');
          if (analyticsBody && analyticsBody.offsetParent !== null && typeof loadAnalytics === 'function') {
            setTimeout(loadAnalytics, 500);
          }
        }
      } catch(e) {
        if (typeof showToast === 'function') showToast('Error moving deal');
      }
    },

    deleteCard: async function(dealId, athleteId) {
      if (!confirm('Delete this deal?')) return;
      try {
        // THE RIGHT TABLE (Dec 22 2026). Every card was deleted through
        // /api/deals/:id, which only knows hand-logged deals, and without a
        // manual: prefix stripped: an agent pressed the X on a deal, saw
        // "Deal deleted", and it was still there after a refresh.
        var r = await fetch(urlFor(dealId), { method: 'DELETE', credentials: 'include' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        lastAll = lastAll.filter(function (d) { return String(d.id) !== String(dealId); });
        if (typeof showToast === 'function') showToast('Deal deleted');
        if (typeof loadKPIs === 'function') loadKPIs();
        if (typeof loadPipeline === 'function') loadPipeline();
      } catch(e) {
        if (typeof showToast === 'function') showToast('Error deleting deal');
      }
    }
  };
})();
