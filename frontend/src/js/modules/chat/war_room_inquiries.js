    // =========================================================================
    // BL-WAR-15: Operator Inquiries Deck & Quick-Decision Matrix
    // =========================================================================
    let activeRoomInquiries = [];
    let inquiriesTrayCollapsed = false;

    function _escapeInqHtml(str) {
      if (!str) return '';
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    }

    async function fetchRoomInquiries(roomId = activeWarRoomId) {
      const targetRoom = roomId || activeWarRoomId || 'general';
      try {
        const res = await fetch(`/api/war-room/inquiries?room_id=${encodeURIComponent(targetRoom)}`);
        if (!res.ok) return;
        const data = await res.json();
        activeRoomInquiries = data.inquiries || [];
        renderInquiriesDeck();
      } catch (e) {
        console.warn('Failed to fetch room inquiries:', e);
      }
    }

    function renderInquiriesDeck() {
      const deck = document.getElementById('warroom-inquiries-deck');
      const headerText = document.getElementById('warroom-inquiries-header');
      const body = document.getElementById('warroom-inquiries-body');
      if (!deck || !body) return;

      if (!activeRoomInquiries || activeRoomInquiries.length === 0) {
        deck.classList.add('hidden');
        return;
      }

      deck.classList.remove('hidden');
      const count = activeRoomInquiries.length;
      if (headerText) {
        headerText.innerText = `🔔 ${count} Decision${count > 1 ? 's' : ''} Pending from Agent${count > 1 ? 's' : ''}`;
      }

      body.innerHTML = '';
      activeRoomInquiries.forEach(inq => {
        const card = document.createElement('div');
        const color = inq.color || '#38bdf8';
        const st = String(inq.status || '').toLowerCase();
        const isErrStatus = (st === 'timeout' || st === 'failed');
        const isBranchProposal = Boolean(inq.branch_proposal) || st === 'branch_proposal';
        const borderCls = isErrStatus
          ? 'border-rose-700/80 bg-rose-950/25'
          : (isBranchProposal
              ? 'border-cyan-600/60 bg-cyan-950/20'
              : (st === 'completed' ? 'border-emerald-700/70 bg-slate-950/85' : 'border-slate-800 bg-slate-950/80'));
        card.className = `p-2 rounded-lg border ${borderCls} flex flex-col gap-1.5 transition`;

        let statusBadgeHtml = '<span class="text-[9px] px-1.5 py-0.2 rounded bg-amber-950/90 text-amber-300 border border-amber-600/70 font-mono font-bold">❓ INPUT NEEDED</span>';
        if (isBranchProposal) {
          statusBadgeHtml = '<span class="text-[9px] px-1.5 py-0.2 rounded bg-cyan-950/90 text-cyan-300 border border-cyan-500/70 font-mono font-bold">🌿 BRANCH PROPOSAL</span>';
        } else if (st === 'timeout') {
          statusBadgeHtml = '<span class="text-[9px] px-1.5 py-0.2 rounded bg-rose-950 text-rose-200 border border-rose-500/80 font-mono font-bold">⏱️ TIMED OUT</span>';
        } else if (st === 'failed') {
          statusBadgeHtml = '<span class="text-[9px] px-1.5 py-0.2 rounded bg-rose-950 text-rose-200 border border-rose-500/80 font-mono font-bold">❌ TASK FAILED</span>';
        } else if (st === 'completed_with_blockers') {
          statusBadgeHtml = '<span class="text-[9px] px-1.5 py-0.2 rounded bg-amber-950 text-amber-200 border border-amber-500/80 font-mono font-bold">⚠️ BLOCKERS</span>';
        } else if (st === 'completed') {
          statusBadgeHtml = '<span class="text-[9px] px-1.5 py-0.2 rounded bg-emerald-950 text-emerald-200 border border-emerald-600/80 font-mono font-bold">✅ COMPLETED</span>';
        }

        // Header line: Agent badge, status badge, date+time, dismiss button
        const timeStr = inq.timestamp
          ? ((typeof window.formatNexusDateTime === 'function')
              ? window.formatNexusDateTime(inq.timestamp, false)
              : new Date(inq.timestamp * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))
          : '';
        const chipsHtml = (inq.chips || []).map((chip, idx) => {
          const isObj = chip && typeof chip === 'object';
          const lbl = _escapeInqHtml(isObj ? (chip.label || chip.prompt || 'Action') : String(chip));
          const promptPreview = _escapeInqHtml(isObj ? (chip.prompt || chip.label || '') : String(chip));
          const safeInqId = String(inq.id || '').replace(/'/g, "\\'");
          const safeAg = String(inq.agent || '').replace(/'/g, "\\'");
          return `
          <button type="button" onclick="selectInquiryQuickChip('${safeInqId}', '${safeAg}', ${idx})"
                  title="Click to insert: @${_escapeInqHtml(inq.agent)} ${promptPreview}"
                  class="px-2 py-0.5 rounded bg-amber-950/80 hover:bg-amber-900 border border-amber-600/70 text-amber-200 text-[10px] font-mono font-medium transition cursor-pointer flex items-center gap-1">
            <span>⚡ ${lbl}</span>
          </button>
        `;
        }).join('');

        // BL-EVO-21: Render dedicated next step callout block if declared
        const nextStepHtml = inq.next_step ? `
          <div class="pl-3.5 pt-0.5">
            <div class="px-2 py-1.5 rounded bg-amber-500/10 border border-amber-500/30 flex items-start gap-1.5 text-[11px] font-mono">
              <span class="text-amber-400 font-bold shrink-0">👉 Proposed Next Step:</span>
              <span class="text-amber-200 font-medium select-text">${_escapeInqHtml(inq.next_step)}</span>
            </div>
          </div>
        ` : '';

        // BL-WAR-62: Dedicated 1-click Agent Branch Proposal approval block
        let branchProposalHtml = '';
        if (inq.branch_proposal && inq.branch_proposal.name) {
          const bp = inq.branch_proposal;
          const safeInqId = String(inq.id || '').replace(/'/g, "\\'");
          const bpAgents = Array.isArray(bp.agents) && bp.agents.length > 0 ? bp.agents.join(', ') : 'Inherited from parent';
          branchProposalHtml = `
            <div class="pl-3.5 pt-0.5 space-y-1.5">
              <div class="px-2.5 py-1.5 rounded-lg bg-cyan-950/35 border border-cyan-500/35 text-[11px] font-mono space-y-0.5">
                <div class="flex items-center justify-between gap-2 flex-wrap">
                  <span class="text-cyan-300 font-bold">🌿 Sub-Room: <span class="text-white">${_escapeInqHtml(bp.name)}</span></span>
                  <span class="text-[10px] text-slate-400">Agents: ${_escapeInqHtml(bpAgents)}</span>
                </div>
                ${bp.topic ? `<div class="text-slate-300 text-[10.5px]">${_escapeInqHtml(bp.topic)}</div>` : ''}
              </div>
              <div class="flex flex-wrap items-center gap-1.5">
                <button type="button" onclick="approveInquiryBranchProposal('${safeInqId}', this)" class="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[10.5px] font-semibold font-sans transition cursor-pointer shadow-sm flex items-center gap-1">
                  <span>🌿</span><span>Approve &amp; Create Branch</span>
                </button>
                <button type="button" onclick="customizeInquiryBranchProposal('${safeInqId}')" class="px-2 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 hover:text-white text-[10.5px] font-mono transition cursor-pointer">
                  ✏️ Customize
                </button>
              </div>
            </div>
          `;
        }

        const qBorderCls = isErrStatus ? 'border-rose-500/70 text-rose-100' : (isBranchProposal ? 'border-cyan-500/50 text-cyan-100' : 'border-amber-500/50 text-amber-100');
        card.innerHTML = `
          <div class="flex items-center justify-between text-[11px]">
            <div class="flex items-center gap-1.5 min-w-0 flex-wrap">
              <span class="w-2 h-2 rounded-full" style="background: ${color}"></span>
              <strong class="font-bold text-slate-200">${_escapeInqHtml(inq.agent)}</strong>
              <span class="text-[9.5px] px-1 rounded bg-slate-800 text-slate-400 font-mono">${_escapeInqHtml((inq.engine || '').toUpperCase())}</span>
              ${statusBadgeHtml}
              <span class="text-[9px] text-slate-500 font-mono">${timeStr}</span>
            </div>
            <button type="button" onclick="resolveInquiry('${String(inq.id || '').replace(/'/g, "\\'")}', '${String(inq.agent || '').replace(/'/g, "\\'")}')" class="text-[10px] text-slate-500 hover:text-rose-400 cursor-pointer font-mono" title="Dismiss this inquiry">✕</button>
          </div>
          <p class="text-xs font-mono leading-relaxed pl-3.5 border-l-2 ${qBorderCls} select-text">${_escapeInqHtml(inq.question)}</p>
          ${nextStepHtml}
          ${branchProposalHtml}
          ${chipsHtml ? `<div class="flex flex-wrap gap-1.5 pt-0.5 pl-3.5">${chipsHtml}</div>` : ''}
        `;
        body.appendChild(card);
      });
    }

    function toggleInquiriesTray() {
      const body = document.getElementById('warroom-inquiries-body');
      const btn = document.getElementById('btn-toggle-inquiries');
      if (!body) return;
      inquiriesTrayCollapsed = !inquiriesTrayCollapsed;
      if (inquiriesTrayCollapsed) {
        body.classList.add('hidden');
        if (btn) btn.innerText = 'Expand';
      } else {
        body.classList.remove('hidden');
        if (btn) btn.innerText = 'Collapse';
      }
    }

    async function resolveInquiry(inquiryId, agentName) {
      try {
        await fetch('/api/war-room/inquiries/resolve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            room_id: activeWarRoomId || 'general',
            inquiry_id: inquiryId,
            agent: agentName
          })
        });
        activeRoomInquiries = activeRoomInquiries.filter(i => i.id !== inquiryId);
        renderInquiriesDeck();
      } catch (e) {
        console.warn('Failed to resolve inquiry:', e);
      }
    }

    async function resolveAllInquiries(e) {
      if (e && typeof e.stopPropagation === 'function') {
        e.stopPropagation();
      }
      // Optimistic UI clear immediately
      activeRoomInquiries = [];
      renderInquiriesDeck();
      try {
        await fetch('/api/war-room/inquiries/resolve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            room_id: activeWarRoomId || 'general',
            inquiry_id: 'all'
          })
        });
      } catch (e) {
        console.warn('Failed to resolve all inquiries:', e);
      }
    }
    window.resolveAllInquiries = resolveAllInquiries;
    window.resolveInquiry = resolveInquiry;
    window.renderInquiriesDeck = renderInquiriesDeck;
    window.toggleInquiriesTray = toggleInquiriesTray;
    window.fetchRoomInquiries = fetchRoomInquiries;

    window.approveInquiryBranchProposal = function(inquiryId, btnEl) {
      const inq = (activeRoomInquiries || []).find(i => i.id === inquiryId);
      if (!inq || !inq.branch_proposal) return;
      if (typeof approveProposedBranch === 'function') {
        approveProposedBranch(inq.branch_proposal, inq.id, inq.agent, btnEl);
      }
    };

    window.customizeInquiryBranchProposal = function(inquiryId) {
      const inq = (activeRoomInquiries || []).find(i => i.id === inquiryId);
      if (!inq || !inq.branch_proposal) return;
      if (typeof customizeProposedBranch === 'function') {
        customizeProposedBranch(inq.branch_proposal);
      }
    };

    function selectInquiryQuickChip(inquiryId, agentName, chipIdxOrText) {
      const input = document.getElementById('warroom-text-input');
      if (!input) return;
      const targetInq = (activeRoomInquiries || []).find(i => i.id === inquiryId);
      let actionText = '';

      if (targetInq && Array.isArray(targetInq.chips) && typeof chipIdxOrText === 'number') {
        const chipItem = targetInq.chips[chipIdxOrText];
        if (chipItem && typeof chipItem === 'object') {
          actionText = chipItem.prompt || chipItem.label || '';
        } else if (chipItem !== undefined) {
          actionText = String(chipItem);
        }
      } else {
        actionText = String(chipIdxOrText || '');
      }

      // Backwards-compatible expansion for legacy string chips
      if (targetInq && targetInq.next_step && actionText.startsWith('Approve:')) {
        actionText = `Approved: proceed with ${targetInq.next_step}`;
      } else if (actionText === 'Specify Next Step') {
        actionText = 'For the next step, please: ';
      } else if (actionText === 'Review Deliverables') {
        actionText = 'Summarize and verify the generated deliverables and key metrics.';
      } else if (actionText === 'Revise') {
        actionText = 'Please revise the output: ';
      } else if (actionText === 'Acknowledge') {
        actionText = 'Proceed as you proposed.';
      } else if (actionText === 'Clarify') {
        actionText = 'Please clarify what specific decision or input you need from me.';
      }

      const formatted = `@${agentName} ${actionText}`;
      input.value = input.value ? `${input.value.trim()} • ${formatted}` : formatted;
      input.focus();
      if (typeof autoResizeTextarea === 'function') {
        autoResizeTextarea(input);
      }
      // Auto-resolve inquiry once answered
      resolveInquiry(inquiryId, agentName);
    }


    function playOperatorMentionChime() {
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const now = ctx.currentTime;
        // Two-tone pleasant alert chime (E5 -> A5)
        [659.25, 880.0].forEach((freq, idx) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, now + idx * 0.14);
          gain.gain.setValueAtTime(0.08, now + idx * 0.14);
          gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.25);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + idx * 0.14);
          osc.stop(now + idx * 0.14 + 0.26);
        });
      } catch (e) {}
    }

    // BL-WAR-13: Shared War Room Sandbox Storage & Lifecycle Management
    const _sandboxStatsInFlight = new Map();
    const _sandboxStatsMemo = new Map();
    const _sandboxActiveAborts = new Set();

    window.abortBackgroundWarRoomSandboxPolls = function() {
      _sandboxActiveAborts.forEach((ctrl) => {
        try { ctrl.abort(); } catch (_) {}
      });
      _sandboxActiveAborts.clear();
      _sandboxStatsInFlight.clear();
    };

    async function _fetchWarRoomSandboxStatsDedup(roomId, opts = {}) {
      const targetRoom = roomId || activeWarRoomId || 'general';
      const force = Boolean(opts && opts.force);
      const now = Date.now();
      if (!force) {
        const cached = _sandboxStatsMemo.get(targetRoom);
        if (cached && (now - cached.ts) < 5000) return cached.data;
        if (_sandboxStatsInFlight.has(targetRoom)) return _sandboxStatsInFlight.get(targetRoom);
      }

      const ctrl = new AbortController();
      _sandboxActiveAborts.add(ctrl);
      const p = (async () => {
        try {
          const res = await fetch(`/api/war-room/sandbox/stats?room_id=${encodeURIComponent(targetRoom)}`, { signal: ctrl.signal });
          if (!res.ok) return null;
          const data = await res.json();
          _sandboxStatsMemo.set(targetRoom, { ts: Date.now(), data });
          return data;
        } catch (e) {
          if (e && e.name === 'AbortError') return null;
          throw e;
        } finally {
          _sandboxActiveAborts.delete(ctrl);
          if (_sandboxStatsInFlight.get(targetRoom) === p) {
            _sandboxStatsInFlight.delete(targetRoom);
          }
        }
      })();
      _sandboxStatsInFlight.set(targetRoom, p);
      return p;
    }

    function _applyWarRoomSandboxStatsToHeader(data) {
      if (!data) return;
      warRoomTotalStorageMb = data.total_mb || 0;
      const pill = document.getElementById('warroom-storage-pill');
      const quotaLabel = (data.quota_mb >= 1024) ? `${Math.round(data.quota_mb / 1024)} GB` : `${data.quota_mb} MB`;
      if (pill) {
        pill.innerText = `${data.total_mb} MB / ${quotaLabel}`;
        pill.title = `Shared Sandbox: ${data.sandbox_path}\n• Deliverables: ${data.deliverables_mb} MB (${data.deliverables_count} files)\n• Scratch: ${data.scratch_mb} MB (${data.scratch_count} files)\nClick to inspect or archive room.`;
      }
      const sidecarBtn = document.getElementById('btn-warroom-files-sidecar');
      if (sidecarBtn) {
        if (data.approaching_quota || data.quota_exceeded) {
          sidecarBtn.classList.add('border-amber-600', 'text-amber-200');
          sidecarBtn.classList.remove('border-sky-700/80', 'text-sky-300');
        } else {
          sidecarBtn.classList.remove('border-amber-600', 'text-amber-200');
          sidecarBtn.classList.add('border-sky-700/80', 'text-sky-300');
        }
      }
      if (typeof data.deliverables_count === 'number' && typeof data.scratch_count === 'number') {
        warRoomTotalDiskFiles = data.deliverables_count + data.scratch_count;
        const countBadge = document.getElementById('warroom-files-count-badge');
        if (countBadge) {
          const n = Number(warRoomTotalDiskFiles || 0);
          countBadge.innerText = n >= 100000 ? `${(n / 1000).toFixed(0)}k` : (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
        }
        if (sidecarBtn) {
          const sizeStr = warRoomTotalStorageMb > 0 ? ` (${warRoomTotalStorageMb.toFixed(1)} MB)` : '';
          sidecarBtn.title = `Toggle Live Deliverables & Sandbox File Explorer — ${warRoomTotalDiskFiles} total files on disk${sizeStr}`;
        }
      }
    }

    async function loadWarRoomSandboxStats(roomId = activeWarRoomId) {
      const targetRoom = roomId || activeWarRoomId || 'general';
      const pill = document.getElementById('warroom-storage-pill');
      if (!pill) return;
      try {
        const data = await _fetchWarRoomSandboxStatsDedup(targetRoom);
        if (data) _applyWarRoomSandboxStatsToHeader(data);
      } catch (e) {
        console.warn('Failed to load sandbox stats:', e);
      }
    }

    async function openWarRoomSandboxModal() {
      const modal = document.getElementById('modal-warroom-sandbox');
      if (!modal) return;
      const targetRoom = activeWarRoomId || 'general';

      modal.classList.remove('hidden');

      try {
        const data = await _fetchWarRoomSandboxStatsDedup(targetRoom, { force: true });
        if (data) {
          _applyWarRoomSandboxStatsToHeader(data);
          _populateWarRoomSandboxModalData(data);
        }
      } catch (e) {
        console.error('Failed to load modal sandbox stats:', e);
      }
    }

    function _populateWarRoomSandboxModalData(data) {
      if (!data) return;
      const pathEl = document.getElementById('sandbox-path-text');
      const totalEl = document.getElementById('sandbox-total-text');
      const delivEl = document.getElementById('sandbox-deliverables-text');
      const scratchEl = document.getElementById('sandbox-scratch-text');
      const barEl = document.getElementById('sandbox-usage-bar');
      const pctEl = document.getElementById('sandbox-usage-percent');
      const limitLbl = document.getElementById('sandbox-quota-limit-label');
      const defHint = document.getElementById('sandbox-default-path-hint');
      const assetsLbl = document.getElementById('sandbox-shared-assets-label');
      const edPill = document.getElementById('sandbox-settings-edition-pill');

      if (pathEl) pathEl.innerText = data.sandbox_path;
      if (totalEl) totalEl.innerText = `${data.total_mb} MB / ${data.quota_mb} MB`;
      if (delivEl) delivEl.innerText = `${data.deliverables_mb} MB (${data.deliverables_count} files)`;
      if (scratchEl) scratchEl.innerText = `${data.scratch_mb} MB (${data.scratch_count} files)`;
      if (barEl) barEl.style.width = `${Math.min(100, Math.max(2, data.usage_percent))}%`;
      if (pctEl) pctEl.innerText = `${data.usage_percent}% used`;
      if (limitLbl) {
        const gb = (data.quota_mb >= 1024) ? `${Math.round(data.quota_mb / 1024)} GB` : `${data.quota_mb} MB`;
        limitLbl.innerText = `${gb} room limit`;
      }
      if (defHint && data.default_sandbox_path) defHint.innerText = data.default_sandbox_path;
      if (assetsLbl && data.shared_assets_dir) assetsLbl.innerText = `Datasets: ${data.shared_assets_dir}`;

      const ed = data.edition_info || window.nexusEditionInfo || { edition: 'pro' };
      const isPro = ed.edition === 'pro';
      if (edPill) {
        edPill.innerText = isPro ? '✨ PRO' : 'OSS';
        edPill.className = isPro
          ? 'px-1.5 py-0.2 rounded text-[9px] font-bold bg-amber-950/90 text-amber-300 border border-amber-700/70'
          : 'px-1.5 py-0.2 rounded text-[9px] font-bold bg-slate-800 text-slate-300 border border-slate-700';
      }

      const cfg = data.settings || {};
      const customPathEl = document.getElementById('sandbox-cfg-custom-path');
      if (customPathEl) {
        customPathEl.value = cfg.custom_path || '';
        const sbDefault = (typeof window.getSandboxesBasePath === 'function' && window.getSandboxesBasePath()) ? `${window.getSandboxesBasePath()}/general` : 'sandboxes/general';
        customPathEl.placeholder = data.default_sandbox_path || sbDefault;
      }
      const quotaSel = document.getElementById('sandbox-cfg-quota-mb');
      if (quotaSel) {
        Array.from(quotaSel.options).forEach(opt => {
          if (opt.getAttribute('data-pro-tier') === 'true') {
            opt.disabled = !isPro;
          }
        });
        quotaSel.value = String(cfg.quota_mb || data.quota_mb || 2048);
      }
      const ttlSel = document.getElementById('sandbox-cfg-scratch-ttl');
      const ttlVal = cfg.scratch_ttl_days !== undefined ? cfg.scratch_ttl_days : 7;
      if (ttlSel) ttlSel.value = String(ttlVal);
      const pruneModeSel = document.getElementById('sandbox-cfg-scratch-prune-mode');
      const pruneModeVal = cfg.scratch_prune_mode || 'accessed';
      if (pruneModeSel) pruneModeSel.value = pruneModeVal;
      const pruneHintEl = document.getElementById('sandbox-scratch-prune-hint');
      if (pruneHintEl) {
        if (Number(ttlVal) <= 0) {
          pruneHintEl.innerText = 'Raw scraping dumps, logs. Auto-pruning disabled.';
        } else {
          const basis = pruneModeVal === 'modified' ? 'unmodified' : 'unread/unaccessed';
          pruneHintEl.innerText = `Raw scraping dumps, logs. Auto-pruned when ${basis} for ${ttlVal} days.`;
        }
      }
      const modeSel = document.getElementById('sandbox-cfg-access-mode');
      if (modeSel) modeSel.value = cfg.access_mode || 'multi_engine_rw';
    }

    async function saveActiveWarRoomSandboxSettings() {
      const targetRoom = activeWarRoomId || 'general';
      const msgEl = document.getElementById('sandbox-cfg-status-msg');
      const setStatus = (txt, ok) => {
        if (!msgEl) return;
        msgEl.innerText = txt;
        msgEl.className = 'text-[10px] truncate ' + (ok === true ? 'text-emerald-400' : ok === false ? 'text-rose-400' : 'text-slate-400');
      };
      setStatus('Saving workspace settings…');
      try {
        const res = await fetch('/api/war-room/sandbox/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            room_id: targetRoom,
            custom_path: (document.getElementById('sandbox-cfg-custom-path')?.value || '').trim(),
            quota_mb: parseInt(document.getElementById('sandbox-cfg-quota-mb')?.value || '2048', 10),
            scratch_ttl_days: parseInt(document.getElementById('sandbox-cfg-scratch-ttl')?.value || '7', 10),
            scratch_prune_mode: document.getElementById('sandbox-cfg-scratch-prune-mode')?.value || 'accessed',
            access_mode: document.getElementById('sandbox-cfg-access-mode')?.value || 'multi_engine_rw',
            migrate_existing: true
          })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
        if (data.stats) _populateWarRoomSandboxModalData(data.stats);
        loadWarRoomSandboxStats(targetRoom);
        setStatus(`Saved ✓${data.migrated ? ' (files migrated)' : ''}`, true);
      } catch (e) {
        setStatus(e.message || 'Save failed', false);
      }
    }

    async function repairActiveWarRoomSandboxPermissions() {
      const targetRoom = activeWarRoomId || 'general';
      const msgEl = document.getElementById('sandbox-cfg-status-msg');
      if (msgEl) {
        msgEl.innerText = 'Repairing multi-engine permissions…';
        msgEl.className = 'text-[10px] truncate text-slate-400';
      }
      try {
        const res = await fetch('/api/war-room/sandbox/repair-permissions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ room_id: targetRoom })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
        if (data.stats) _populateWarRoomSandboxModalData(data.stats);
        if (msgEl) {
          msgEl.innerText = `Permissions repaired ✓ (${data.dirs_fixed || 0} dirs, ${data.files_fixed || 0} files)`;
          msgEl.className = 'text-[10px] truncate text-emerald-400';
        }
      } catch (e) {
        if (msgEl) {
          msgEl.innerText = e.message || 'Permission repair failed';
          msgEl.className = 'text-[10px] truncate text-rose-400';
        }
      }
    }
    window.saveActiveWarRoomSandboxSettings = saveActiveWarRoomSandboxSettings;
    window.repairActiveWarRoomSandboxPermissions = repairActiveWarRoomSandboxPermissions;

    function closeWarRoomSandboxModal() {
      const modal = document.getElementById('modal-warroom-sandbox');
      if (modal) modal.classList.add('hidden');
    }

    async function archiveActiveWarRoomSandbox() {
      const targetRoom = activeWarRoomId || 'general';
      if (!confirm(`Archive and compress deliverables for ${targetRoom}? Scratch files will be auto-pruned.`)) return;
      try {
        const res = await fetch('/api/war-room/sandbox/archive', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ room_id: targetRoom })
        });
        const data = await res.json();
        if (res.ok) {
          alert(`✅ Room archive created: ${data.archive_file} (${data.size_mb} MB)`);
          loadWarRoomSandboxStats(targetRoom);
          closeWarRoomSandboxModal();
        } else {
          alert(`⚠️ Failed to archive: ${data.detail || 'Unknown error'}`);
        }
      } catch (e) {
        alert('Error archiving sandbox: ' + e);
      }
    }

    async function pruneWarRoomScratchFiles() {
      const targetRoom = activeWarRoomId || 'general';
      if (!confirm(`🧹 Prune Scratch Files for room '${targetRoom}'?\n\nThis will purge all temporary execution logs, scratch caches, and scrape dumps.\nAll deliverables (.pdf, .html, .csv) will remain safe.`)) return;
      try {
        const res = await fetch('/api/war-room/sandbox/prune-scratch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ room_id: targetRoom })
        });
        const data = await res.json();
        if (res.ok) {
          alert(`✅ Scratch pruned! Deleted ${data.deleted_files} temporary files (${data.freed_mb} MB freed).`);
          loadWarRoomSandboxStats(targetRoom);
          loadWarRoomSandboxFiles(targetRoom);
          if (typeof openWarRoomSandboxModal === 'function') {
            const modal = document.getElementById('modal-warroom-sandbox');
            if (modal && !modal.classList.contains('hidden')) {
              openWarRoomSandboxModal();
            }
          }
        } else {
          alert(`⚠️ Failed to prune scratch files: ${data.detail || 'Unknown error'}`);
        }
      } catch (e) {
        alert('Error pruning scratch files: ' + e);
      }
    }

    // ==============================================================
    // --- BL-UI-50 & BL-EVO-20: IN-ROOM LIVE DELIVERABLES & SANDBOX FILE EXPLORER ---
    // ==============================================================
    let warRoomFilesSidecarOpen = false;
    let warRoomFilesFullscreen = false;
    let warRoomFilesStandaloneWindow = false;
    let warRoomStandaloneRoomId = null;
    let warRoomFilesCategory = 'all'; // 'all' | 'deliverables' | 'scratch'

    function _getSandboxExplorerRoomId(explicitRoomId) {
      if (warRoomFilesStandaloneWindow && warRoomStandaloneRoomId) {
        return warRoomStandaloneRoomId;
      }
      return explicitRoomId || activeWarRoomId || 'general';
    }
    let warRoomFilesFolder = '';
    let warRoomFilesTreeVisible = true;
    let warRoomSandboxTreeData = null;
    const warRoomExpandedTreeKeys = new Set(['deliverables:', 'scratch:']);
    let warRoomFilesSearchQuery = '';
    let warRoomFilesSort = 'newest'; // 'newest' | 'largest' | 'name'
    let warRoomFilesExtFilter = 'all';
    let warRoomFilesSearchTimer = null;
    let warRoomCachedFiles = [];
    let warRoomTotalDiskFiles = 0;
    let warRoomTotalStorageMb = 0;

    const WARROOM_FILES_DOCKED_CLASSES = 'w-full sm:w-[440px] lg:w-[520px] flex flex-col bg-slate-950/95 border border-slate-800 rounded-xl shadow-xl overflow-hidden shrink-0 transition-all';
    const WARROOM_FILES_FULLSCREEN_CLASSES = 'fixed inset-2 sm:inset-4 md:inset-6 z-[70] flex flex-col bg-[#0d1117] border border-sky-700/80 rounded-2xl shadow-2xl overflow-hidden overscroll-contain';
    const WARROOM_FILES_STANDALONE_CLASSES = 'fixed inset-0 z-[70] flex flex-col bg-[#0d1117] overflow-hidden overscroll-contain';

    function fmtFileSize(bytes) {
      if (!bytes || bytes <= 0) return '0 B';
      const k = 1024;
      const sizes = ['B', 'KB', 'MB', 'GB'];
      const i = Math.floor(Math.log(bytes) / Math.log(k));
      return (bytes / Math.pow(k, i)).toFixed(i === 0 ? 0 : 1) + ' ' + sizes[i];
    }

    function fmtFileTime(mtimeSec) {
      if (!mtimeSec) return '';
      if (typeof window.formatNexusDateTime === 'function') {
        return window.formatNexusDateTime(mtimeSec, false);
      }
      const d = new Date(mtimeSec * 1000);
      const pad = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    function getFileIcon(ext) {
      const e = (ext || '').toLowerCase();
      if (['.pdf'].includes(e)) return '📕';
      if (['.pptx', '.ppt', '.key'].includes(e)) return '📊';
      if (['.docx', '.doc', '.odt'].includes(e)) return '📘';
      if (['.xlsx', '.xls', '.csv', '.tsv'].includes(e)) return '📈';
      if (['.py', '.sh', '.js', '.ts', '.html', '.css', '.json', '.sql'].includes(e)) return '💻';
      if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'].includes(e)) return '🖼️';
      if (['.zip', '.tar', '.gz', '.7z'].includes(e)) return '🗜️';
      if (['.md', '.txt', '.log'].includes(e)) return '📝';
      return '📄';
    }

    function updateWarRoomFilesFullscreenUI() {
      const sidecar = document.getElementById('warroom-files-sidecar');
      const backdrop = document.getElementById('warroom-files-fullscreen-backdrop');
      const middleStage = document.getElementById('warroom-middle-stage');
      const listEl = document.getElementById('warroom-files-list');
      const btnFs = document.getElementById('btn-warroom-files-fullscreen');
      const iconFs = document.getElementById('icon-warroom-files-fullscreen');
      const metaEl = document.getElementById('sidecar-fullscreen-meta');
      const controlsEl = document.getElementById('sidecar-fullscreen-controls');
      if (!sidecar) return;

      if (warRoomFilesFullscreen) {
        if (sidecar.parentElement !== document.body) {
          document.body.appendChild(sidecar);
        }
        const fsClasses = warRoomFilesStandaloneWindow ? WARROOM_FILES_STANDALONE_CLASSES : WARROOM_FILES_FULLSCREEN_CLASSES;
        sidecar.className = fsClasses + (warRoomFilesSidecarOpen ? '' : ' hidden');
        if (backdrop) {
          if (warRoomFilesStandaloneWindow) backdrop.classList.add('hidden');
          else backdrop.classList.remove('hidden');
        }
        if (listEl) {
          listEl.className = 'flex-1 overflow-y-auto p-3 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5 content-start custom-scrollbar font-mono text-xs select-text';
        }
        if (controlsEl) {
          controlsEl.classList.remove('hidden');
          controlsEl.classList.add('flex');
        }
        const treePane = document.getElementById('warroom-files-tree-pane');
        const breadcrumbEl = document.getElementById('warroom-files-breadcrumb');
        if (treePane) {
          if (warRoomFilesTreeVisible) {
            treePane.classList.remove('hidden');
            treePane.classList.add('flex');
          } else {
            treePane.classList.add('hidden');
            treePane.classList.remove('flex');
          }
        }
        if (breadcrumbEl) {
          breadcrumbEl.classList.remove('hidden');
          breadcrumbEl.classList.add('flex');
        }
        if (metaEl) {
          const storagePill = document.getElementById('warroom-storage-pill');
          const roomTag = _getSandboxExplorerRoomId();
          const storageTxt = storagePill ? storagePill.innerText.trim() : '';
          metaEl.innerText = storageTxt ? `${roomTag} • ${storageTxt}` : roomTag;
          metaEl.classList.remove('hidden');
        }
        if (btnFs) {
          btnFs.title = 'Dock Sandbox Explorer back to sidecar (Esc)';
          btnFs.setAttribute('aria-label', 'Dock Sandbox Explorer back to sidecar');
        }
        if (iconFs) {
          iconFs.innerHTML = '<path d="M10 6h3.5V2.5"></path><path d="M13.5 2.5L9.75 6.25"></path><path d="M6 10H2.5v3.5"></path><path d="M2.5 13.5l3.75-3.75"></path>';
        }
      } else {
        if (middleStage && sidecar.parentElement !== middleStage) {
          middleStage.appendChild(sidecar);
        }
        sidecar.className = WARROOM_FILES_DOCKED_CLASSES + (warRoomFilesSidecarOpen ? '' : ' hidden');
        if (backdrop) backdrop.classList.add('hidden');
        if (listEl) {
          listEl.className = 'flex-1 overflow-y-auto p-2 space-y-1.5 custom-scrollbar font-mono text-xs select-text';
        }
        if (controlsEl) {
          controlsEl.classList.add('hidden');
          controlsEl.classList.remove('flex');
        }
        const treePane = document.getElementById('warroom-files-tree-pane');
        const breadcrumbEl = document.getElementById('warroom-files-breadcrumb');
        if (treePane) {
          treePane.classList.add('hidden');
          treePane.classList.remove('flex');
        }
        if (breadcrumbEl) {
          breadcrumbEl.classList.add('hidden');
          breadcrumbEl.classList.remove('flex');
        }
        if (metaEl) metaEl.classList.add('hidden');
        if (btnFs) {
          btnFs.title = 'Pop out Sandbox Explorer fullscreen';
          btnFs.setAttribute('aria-label', 'Pop out Sandbox Explorer fullscreen');
        }
        if (iconFs) {
          iconFs.innerHTML = '<path d="M9.5 2.5h4v4"></path><path d="M13.5 2.5L8.75 7.25"></path><path d="M6.5 13.5h-4v-4"></path><path d="M2.5 13.5l4.75-4.75"></path>';
        }
      }
    }

    function toggleWarRoomFilesTreePane() {
      warRoomFilesTreeVisible = !warRoomFilesTreeVisible;
      updateWarRoomFilesFullscreenUI();
      if (warRoomFilesTreeVisible && !warRoomSandboxTreeData) {
        loadWarRoomSandboxTree(activeWarRoomId || 'general');
      }
    }

    function _escHtmlLite(str) {
      return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function _escJsSingle(str) {
      return String(str || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    }

    async function loadWarRoomSandboxTree(roomId = activeWarRoomId) {
      const targetRoom = _getSandboxExplorerRoomId(roomId);
      try {
        const res = await fetch(`/api/war-room/sandbox/tree?room_id=${encodeURIComponent(targetRoom)}`);
        if (!res.ok) return;
        warRoomSandboxTreeData = await res.json();
        renderWarRoomFilesTree();
        renderWarRoomFilesBreadcrumb();
      } catch (e) {
        console.error('Failed to load sandbox folder tree:', e);
      }
    }

    function toggleWarRoomTreeNode(cat, relPath, ev) {
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
      const key = `${cat}:${relPath || ''}`;
      if (warRoomExpandedTreeKeys.has(key)) {
        warRoomExpandedTreeKeys.delete(key);
      } else {
        warRoomExpandedTreeKeys.add(key);
      }
      renderWarRoomFilesTree();
    }

    function selectWarRoomTreeFolder(cat, relPath = '') {
      warRoomFilesCategory = cat || 'all';
      warRoomFilesFolder = (cat === 'all') ? '' : (relPath || '');
      if (cat && cat !== 'all') {
        warRoomExpandedTreeKeys.add(`${cat}:`);
        if (warRoomFilesFolder) {
          const parts = warRoomFilesFolder.split('/').filter(Boolean);
          let acc = '';
          parts.forEach(part => {
            acc = acc ? `${acc}/${part}` : part;
            warRoomExpandedTreeKeys.add(`${cat}:${acc}`);
          });
        }
      }
      ['all', 'deliv', 'scratch'].forEach(c => {
        const btn = document.getElementById(`btn-sidecar-cat-${c}`);
        if (!btn) return;
        const active = (c === 'all' && warRoomFilesCategory === 'all') || (c === 'deliv' && warRoomFilesCategory === 'deliverables') || (c === 'scratch' && warRoomFilesCategory === 'scratch');
        btn.className = active
          ? 'flex-1 py-1 px-1.5 rounded bg-sky-950 text-sky-300 border border-sky-700 font-bold text-center cursor-pointer'
          : 'flex-1 py-1 px-1.5 rounded bg-slate-900 text-slate-400 hover:text-slate-200 border border-slate-800 text-center cursor-pointer';
      });
      renderWarRoomFilesTree();
      renderWarRoomFilesBreadcrumb();
      if (warRoomFilesSidecarOpen) {
        loadWarRoomSandboxFiles(activeWarRoomId || 'general');
      }
    }

    function _renderTreeNodeHtml(node, depth) {
      const cat = node.category;
      const rel = node.rel_path || '';
      const key = `${cat}:${rel}`;
      const hasChildren = Array.isArray(node.children) && node.children.length > 0;
      const isExpanded = warRoomExpandedTreeKeys.has(key);
      const isSelected = warRoomFilesCategory === cat && warRoomFilesFolder === rel;
      const padLeft = 6 + depth * 12;
      const safeCat = _escJsSingle(cat);
      const safeRel = _escJsSingle(rel);
      const icon = depth === 0 ? (cat === 'deliverables' ? '📁' : '🧹') : (isExpanded ? '📂' : '📁');
      const rowCls = isSelected
        ? 'bg-sky-950/90 text-sky-200 border border-sky-700/80 font-bold'
        : 'text-slate-300 hover:bg-slate-800/70 border border-transparent';
      const chevron = hasChildren
        ? `<button type="button" onclick="toggleWarRoomTreeNode('${safeCat}', '${safeRel}', event)" class="w-4 h-4 shrink-0 inline-flex items-center justify-center text-slate-400 hover:text-white cursor-pointer" title="${isExpanded ? 'Collapse' : 'Expand'}">${isExpanded ? '▾' : '▸'}</button>`
        : '<span class="w-4 h-4 shrink-0 inline-block"></span>';

      let html = `
        <div onclick="selectWarRoomTreeFolder('${safeCat}', '${safeRel}')" style="padding-left:${padLeft}px" class="pr-1.5 py-1 rounded flex items-center gap-1 cursor-pointer transition ${rowCls}" title="${_escHtmlLite(node.abs_path || rel || cat)} (${node.file_count} files, ${fmtFileSize(node.size_bytes)})">
          ${chevron}
          <span class="shrink-0 text-[11px]">${icon}</span>
          <span class="truncate flex-1 min-w-0">${_escHtmlLite(node.name)}</span>
          <span class="shrink-0 text-[9.5px] text-slate-400">${fmtFileSize(node.size_bytes)}</span>
        </div>`;

      if (hasChildren && isExpanded) {
        html += node.children.map(child => _renderTreeNodeHtml(child, depth + 1)).join('');
        if (node.hidden_children > 0) {
          html += `<div style="padding-left:${padLeft + 22}px" class="py-0.5 text-[9.5px] text-slate-500 italic">+${node.hidden_children} more subfolders (use Search)</div>`;
        }
      }
      return html;
    }

    function renderWarRoomFilesTree() {
      const treeEl = document.getElementById('warroom-files-tree');
      if (!treeEl) return;
      if (!warRoomSandboxTreeData || !Array.isArray(warRoomSandboxTreeData.roots)) {
        treeEl.innerHTML = '<div class="text-slate-500 text-[10px] text-center py-4">Loading folder tree...</div>';
        return;
      }
      const rootSelected = warRoomFilesCategory === 'all' && !warRoomFilesFolder;
      const rootCls = rootSelected
        ? 'bg-sky-950/90 text-sky-200 border border-sky-700/80 font-bold'
        : 'text-slate-200 hover:bg-slate-800/70 border border-transparent';

      let html = `
        <div onclick="selectWarRoomTreeFolder('all', '')" class="px-2 py-1.5 rounded flex items-center gap-1.5 cursor-pointer transition mb-1 ${rootCls}" title="${_escHtmlLite(warRoomSandboxTreeData.sandbox_path || '')}">
          <span class="shrink-0">🗂️</span>
          <span class="truncate flex-1">All Sandbox Files</span>
          <span class="shrink-0 text-[9.5px] text-slate-400">${fmtFileSize(warRoomSandboxTreeData.total_size_bytes || 0)}</span>
        </div>`;
      html += warRoomSandboxTreeData.roots.map(rootNode => _renderTreeNodeHtml(rootNode, 0)).join('');
      treeEl.innerHTML = html;
    }

    function renderWarRoomFilesBreadcrumb() {
      const bcEl = document.getElementById('warroom-files-breadcrumb');
      if (!bcEl) return;
      const baseSandbox = (warRoomSandboxTreeData && warRoomSandboxTreeData.sandbox_path) || '';
      const segs = [
        `<button type="button" onclick="selectWarRoomTreeFolder('all', '')" class="hover:text-sky-300 cursor-pointer shrink-0">📂 Sandbox</button>`
      ];
      let currentAbs = baseSandbox;
      if (warRoomFilesCategory && warRoomFilesCategory !== 'all') {
        const safeCat = _escJsSingle(warRoomFilesCategory);
        segs.push(`<span class="text-slate-600">/</span><button type="button" onclick="selectWarRoomTreeFolder('${safeCat}', '')" class="hover:text-sky-300 cursor-pointer shrink-0">${_escHtmlLite(warRoomFilesCategory)}</button>`);
        if (currentAbs) currentAbs = `${currentAbs}/${warRoomFilesCategory}`;
        if (warRoomFilesFolder) {
          const parts = warRoomFilesFolder.split('/').filter(Boolean);
          let acc = '';
          parts.forEach((p, idx) => {
            acc = acc ? `${acc}/${p}` : p;
            const safeAcc = _escJsSingle(acc);
            const cls = idx === parts.length - 1 ? 'text-sky-300 font-bold' : 'hover:text-sky-300';
            segs.push(`<span class="text-slate-600">/</span><button type="button" onclick="selectWarRoomTreeFolder('${safeCat}', '${safeAcc}')" class="${cls} cursor-pointer truncate max-w-[180px]">${_escHtmlLite(p)}</button>`);
          });
          if (currentAbs) currentAbs = `${currentAbs}/${warRoomFilesFolder}`;
        }
      }
      const copyBtn = currentAbs
        ? `<button type="button" onclick="copyArtifactPath(this)" data-abs-path="${_escHtmlLite(currentAbs)}" class="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 text-[10px] cursor-pointer shrink-0" title="Copy folder path: ${_escHtmlLite(currentAbs)}">📋 Copy Path</button>`
        : '';
      bcEl.innerHTML = `<div class="flex items-center gap-1 min-w-0 overflow-x-auto custom-scrollbar">${segs.join('')}</div>${copyBtn}`;
    }

    function toggleWarRoomFilesFullscreen(forceState) {
      const sidecar = document.getElementById('warroom-files-sidecar');
      if (!sidecar) return;
      const next = (typeof forceState === 'boolean') ? forceState : !warRoomFilesFullscreen;
      warRoomFilesFullscreen = next;
      if (warRoomFilesFullscreen && !warRoomFilesSidecarOpen) {
        warRoomFilesSidecarOpen = true;
        loadWarRoomSandboxFiles(activeWarRoomId || 'general');
      }
      updateWarRoomFilesFullscreenUI();
      if (warRoomFilesFullscreen) {
        loadWarRoomSandboxTree(activeWarRoomId || 'general');
      }
      if (warRoomFilesSidecarOpen) {
        renderWarRoomFilesList();
      }
      if (warRoomFilesFullscreen) {
        const searchEl = document.getElementById('sidecar-search-input');
        if (searchEl) searchEl.focus();
      }
    }

    function toggleWarRoomFilesSidecar() {
      const sidecar = document.getElementById('warroom-files-sidecar');
      if (!sidecar) return;
      warRoomFilesSidecarOpen = !warRoomFilesSidecarOpen;
      if (warRoomFilesSidecarOpen && typeof toggleWarRoomMissionDrawer === 'function') {
        toggleWarRoomMissionDrawer(false);
      }
      if (!warRoomFilesSidecarOpen && warRoomFilesFullscreen) {
        warRoomFilesFullscreen = false;
        updateWarRoomFilesFullscreenUI();
      }
      if (warRoomFilesSidecarOpen) {
        sidecar.classList.remove('hidden');
        syncWarRoomSandboxNewTabLinks();
        loadWarRoomSandboxFiles(activeWarRoomId || 'general');
      } else {
        sidecar.classList.add('hidden');
      }
    }

    function buildWarRoomSandboxExplorerUrl() {
      const targetRoom = _getSandboxExplorerRoomId();
      const params = new URLSearchParams();
      params.set('room_id', targetRoom);
      if (warRoomFilesCategory && warRoomFilesCategory !== 'all') params.set('category', warRoomFilesCategory);
      if (warRoomFilesFolder) params.set('folder', warRoomFilesFolder);
      if (warRoomFilesSearchQuery) params.set('search', warRoomFilesSearchQuery);
      if (warRoomFilesSort && warRoomFilesSort !== 'newest') params.set('sort', warRoomFilesSort);
      return `/sandbox-explorer.html?${params.toString()}`;
    }

    function syncWarRoomSandboxNewTabLinks() {
      const url = buildWarRoomSandboxExplorerUrl();
      ['btn-warroom-files-popout-window', 'btn-warroom-files-footer-newtab'].forEach(id => {
        const el = document.getElementById(id);
        if (el && el.tagName === 'A') {
          el.setAttribute('href', url);
        }
      });
      return url;
    }

    function openWarRoomFilesNewWindow() {
      const url = syncWarRoomSandboxNewTabLinks();
      window.open(url, '_blank', 'noopener,noreferrer');
    }

    function initStandaloneSandboxExplorerIfRequested() {
      try {
        const params = new URLSearchParams(window.location.search || '');
        if (params.get('sandbox_explorer') !== '1') return;
        const roomId = (params.get('room_id') || 'general').trim() || 'general';
        const cat = params.get('category') || 'all';
        const folder = params.get('folder') || '';
        const q = params.get('search') || '';
        const sort = params.get('sort') || 'newest';

        warRoomFilesStandaloneWindow = true;
        warRoomStandaloneRoomId = roomId;
        warRoomFilesFullscreen = true;
        warRoomFilesSidecarOpen = true;
        warRoomFilesTreeVisible = true;
        warRoomFilesCategory = ['all', 'deliverables', 'scratch'].includes(cat) ? cat : 'all';
        warRoomFilesFolder = (warRoomFilesCategory === 'all') ? '' : folder;
        warRoomFilesSearchQuery = q.trim().toLowerCase();
        warRoomFilesSort = ['newest', 'largest', 'name'].includes(sort) ? sort : 'newest';

        if (typeof activeWarRoomId !== 'undefined') {
          activeWarRoomId = roomId;
        }
        window.activeWarRoomId = roomId;
        document.title = `Sandbox Explorer — ${roomId} | NexusDesk`;

        const searchEl = document.getElementById('sidecar-search-input');
        if (searchEl && q) searchEl.value = q;
        const sortEl = document.getElementById('sidecar-sort-select');
        if (sortEl) sortEl.value = warRoomFilesSort;

        ['btn-warroom-files-popout-window', 'btn-warroom-files-fullscreen', 'btn-warroom-files-close'].forEach(id => {
          const el = document.getElementById(id);
          if (el) el.classList.add('hidden');
        });

        updateWarRoomFilesFullscreenUI();
        loadWarRoomSandboxTree(roomId);
        selectWarRoomTreeFolder(warRoomFilesCategory, warRoomFilesFolder);
      } catch (e) {
        console.error('Failed to initialize standalone Sandbox Explorer:', e);
      }
    }

    function refreshWarRoomFilesSidecar() {
      const targetRoom = _getSandboxExplorerRoomId();
      loadWarRoomSandboxFiles(targetRoom);
      if (warRoomFilesFullscreen) {
        loadWarRoomSandboxTree(targetRoom);
      }
    }

    function handleWarRoomFilesSort(val) {
      warRoomFilesSort = val || 'newest';
      renderWarRoomFilesList();
      if (warRoomFilesSidecarOpen) {
        loadWarRoomSandboxFiles(activeWarRoomId || 'general');
      }
    }

    function handleWarRoomFilesExtFilter(val) {
      warRoomFilesExtFilter = val || 'all';
      renderWarRoomFilesList();
    }

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !warRoomFilesFullscreen || warRoomFilesStandaloneWindow) return;
      const quickview = document.getElementById('modal-fs-quickview');
      const quotaModal = document.getElementById('modal-warroom-sandbox');
      if (quickview && !quickview.classList.contains('hidden')) return;
      if (quotaModal && !quotaModal.classList.contains('hidden')) return;
      toggleWarRoomFilesFullscreen(false);
    });

    function setWarRoomFilesCategory(cat) {
      selectWarRoomTreeFolder(cat, '');
    }

    function handleWarRoomFilesSearch(val) {
      warRoomFilesSearchQuery = (val || '').trim().toLowerCase();
      renderWarRoomFilesList();
      if (warRoomFilesSearchTimer) clearTimeout(warRoomFilesSearchTimer);
      if (warRoomFilesSidecarOpen) {
        warRoomFilesSearchTimer = setTimeout(() => {
          loadWarRoomSandboxFiles(activeWarRoomId || 'general');
        }, 220);
      }
    }

    async function loadWarRoomSandboxFiles(roomId = activeWarRoomId) {
      const targetRoom = _getSandboxExplorerRoomId(roomId);
      syncWarRoomSandboxNewTabLinks();
      const countBadge = document.getElementById('warroom-files-count-badge');
      const sidecarBtn = document.getElementById('btn-warroom-files-sidecar');
      try {
        // Lazy sidecar optimization: when the file drawer is closed, fetch only deduplicated stats (skip heavy /files scan)
        if (!warRoomFilesSidecarOpen) {
          const statsData = await _fetchWarRoomSandboxStatsDedup(targetRoom).catch(() => null);
          if (statsData) _applyWarRoomSandboxStatsToHeader(statsData);
          return;
        }

        const qParams = new URLSearchParams();
        qParams.set('room_id', targetRoom);
        qParams.set('limit', '500');
        qParams.set('sort', warRoomFilesSort || 'newest');
        if (warRoomFilesCategory && warRoomFilesCategory !== 'all') {
          qParams.set('category', warRoomFilesCategory);
          if (warRoomFilesFolder) {
            qParams.set('folder', warRoomFilesFolder);
          }
        }
        if (warRoomFilesSearchQuery) {
          qParams.set('search', warRoomFilesSearchQuery);
        }

        const filesCtrl = new AbortController();
        _sandboxActiveAborts.add(filesCtrl);
        let filesRes;
        let statsData = null;
        try {
          [filesRes, statsData] = await Promise.all([
            fetch(`/api/war-room/sandbox/files?${qParams.toString()}`, { signal: filesCtrl.signal }),
            _fetchWarRoomSandboxStatsDedup(targetRoom).catch(() => null)
          ]);
        } finally {
          _sandboxActiveAborts.delete(filesCtrl);
        }

        if (statsData) _applyWarRoomSandboxStatsToHeader(statsData);

        if (filesRes && filesRes.ok) {
          const data = await filesRes.json();
          warRoomCachedFiles = data.files || [];
          if (!statsData && typeof data.total_files === 'number') {
            warRoomTotalDiskFiles = data.total_files;
            if (countBadge) {
              const n = Number(warRoomTotalDiskFiles || 0);
              countBadge.innerText = n >= 100000 ? `${(n / 1000).toFixed(0)}k` : (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
            }
          }
          if (warRoomFilesSidecarOpen) {
            renderWarRoomFilesList();
          }
        }
      } catch (e) {
        if (e && e.name === 'AbortError') return;
        console.error('Failed to load war room sandbox files:', e);
      }
    }

    function renderWarRoomFilesList() {
      const listEl = document.getElementById('warroom-files-list');
      const summaryEl = document.getElementById('sidecar-footer-summary');
      const extSelect = document.getElementById('sidecar-ext-select');
      const metaEl = document.getElementById('sidecar-fullscreen-meta');
      if (!listEl) return;

      if (metaEl && warRoomFilesFullscreen) {
        const storagePill = document.getElementById('warroom-storage-pill');
        const roomTag = _getSandboxExplorerRoomId();
        const storageTxt = storagePill ? storagePill.innerText.trim() : '';
        metaEl.innerText = storageTxt ? `${roomTag} • ${storageTxt}` : roomTag;
      }

      if (extSelect) {
        const extCounts = {};
        warRoomCachedFiles.forEach(f => {
          const ext = (f.ext || '').toLowerCase() || '(no ext)';
          extCounts[ext] = (extCounts[ext] || 0) + 1;
        });
        const sortedExts = Object.keys(extCounts).sort((a, b) => extCounts[b] - extCounts[a] || a.localeCompare(b));
        const optionsHtml = ['<option value="all">All Types</option>']
          .concat(sortedExts.map(ext => `<option value="${ext}">${ext} (${extCounts[ext]})</option>`))
          .join('');
        if (extSelect.innerHTML !== optionsHtml) {
          extSelect.innerHTML = optionsHtml;
        }
        if (warRoomFilesExtFilter !== 'all' && !extCounts[warRoomFilesExtFilter]) {
          warRoomFilesExtFilter = 'all';
        }
        extSelect.value = warRoomFilesExtFilter;
      }

      let filtered = warRoomCachedFiles.slice();
      if (warRoomFilesCategory !== 'all') {
        filtered = filtered.filter(f => f.category === warRoomFilesCategory);
      }
      if (warRoomFilesExtFilter !== 'all') {
        filtered = filtered.filter(f => ((f.ext || '').toLowerCase() || '(no ext)') === warRoomFilesExtFilter);
      }
      if (warRoomFilesSearchQuery) {
        filtered = filtered.filter(f => f.name.toLowerCase().includes(warRoomFilesSearchQuery) || f.rel_path.toLowerCase().includes(warRoomFilesSearchQuery));
      }

      if (warRoomFilesSort === 'largest') {
        filtered.sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0));
      } else if (warRoomFilesSort === 'name') {
        filtered.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
      } else {
        filtered.sort((a, b) => (Number(b.mtime) || 0) - (Number(a.mtime) || 0));
      }

      if (summaryEl) {
        // BL-EVO-20: Sidecar Pagination Summary: "Showing X of Y total files" with search/category breakdown
        const totalDisk = Math.max(warRoomTotalDiskFiles || 0, warRoomCachedFiles.length);
        if (warRoomFilesCategory !== 'all' || warRoomFilesSearchQuery || warRoomFilesExtFilter !== 'all') {
          summaryEl.innerText = `Showing ${filtered.length} matching (${totalDisk} total on disk)`;
        } else if (warRoomCachedFiles.length < totalDisk) {
          summaryEl.innerText = `Showing ${filtered.length} of ${totalDisk} total files (most recent)`;
        } else {
          summaryEl.innerText = `Showing ${filtered.length} of ${totalDisk} total files`;
        }
      }

      if (filtered.length === 0) {
        const emptyColSpan = warRoomFilesFullscreen ? ' col-span-full py-12' : '';
        listEl.innerHTML = `
          <div class="flex flex-col items-center justify-center p-6 text-center text-slate-500 font-mono space-y-2${emptyColSpan}">
            <span class="text-2xl">📭</span>
            <span class="text-[11px]">No files matching filter</span>
            <span class="text-[9.5px] text-slate-600">Agents generate deliverables here during research & code runs.</span>
          </div>`;
        return;
      }

      const rows = filtered.map(f => {
        const icon = getFileIcon(f.ext);
        const safePath = (f.abs_path || '').replace(/'/g, "\\'");
        const escAttrPath = (f.abs_path || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const escRelPath = (f.rel_path || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const isDeliverable = f.category === 'deliverables';
        const badgeClass = isDeliverable
          ? 'bg-emerald-950 text-emerald-400 border-emerald-800'
          : 'bg-amber-950 text-amber-400 border-amber-800';
        const relSubline = warRoomFilesFullscreen && escRelPath
          ? `<div class="text-[9.5px] text-slate-500 truncate pl-6" title="${escRelPath}">${escRelPath}</div>`
          : '';
        const dlSvg = '<svg class="w-3 h-3 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
        const dlLabel = warRoomFilesFullscreen ? `${dlSvg} <span>Download</span>` : dlSvg;

        return `
          <div class="p-2.5 rounded-lg bg-slate-900/80 hover:bg-slate-900 border border-slate-800 hover:border-sky-700/80 transition flex flex-col gap-1.5 group">
            <div class="flex items-start gap-2 min-w-0">
              <span class="text-sm shrink-0 mt-0.5">${icon}</span>
              <span class="font-bold text-slate-200 hover:text-sky-300 break-all leading-snug text-[11px] cursor-pointer flex-1" onclick="openFsQuickViewModal('${safePath}')" title="${escRelPath}">
                ${f.name}
              </span>
              <button type="button" onclick="event.stopPropagation(); copyArtifactPath(this)" data-abs-path="${escAttrPath}" class="shrink-0 p-1 rounded text-slate-500 hover:text-cyan-300 hover:bg-slate-800/80 opacity-65 group-hover:opacity-100 transition cursor-pointer inline-flex items-center justify-center text-[10px] font-mono leading-none" title="Copy server path: ${escAttrPath}">
                <svg class="w-3 h-3" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="5.5" y="5.5" width="8" height="8" rx="1.5"></rect>
                  <path d="M10.5 5.5V3.8A1.3 1.3 0 0 0 9.2 2.5H3.8A1.3 1.3 0 0 0 2.5 3.8v5.4a1.3 1.3 0 0 0 1.3 1.3h1.7"></path>
                </svg>
              </button>
            </div>
            ${relSubline}
            <div class="flex items-center justify-between gap-2 text-[10px] text-slate-400 font-mono pl-6 flex-wrap mt-auto">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="text-[8.5px] uppercase font-bold px-1 rounded border shrink-0 ${badgeClass}">${f.category}</span>
                <span>${fmtFileSize(f.size)} • ${fmtFileTime(f.mtime)}</span>
              </div>
              <div class="flex items-center gap-1 opacity-85 group-hover:opacity-100 transition shrink-0">
                <button type="button" onclick="openFsQuickViewModal('${safePath}')" class="px-1.5 py-0.5 rounded bg-sky-950/80 hover:bg-sky-900 border border-sky-700 text-sky-300 text-[9.5px] font-bold cursor-pointer" title="Preview File">
                  👁️ View
                </button>
                <a href="/api/fs/download?path=${encodeURIComponent(f.abs_path)}" download="${f.name}" class="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 text-[9.5px] font-bold cursor-pointer inline-flex items-center gap-1" title="Download to PC">
                  ${dlLabel}
                </a>
              </div>
            </div>
          </div>
        `;
      }).join('');

      listEl.innerHTML = rows;
    }

    window.toggleWarRoomFilesSidecar = toggleWarRoomFilesSidecar;
    window.toggleWarRoomFilesFullscreen = toggleWarRoomFilesFullscreen;
    window.toggleWarRoomFilesTreePane = toggleWarRoomFilesTreePane;
    window.toggleWarRoomTreeNode = toggleWarRoomTreeNode;
    window.selectWarRoomTreeFolder = selectWarRoomTreeFolder;
    window.loadWarRoomSandboxTree = loadWarRoomSandboxTree;
    window.openWarRoomFilesNewWindow = openWarRoomFilesNewWindow;
    window.syncWarRoomSandboxNewTabLinks = syncWarRoomSandboxNewTabLinks;
    window.refreshWarRoomFilesSidecar = refreshWarRoomFilesSidecar;
    window.setWarRoomFilesCategory = setWarRoomFilesCategory;
    window.handleWarRoomFilesSearch = handleWarRoomFilesSearch;
    window.handleWarRoomFilesSort = handleWarRoomFilesSort;
    window.handleWarRoomFilesExtFilter = handleWarRoomFilesExtFilter;
    window.loadWarRoomSandboxFiles = loadWarRoomSandboxFiles;
    window.pruneWarRoomScratchFiles = pruneWarRoomScratchFiles;

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initStandaloneSandboxExplorerIfRequested);
    } else {
      initStandaloneSandboxExplorerIfRequested();
    }

    async function loadWarRoomMessages(roomId = activeWarRoomId) {
      const targetRoom = roomId || activeWarRoomId || 'general';
      const container = document.getElementById('warroom-conversation');
      if (!container) return;
      currentWarRoomHistory = [];
      try {
        const res = await fetch(`/api/war-room/messages?room_id=${encodeURIComponent(targetRoom)}&limit=100`);
        const data = await res.json();
        container.innerHTML = '';
        if (data.messages && data.messages.length > 0) {
          currentWarRoomHistory = data.messages;
          data.messages.forEach(m => appendWarRoomMessage(m));
        } else {
          const panel = (typeof getCurrentWarRoomPanel === 'function' ? getCurrentWarRoomPanel() : []) || [];
          const p0 = panel[0]?.name || '';
          const p1 = panel[1]?.name || '';
          let panelMentionBtn = '';
          if (p0 && p1) {
            const e0 = p0.replace(/'/g, "\\'");
            const e1 = p1.replace(/'/g, "\\'");
            panelMentionBtn = `<button onclick="insertWarRoomMention('${e0}'); insertWarRoomMention('${e1}');" class="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-cyan-300 text-[11px] font-mono transition cursor-pointer">➕ Mention @${p0} &amp; @${p1}</button>`;
          } else if (p0) {
            const e0 = p0.replace(/'/g, "\\'");
            panelMentionBtn = `<button onclick="insertWarRoomMention('${e0}');" class="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-cyan-300 text-[11px] font-mono transition cursor-pointer">➕ Mention @${p0}</button>`;
          }
          container.innerHTML = `
            <div class="p-5 rounded-2xl bg-slate-950/70 border border-slate-800/80 text-center max-w-lg mx-auto my-auto space-y-3">
              <div class="w-10 h-10 rounded-xl bg-cyan-500/20 border border-cyan-500 flex items-center justify-center text-xl mx-auto">👥</div>
              <h3 class="text-white font-bold text-xs sm:text-sm font-pixel">ROOM 2: CONFERENCE WAR ROOM CONVENED</h3>
              <p class="text-xs text-slate-400 leading-relaxed font-mono">
                Multi-agent shared conversation bus is active across all fleets.
                Use <span class="text-indigo-400 font-bold">@everyone</span> / <span class="text-purple-400 font-bold">@everyagents</span> to broadcast to all panelists,
                direct specific agents with <span class="text-cyan-400 font-bold">@Agent</span>, or let agents tag <span class="text-emerald-400 font-bold">@user</span>!
              </p>
              <div class="flex flex-wrap justify-center gap-2 pt-1.5">
                <button onclick="insertWarRoomMention('everyone')" class="px-3 py-1.5 rounded-lg bg-indigo-950/90 hover:bg-indigo-900 border border-indigo-700 text-indigo-300 text-[11px] font-mono font-bold transition cursor-pointer">
                  👥 Mention @everyone
                </button>
                ${panelMentionBtn}
              </div>
            </div>
          `;
        }
        // Fetch active inquiries for this room
        fetchRoomInquiries(targetRoom);
        // BL-WAR-13: Fetch shared sandbox storage stats
        loadWarRoomSandboxStats(targetRoom);
        // BL-UI-50: Sync In-Room Deliverables & Files Sidecar if open or active
        loadWarRoomSandboxFiles(targetRoom);
        // BL-WAR-19 & BL-WAR-18: Fetch scheduled reminders, room schedules & async jobs
        fetchRoomReminders(targetRoom);
        if (typeof fetchRoomSchedules === 'function') fetchRoomSchedules(targetRoom);
        fetchRoomBgTasks(targetRoom);
      } catch (e) {
        console.error('Failed to load war room messages:', e);
      }
    }

