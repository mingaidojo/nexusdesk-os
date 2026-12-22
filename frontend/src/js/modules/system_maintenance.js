    // ==============================================================
    // --- BL-SYS-01 / BL-SYS-57: Storage & Archival + Outbound Gateways ---
    // ==============================================================
    function sysEsc(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function fmtBytes(n) {
      n = Number(n) || 0;
      const units = ['B', 'KB', 'MB', 'GB', 'TB'];
      let i = 0;
      while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
      return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
    }

    function setMsg(id, text, ok) {
      const el = document.getElementById(id);
      if (!el) return;
      el.innerText = text;
      el.className = 'text-[11px] font-mono ' + (ok === true ? 'text-emerald-400' : ok === false ? 'text-rose-400' : 'text-slate-400');
    }

    async function sysJson(url, opts) {
      const res = await fetch(url, opts);
      let data = {};
      try { data = await res.json(); } catch (_) {}
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
      return data;
    }

    // ---------------- Storage ----------------
    let storageLastScan = null;

    async function loadSystemStorage() {
      try {
        const d = await sysJson('/api/system/storage');
        storageLastScan = d;
        renderStorage(d);
      } catch (e) {
        const body = document.getElementById('stor-rooms-body');
        if (body) body.innerHTML = `<tr><td colspan="4" class="py-3 text-rose-400">Failed to load storage: ${sysEsc(e.message)}</td></tr>`;
      }
    }

    function renderStorage(d) {
      const disk = d.disk || {};
      const pct = Number(disk.percent) || 0;
      const warn = (d.policy || {}).disk_warn_percent || 85;
      const bar = document.getElementById('stor-disk-bar');
      if (bar) {
        bar.style.width = Math.min(100, pct) + '%';
        bar.className = 'h-full transition-all ' + (pct >= warn ? 'bg-rose-500' : pct >= warn - 10 ? 'bg-amber-500' : 'bg-emerald-500');
      }
      const lbl = document.getElementById('stor-disk-label');
      if (lbl) lbl.innerText = `Host disk: ${fmtBytes(disk.used)} used of ${fmtBytes(disk.total)} • ${fmtBytes(disk.free)} free`;
      const pctEl = document.getElementById('stor-disk-pct');
      if (pctEl) pctEl.innerText = pct + '%';
      const warnEl = document.getElementById('stor-disk-warn');
      if (warnEl) warnEl.classList.toggle('hidden', pct < warn);

      const p = d.policy || {};
      const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
      setVal('pol-scratch-days', p.scratch_retention_days);
      setVal('pol-log-days', p.log_retention_days);
      setVal('pol-snap-keep', p.snapshot_keep_latest);
      setVal('pol-snap-days', p.snapshot_retention_days);
      setVal('pol-disk-warn', p.disk_warn_percent);
      setVal('pol-interval', p.auto_interval_hours);
      setVal('pol-scratch-prune-mode', p.scratch_prune_mode || 'accessed');
      const auto = document.getElementById('pol-auto');
      if (auto) auto.checked = !!p.auto_enabled;

      const st = d.state || {};
      const last = document.getElementById('stor-last-run');
      if (last) {
        last.innerText = st.last_cleanup_ts
          ? `Last cleanup: ${new Date(st.last_cleanup_ts * 1000).toLocaleString()} • freed ${fmtBytes(st.last_cleanup_freed_bytes)} (${st.last_cleanup_files || 0} files)`
          : 'Never run';
      }

      const body = document.getElementById('stor-rooms-body');
      if (body) {
        const rooms = d.rooms || [];
        body.innerHTML = rooms.length ? rooms.map(r => `
          <tr class="border-b border-slate-800/60 hover:bg-slate-900/40 transition">
            <td class="py-2 pr-3 font-semibold text-slate-100">${sysEsc(r.room_name || r.room_id)}${r.persistent ? ' <span title="scratch/.persist present — exempt from cleanup" class="text-[9px] px-1 rounded bg-emerald-950 text-emerald-300 border border-emerald-800">PERSIST</span>' : ''}</td>
            <td class="pr-3 text-slate-400 font-mono text-[10px]">${sysEsc(r.room_id)}</td>
            <td class="pr-3 text-slate-300">${fmtBytes(r.scratch_bytes)} <span class="text-slate-600">(${r.scratch_files})</span></td>
            <td class="pr-3 text-slate-300">${fmtBytes(r.deliverables_bytes)} <span class="text-slate-600">(${r.deliverables_files})</span></td>
            <td class="text-right whitespace-nowrap">
              <button onclick="archiveRoom('${sysEsc(r.room_id)}', false, this)" class="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer text-[10.5px]" title="Archive deliverables only">📦 Deliverables</button>
              <button onclick="archiveRoom('${sysEsc(r.room_id)}', true, this)" class="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer text-[10.5px]" title="Archive deliverables + scratch">📦 Full</button>
            </td>
          </tr>`).join('') : '<tr><td colspan="5" class="py-3 text-slate-500">No sandboxes found.</td></tr>';
      }

      const other = document.getElementById('stor-other');
      if (other) {
        const o = d.other || {};
        const card = (label, v, note) => `<div class="bg-slate-950 border border-slate-800 rounded-lg p-2"><div class="text-slate-500">${label}</div><div class="text-slate-200 text-xs font-bold">${fmtBytes(v.bytes)}</div><div class="text-slate-600">${v.files} files • ${note}</div></div>`;
        other.innerHTML =
          card('Snapshots', o.snapshots || {}, 'pruned by policy') +
          card('Archives', o.archives || {}, 'protected') +
          card('Uploads', o.uploads || {}, 'protected') +
          card('Voice models', o.voice_models || {}, 'protected') +
          (o.chat_workspaces ? card('Chat Workspaces', o.chat_workspaces, 'Pro Multi-SIM') : '');
      }

      if (d.edition_info) {
        applyEditionGating(d.edition_info);
      }

      const locs = d.workspace_locations || {};
      const srDef = (typeof window.getSharedRootPath === 'function' && window.getSharedRootPath()) ? window.getSharedRootPath() : '';
      setVal('loc-shared-root', locs.shared_root || srDef);
      setVal('loc-warroom-sandboxes', locs.warroom_sandboxes_dir || (srDef ? `${srDef}/sandboxes` : ''));
      setVal('loc-shared-assets', locs.shared_assets_dir || (srDef ? `${srDef}/shared_osm_assets` : ''));
      setVal('loc-chat-workspaces', locs.chat_agents_workspaces_dir || (srDef ? `${srDef}/chat_workspaces` : ''));

      renderArchives(d.archives || []);
    }

    window.nexusEditionInfo = { edition: 'pro', features: {}, limits: {} };

    function showProEditionCapabilityNotice(featureLabel) {
      const msg = `✨ ${featureLabel || 'This capability'} is part of NexusDesk Pro Edition.\n\n` +
        `• Multi-SIM WhatsApp Chat Agents & Dedicated Agent Workspaces\n` +
        `• Omnichannel & Outbound Gateways (WhatsApp, Telegram, Email, Webhook, Google Drive)\n` +
        `• Self-Evolving Hub & Autonomous Skill Evolution\n` +
        `• Unlimited Custom War Rooms & 10 GB Sandbox Quotas`;
      if (typeof showToast === 'function') {
        showToast(`✨ Pro Edition Feature: ${featureLabel}`, 'info');
      } else {
        alert(msg);
      }
    }

    function applyEditionGating(ed) {
      if (!ed || typeof ed !== 'object') return;
      window.nexusEditionInfo = ed;
      const isPro = ed.edition === 'pro';

      const sbPill = document.getElementById('sidebar-edition-pill');
      if (sbPill) {
        sbPill.textContent = isPro ? 'PRO' : 'OSS';
        sbPill.className = isPro
          ? 'px-1 py-0.2 rounded text-[8px] font-mono font-bold bg-amber-950/90 text-amber-300 border border-amber-700/80 shrink-0'
          : 'px-1 py-0.2 rounded text-[8px] font-mono font-bold bg-slate-800 text-slate-300 border border-slate-700 shrink-0';
      }

      const storBadge = document.getElementById('stor-edition-badge');
      if (storBadge) {
        storBadge.textContent = isPro ? '✨ PRO EDITION' : 'OSS COMMUNITY';
        storBadge.className = isPro
          ? 'px-1.5 py-0.5 rounded text-[9px] font-mono font-bold bg-amber-950/90 text-amber-300 border border-amber-700/80'
          : 'px-1.5 py-0.5 rounded text-[9px] font-mono font-bold bg-slate-800 text-slate-300 border border-slate-700';
      }

      const chatWsInput = document.getElementById('loc-chat-workspaces');
      const chatWsWrap = document.getElementById('loc-chat-workspaces-wrap');
      if (chatWsInput) {
        chatWsInput.disabled = !isPro;
        if (!isPro) {
          chatWsInput.classList.add('opacity-60', 'cursor-not-allowed');
          chatWsInput.title = 'Available in NexusDesk Pro Edition';
        } else {
          chatWsInput.classList.remove('opacity-60', 'cursor-not-allowed');
          chatWsInput.title = '';
        }
      }
      if (chatWsWrap) {
        chatWsWrap.classList.toggle('opacity-70', !isPro);
      }

      // Gate Pro-only sidebar navigation buttons cleanly in OSS builds
      const proNavBtns = document.querySelectorAll('[data-pro-feature]');
      proNavBtns.forEach(btn => {
        if (!isPro) {
          btn.classList.add('opacity-75');
          const badge = btn.querySelector('#sub-count-chat-agents, #badge-self-evolving-pill, #badge-system-gateways-pill');
          if (badge) {
            badge.textContent = '✨ PRO';
            badge.className = 'sidebar-label text-[8px] px-1 py-0.2 rounded bg-amber-950/90 text-amber-300 border border-amber-700/80 font-mono font-bold shrink-0';
          }
          btn.onclick = (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            showProEditionCapabilityNotice(btn.getAttribute('title') || 'Pro Suite');
          };
        }
      });
    }

    async function saveStorageLocations() {
      const val = id => (document.getElementById(id)?.value || '').trim();
      const migrateEl = document.getElementById('loc-migrate-existing');
      setMsg('stor-locations-msg', 'Saving & migrating folder locations…');
      try {
        const res = await sysJson('/api/system/storage/locations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            shared_root: val('loc-shared-root'),
            warroom_sandboxes_dir: val('loc-warroom-sandboxes'),
            shared_assets_dir: val('loc-shared-assets'),
            chat_agents_workspaces_dir: val('loc-chat-workspaces'),
            migrate_existing: migrateEl ? migrateEl.checked : true
          })
        });
        const migCount = (res.migrated || []).length;
        setMsg('stor-locations-msg', `Locations saved ✓${migCount ? ` (${migCount} folder${migCount > 1 ? 's' : ''} migrated)` : ''}`, true);
        loadSystemStorage();
      } catch (e) {
        setMsg('stor-locations-msg', e.message, false);
      }
    }

    async function repairGlobalStoragePermissions() {
      setMsg('stor-locations-msg', 'Repairing multi-engine permissions (0777 dirs / 0666 files)…');
      try {
        const res = await sysJson('/api/system/storage/repair-permissions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' }
        });
        const reps = res.reports || [];
        const totalDirs = reps.reduce((acc, r) => acc + (r.dirs_fixed || 0), 0);
        const totalFiles = reps.reduce((acc, r) => acc + (r.files_fixed || 0), 0);
        setMsg('stor-locations-msg', `Multi-engine permissions repaired ✓ (${totalDirs} dirs, ${totalFiles} files writable by all 4 engines)`, true);
      } catch (e) {
        setMsg('stor-locations-msg', e.message, false);
      }
    }

    document.addEventListener('DOMContentLoaded', () => {
      fetch('/api/version')
        .then(r => r.ok ? r.json() : null)
        .then(d => { if (d && d.edition_info) applyEditionGating(d.edition_info); })
        .catch(() => {});
    });

    function renderArchives(list) {
      const el = document.getElementById('stor-archives');
      if (!el) return;
      el.innerHTML = list.length ? list.map(a => `
        <div class="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5">
          <div class="min-w-0"><div class="text-slate-200 truncate">${sysEsc(a.name)}</div><div class="text-slate-500 text-[10px]">${fmtBytes(a.size)} • ${new Date(a.created * 1000).toLocaleString()}</div></div>
          <div class="flex gap-1.5 shrink-0">
            <button onclick="downloadArchive('${sysEsc(a.name)}')" class="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer">⬇ Download</button>
            <button onclick="deleteArchive('${sysEsc(a.name)}')" class="px-2 py-0.5 rounded bg-rose-950/70 hover:bg-rose-900 border border-rose-800 text-rose-200 cursor-pointer">🗑</button>
          </div>
        </div>`).join('') : '<div class="text-slate-500 py-2">No archives yet — use the 📦 buttons in the sandbox table.</div>';
    }

    async function saveStoragePolicy() {
      const num = id => parseInt(document.getElementById(id).value, 10);
      try {
        await sysJson('/api/system/storage/policy', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            scratch_retention_days: num('pol-scratch-days'),
            log_retention_days: num('pol-log-days'),
            snapshot_keep_latest: num('pol-snap-keep'),
            snapshot_retention_days: num('pol-snap-days'),
            disk_warn_percent: num('pol-disk-warn'),
            auto_interval_hours: num('pol-interval'),
            scratch_prune_mode: document.getElementById('pol-scratch-prune-mode')?.value || 'accessed',
            auto_enabled: document.getElementById('pol-auto').checked
          })
        });
        setMsg('stor-policy-msg', 'Policy saved ✓', true);
        loadSystemStorage();
      } catch (e) { setMsg('stor-policy-msg', e.message, false); }
    }

    function renderCleanupResult(r) {
      const box = document.getElementById('stor-cleanup-result');
      if (!box) return;
      const s = r.summary || {};
      const cats = Object.entries(s.by_category || {}).map(([k, v]) => `<span class="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700">${sysEsc(k)}: ${v.files} files • ${fmtBytes(v.bytes)}</span>`).join(' ');
      const head = r.dry_run
        ? `<div class="text-amber-300 font-bold mb-1">DRY RUN — nothing deleted. Would remove ${s.total_files} files (${fmtBytes(s.total_bytes)}).</div>`
        : `<div class="text-emerald-300 font-bold mb-1">Cleanup done — removed ${s.removed_files || 0} files, freed ${fmtBytes(s.freed_bytes)}.</div>`;
      const rows = (r.candidates || []).slice(0, 50).map(c => `<div class="truncate text-slate-400" title="${sysEsc(c.path)}">${fmtBytes(c.size)} • ${c.age_days}d • <span class="text-slate-500">${sysEsc(c.category)}</span> • ${sysEsc(c.path)}</div>`).join('');
      const errs = (r.errors || []).length ? `<div class="text-rose-400 mt-1">${r.errors.map(sysEsc).join('<br>')}</div>` : '';
      box.innerHTML = head + `<div class="flex flex-wrap gap-1.5 mb-2">${cats || '<span class="text-slate-500">Nothing matches the retention policy.</span>'}</div>` +
        (r.dry_run && rows ? `<div class="max-h-48 overflow-y-auto custom-scrollbar space-y-0.5">${rows}${s.total_files > 50 ? '<div class="text-slate-600">… preview limited to 50 largest</div>' : ''}</div>` : '') + errs;
      box.classList.remove('hidden');
    }

    async function previewStorageCleanup() {
      try {
        const r = await sysJson('/api/system/maintenance/clean-storage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dry_run: true }) });
        renderCleanupResult(r);
      } catch (e) { setMsg('stor-policy-msg', e.message, false); }
    }

    async function runStorageCleanup() {
      try {
        const pre = await sysJson('/api/system/maintenance/clean-storage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dry_run: true }) });
        const s = pre.summary || {};
        if (!s.total_files) { renderCleanupResult(pre); return; }
        if (!confirm(`Permanently delete ${s.total_files} files (${fmtBytes(s.total_bytes)}) under the current retention policy?\n\nDeliverables, uploads and voice models are never touched.`)) return;
        const r = await sysJson('/api/system/maintenance/clean-storage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dry_run: false }) });
        renderCleanupResult(r);
        loadSystemStorage();
      } catch (e) { setMsg('stor-policy-msg', e.message, false); }
    }

    async function archiveRoom(roomId, includeScratch, btn) {
      const old = btn ? btn.innerText : '';
      if (btn) { btn.disabled = true; btn.innerText = '⏳ Archiving…'; }
      try {
        const r = await sysJson('/api/system/storage/archives', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ room_id: roomId, include_scratch: !!includeScratch }) });
        setMsg('stor-policy-msg', `Archived ${r.archive.files} files → ${r.archive.name} (${fmtBytes(r.archive.size)})`, true);
        loadSystemStorage();
      } catch (e) {
        setMsg('stor-policy-msg', 'Archive failed: ' + e.message, false);
        if (btn) { btn.disabled = false; btn.innerText = old; }
      }
    }

    async function downloadArchive(name) {
      try {
        const res = await fetch(`/api/system/storage/archives/${encodeURIComponent(name)}/download`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      } catch (e) { setMsg('stor-policy-msg', 'Download failed: ' + e.message, false); }
    }

    async function deleteArchive(name) {
      if (!confirm(`Delete archive ${name}?`)) return;
      try {
        await sysJson(`/api/system/storage/archives/${encodeURIComponent(name)}`, { method: 'DELETE' });
        loadSystemStorage();
      } catch (e) { setMsg('stor-policy-msg', e.message, false); }
    }

    // ---------------- Gateways & Omnichannel Hub ----------------
    let currentWhatsAppMode = 'api';
    let currentOmnichannelMode = 'dispatcher';
    let _omniAgentsCache = [];

    function setOmnichannelRoutingMode(mode) {
      currentOmnichannelMode = (mode === 'dedicated') ? 'dedicated' : 'dispatcher';
      const cardDisp = document.getElementById('gw-omni-card-dispatcher');
      const cardDed = document.getElementById('gw-omni-card-dedicated');
      const radioDisp = document.getElementById('gw-omni-radio-dispatcher');
      const radioDed = document.getElementById('gw-omni-radio-dedicated');
      const panelDisp = document.getElementById('gw-omni-panel-dispatcher');
      const panelDed = document.getElementById('gw-omni-panel-dedicated');

      if (currentOmnichannelMode === 'dedicated') {
        if (radioDed) radioDed.checked = true;
        if (cardDed) cardDed.className = 'p-3.5 rounded-xl border-2 border-emerald-500 bg-emerald-950/25 cursor-pointer transition flex flex-col gap-2 min-w-0';
        if (cardDisp) cardDisp.className = 'p-3.5 rounded-xl border border-slate-800 bg-slate-950/60 hover:border-slate-700 cursor-pointer transition flex flex-col justify-between gap-2 min-w-0';
        if (panelDed) panelDed.classList.remove('opacity-60');
        if (panelDisp) panelDisp.classList.add('opacity-60');
      } else {
        if (radioDisp) radioDisp.checked = true;
        if (cardDisp) cardDisp.className = 'p-3.5 rounded-xl border-2 border-indigo-500 bg-indigo-950/25 cursor-pointer transition flex flex-col justify-between gap-2 min-w-0';
        if (cardDed) cardDed.className = 'p-3.5 rounded-xl border border-slate-800 bg-slate-950/60 hover:border-slate-700 cursor-pointer transition flex flex-col gap-2 min-w-0';
        if (panelDisp) panelDisp.classList.remove('opacity-60');
        if (panelDed) panelDed.classList.add('opacity-60');
      }
    }

    function onOmniDispatcherAgentChange() {
      const selAgent = document.getElementById('gw-omni-disp-agent');
      const selModel = document.getElementById('gw-omni-disp-model');
      if (!selAgent || !selModel || !_omniAgentsCache.length) return;
      const agentName = selAgent.value;
      const found = _omniAgentsCache.find(a => a.name.toLowerCase() === agentName.toLowerCase());
      if (found && Array.isArray(found.available_models) && found.available_models.length) {
        const prev = selModel.value;
        selModel.innerHTML = found.available_models.map(m =>
          `<option value="${sysEsc(m.id)}">${sysEsc(m.label || m.id)}</option>`
        ).join('');
        if ([...selModel.options].some(o => o.value === prev)) {
          selModel.value = prev;
        }
      }
    }

    function onOmniDedicatedAgentChange() {
      const selAgent = document.getElementById('gw-omni-ded-agent');
      const selModel = document.getElementById('gw-omni-ded-model');
      if (!selAgent || !selModel) return;
      const agentName = selAgent.value;
      const found = _omniAgentsCache.find(a => a.name.toLowerCase() === agentName.toLowerCase());
      const prev = selModel.value;
      let html = `<option value="">Default Active Model${found ? ` (${sysEsc(found.resolved_model || found.model_configured || 'auto')})` : ''}</option>`;
      if (found && Array.isArray(found.available_models)) {
        html += found.available_models.map(m =>
          `<option value="${sysEsc(m.id)}">${sysEsc(m.label || m.id)}</option>`
        ).join('');
      }
      selModel.innerHTML = html;
      if (prev && [...selModel.options].some(o => o.value === prev)) {
        selModel.value = prev;
      }
    }

    async function loadOmnichannelOptions(omniCfg) {
      try {
        const opts = await sysJson('/api/system/gateways/omnichannel/options');
        _omniAgentsCache = opts.agents || [];
        const rooms = opts.rooms || [];
        const dc = opts.dispatcher_config || {};

        const dedAgentEl = document.getElementById('gw-omni-ded-agent');
        const roomEl = document.getElementById('gw-omni-room');

        // Populate Option 1 Read-Only Summary from live Dispatcher Rules
        const statusEl = document.getElementById('gw-omni-disp-summary-status');
        const sourceEl = document.getElementById('gw-omni-disp-summary-source');
        const modelEl = document.getElementById('gw-omni-disp-summary-model');
        const fbEl = document.getElementById('gw-omni-disp-summary-fallback');

        const isEnabled = dc.llm_router_enabled !== false;
        if (statusEl) {
          statusEl.innerText = isEnabled ? 'ENABLED' : 'STAGE 2 RULES ONLY';
          statusEl.className = isEnabled ? 'text-emerald-400 font-bold' : 'text-amber-400 font-bold';
        }
        const srcType = dc.llm_source || 'agent';
        const dispAgent = dc.llm_agent_name || 'Chroma';
        const dispModel = (srcType === 'agent' ? (dc.llm_agent_model || dc.llm_model) : dc.llm_model) || 'gemini-2.5-flash';
        if (sourceEl) {
          sourceEl.innerText = srcType === 'agent'
            ? `Agent @${dispAgent}`
            : `Gateway (${(dc.llm_provider || 'abacus').toUpperCase()})`;
        }
        if (modelEl) {
          modelEl.innerText = dispModel;
        }
        if (fbEl) {
          const defLead = (dc.fixed_rules && dc.fixed_rules.default_fallback_agent) || 'Solaris';
          const confPct = Math.round((Number(dc.confidence_threshold) || 0.7) * 100);
          fbEl.innerText = `@${defLead} (Min conf: ${confPct}%)`;
        }

        // Update top badge if in Option 1 mode
        const oc = omniCfg || opts.omnichannel || {};
        const omniBadge = document.getElementById('gw-omni-active-badge');
        if (omniBadge && oc.enabled !== false && (oc.routing_mode || 'dispatcher') === 'dispatcher') {
          omniBadge.innerText = `OPTION 1: DISPATCHER (${dispModel.toUpperCase()})`;
        }

        if (_omniAgentsCache.length && dedAgentEl) {
          dedAgentEl.innerHTML = _omniAgentsCache.map(a =>
            `<option value="${sysEsc(a.name)}">@${sysEsc(a.name)} [${sysEsc((a.engine || 'hermes').toUpperCase())}] (${sysEsc(a.role || 'Specialist')})</option>`
          ).join('');
        }

        if (roomEl && rooms.length) {
          roomEl.innerHTML = rooms.map(r =>
            `<option value="${sysEsc(r.id)}">${sysEsc(r.name || r.id)} (${sysEsc(r.id)})</option>`
          ).join('');
        }

        if (dedAgentEl && oc.dedicated_agent) dedAgentEl.value = oc.dedicated_agent;
        onOmniDedicatedAgentChange();
        const dedModelEl = document.getElementById('gw-omni-ded-model');
        if (dedModelEl) dedModelEl.value = oc.dedicated_model || '';

        if (roomEl && oc.sync_room_id) roomEl.value = oc.sync_room_id;
      } catch (e) {
        console.warn('Omnichannel options load warning:', e);
      }
    }

    function setWhatsAppMode(mode) {
      currentWhatsAppMode = mode;
      const btnApi = document.getElementById('gw-wa-tab-api');
      const btnQr = document.getElementById('gw-wa-tab-qr');
      const panelApi = document.getElementById('gw-wa-panel-api');
      const panelQr = document.getElementById('gw-wa-panel-qr');
      if (btnApi && btnQr && panelApi && panelQr) {
        if (mode === 'qr') {
          btnQr.className = 'px-2.5 py-1 rounded bg-emerald-950 text-emerald-300 font-bold border border-emerald-800 transition';
          btnApi.className = 'px-2.5 py-1 rounded text-slate-400 hover:text-slate-200 transition';
          panelApi.classList.add('hidden');
          panelQr.classList.remove('hidden');
        } else {
          btnApi.className = 'px-2.5 py-1 rounded bg-emerald-950 text-emerald-300 font-bold border border-emerald-800 transition';
          btnQr.className = 'px-2.5 py-1 rounded text-slate-400 hover:text-slate-200 transition';
          panelQr.classList.add('hidden');
          panelApi.classList.remove('hidden');
        }
      }
    }

    function toggleGoogleDriveAuthFields() {
      const typeEl = document.getElementById('gw-gd-auth-type');
      const panelSa = document.getElementById('gw-gd-panel-sa');
      const panelApi = document.getElementById('gw-gd-panel-api');
      if (!typeEl || !panelSa || !panelApi) return;
      if (typeEl.value === 'api_key') {
        panelSa.classList.add('hidden');
        panelApi.classList.remove('hidden');
      } else {
        panelApi.classList.add('hidden');
        panelSa.classList.remove('hidden');
      }
    }

    let _waQrPollInterval = null;

    async function requestWhatsAppQR() {
      if (_waQrPollInterval) {
        clearInterval(_waQrPollInterval);
        _waQrPollInterval = null;
      }
      const qrBox = document.getElementById('gw-wa-qr-box');
      if (qrBox) qrBox.innerHTML = '<div class="flex flex-col items-center justify-center p-4 text-center"><span class="animate-spin text-xl mb-1">⏳</span><span class="text-slate-400 text-[10px] font-mono">Connecting to WhatsApp Web…</span></div>';
      try {
        const res = await sysJson('/api/system/gateways/whatsapp/qr');
        if (res.paired) {
          if (qrBox) {
            qrBox.innerHTML = `<div class="flex flex-col items-center justify-center p-3 text-emerald-400 font-mono text-center"><span class="text-3xl mb-1">✓</span><span class="text-xs font-bold">Device Already Linked!</span><span class="text-[11px] text-emerald-300 mt-1">+${res.phone || ''}</span></div>`;
          }
          await loadGateways();
          return;
        }

        if (qrBox && res.qr_svg) {
          qrBox.innerHTML = res.qr_svg;
        }

        // Auto-poll every 3 seconds to rotate QR and detect instant scan
        let pollCount = 0;
        _waQrPollInterval = setInterval(async () => {
          pollCount++;
          if (pollCount > 40) {
            clearInterval(_waQrPollInterval);
            _waQrPollInterval = null;
            return;
          }
          try {
            const pollRes = await sysJson('/api/system/gateways/whatsapp/qr');
            if (pollRes.paired) {
              clearInterval(_waQrPollInterval);
              _waQrPollInterval = null;
              if (qrBox) {
                qrBox.innerHTML = `<div class="flex flex-col items-center justify-center p-3 text-emerald-400 font-mono text-center"><span class="text-3xl mb-1">✓</span><span class="text-xs font-bold">WhatsApp Linked!</span><span class="text-[11px] text-emerald-300 mt-1">+${pollRes.phone || ''}</span></div>`;
              }
              setMsg('gw-msg-whatsapp', `Device paired with +${pollRes.phone || ''} ✓`, true);
              await loadGateways();
            } else if (pollRes.qr_svg && qrBox && qrBox.innerHTML !== pollRes.qr_svg) {
              qrBox.innerHTML = pollRes.qr_svg;
            }
          } catch (e) {}
        }, 3000);
      } catch (e) {
        if (qrBox) qrBox.innerHTML = `<span class="text-rose-500 text-[10px] font-mono text-center p-2">${sysEsc(e.message)}</span>`;
      }
    }

    async function confirmWhatsAppPairingPrompt() {
      try {
        const res = await sysJson('/api/system/gateways/whatsapp/qr/pair', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        });
        if (res.status === 'paired') {
          setMsg('gw-msg-whatsapp', `Paired with +${res.phone || ''} ✓`, true);
          if (_waQrPollInterval) {
            clearInterval(_waQrPollInterval);
            _waQrPollInterval = null;
          }
          const qrBox = document.getElementById('gw-wa-qr-box');
          if (qrBox) {
            qrBox.innerHTML = `<div class="flex flex-col items-center justify-center p-3 text-emerald-400 font-mono text-center"><span class="text-3xl mb-1">✓</span><span class="text-xs font-bold">WhatsApp Linked!</span><span class="text-[11px] text-emerald-300 mt-1">+${res.phone || ''}</span></div>`;
          }
        } else {
          setMsg('gw-msg-whatsapp', 'Not paired yet. Point your phone camera at the QR code.', false);
        }
        await loadGateways();
      } catch (e) {
        setMsg('gw-msg-whatsapp', e.message, false);
      }
    }

    async function disconnectWhatsAppQR() {
      if (_waQrPollInterval) {
        clearInterval(_waQrPollInterval);
        _waQrPollInterval = null;
      }
      if (!confirm('Disconnect this paired WhatsApp device?')) return;
      try {
        await sysJson('/api/system/gateways/whatsapp/qr/disconnect', { method: 'POST' });
        setMsg('gw-msg-whatsapp', 'Disconnected WhatsApp ✓', true);
        const qrBox = document.getElementById('gw-wa-qr-box');
        if (qrBox) {
          qrBox.innerHTML = '<span class="text-slate-500 text-[10px] font-mono text-center p-2">Click "Generate QR Code" to link device</span>';
        }
        await loadGateways();
      } catch (e) {
        setMsg('gw-msg-whatsapp', e.message, false);
      }
    }

    async function loadGateways() {
      try {
        const g = await sysJson('/api/system/gateways');
        const v = (id, val) => { const el = document.getElementById(id); if (el) el.value = val == null ? '' : val; };
        const c = (id, val) => { const el = document.getElementById(id); if (el) el.checked = !!val; };

        // Omnichannel Hub
        const oc = g.omnichannel || {};
        c('gw-omni-enabled', oc.enabled !== false);
        c('gw-omni-autoreply', oc.auto_reply_channels !== false);
        c('gw-omni-autofiles', oc.auto_send_deliverables !== false);
        c('gw-omni-strict', oc.strict_operator_only !== false);
        setOmnichannelRoutingMode(oc.routing_mode || 'dispatcher');
        await loadOmnichannelOptions(oc);
        const omniBadge = document.getElementById('gw-omni-active-badge');
        if (omniBadge) {
          if (oc.enabled !== false) {
            omniBadge.innerText = oc.routing_mode === 'dedicated'
              ? `OPTION 2: @${(oc.dedicated_agent || 'SOLARIS').toUpperCase()}`
              : `OPTION 1: DISPATCHER (${(oc.dispatcher_model || 'FLASH').toUpperCase()})`;
            omniBadge.className = 'text-[9px] px-2 py-0.5 rounded font-bold uppercase bg-emerald-950 text-emerald-300 border border-emerald-700 font-mono';
          } else {
            omniBadge.innerText = 'SYNC PAUSED';
            omniBadge.className = 'text-[9px] px-2 py-0.5 rounded font-bold uppercase bg-slate-800 text-slate-400 border border-slate-700 font-mono';
          }
        }

        // Telegram
        c('gw-tg-enabled', g.telegram?.enabled);
        c('gw-tg-strict', g.telegram?.only_user_chat_id !== false);
        v('gw-tg-token', g.telegram?.bot_token);
        v('gw-tg-chat', g.telegram?.chat_id);

        // WhatsApp
        const wa = g.whatsapp || {};
        c('gw-wa-enabled', wa.enabled);
        v('gw-wa-phone', wa.recipient_phone);
        v('gw-wa-phone-id', wa.phone_number_id);
        v('gw-wa-url', wa.api_url);
        v('gw-wa-token', wa.api_token);
        v('gw-wa-user-phone', wa.user_phone || wa.qr_paired_number || wa.recipient_phone || '');
        c('gw-wa-strict-user', wa.only_user_number !== false);
        setWhatsAppMode(wa.mode || 'api');
        const waStatusEl = document.getElementById('gw-wa-qr-status');
        const qrBox = document.getElementById('gw-wa-qr-box');
        if (waStatusEl) {
          if (wa.qr_paired) {
            waStatusEl.innerText = `LINKED: +${wa.qr_paired_number || 'CONNECTED'}`;
            waStatusEl.className = 'text-[9px] px-2 py-0.5 rounded font-bold uppercase bg-emerald-950 text-emerald-300 border border-emerald-700';
            if (qrBox && (!qrBox.querySelector('.text-emerald-400') || !qrBox.innerHTML.includes(wa.qr_paired_number))) {
              qrBox.innerHTML = `<div class="flex flex-col items-center justify-center p-3 text-emerald-400 font-mono text-center"><span class="text-3xl mb-1">✓</span><span class="text-xs font-bold">WhatsApp Linked!</span><span class="text-[11px] text-emerald-300 mt-1">+${wa.qr_paired_number || ''}</span></div>`;
            }
          } else {
            waStatusEl.innerText = 'UNPAIRED';
            waStatusEl.className = 'text-[9px] px-2 py-0.5 rounded font-bold uppercase bg-slate-800 text-slate-400 border border-slate-700';
          }
        }

        // Google Drive
        const gd = g.google_drive || {};
        c('gw-gd-enabled', gd.enabled);
        v('gw-gd-auth-type', gd.auth_type || 'service_account');
        v('gw-gd-sa-json', gd.service_account_json);
        v('gw-gd-api-key', gd.api_key);
        v('gw-gd-folder', gd.target_folder_id);
        c('gw-gd-auto-sync', gd.auto_sync_deliverables !== false);
        toggleGoogleDriveAuthFields();

        // Email
        c('gw-em-enabled', g.email?.enabled);
        c('gw-em-strict', g.email?.only_user_email !== false);
        v('gw-em-host', g.email?.smtp_host);
        v('gw-em-port', g.email?.smtp_port);
        v('gw-em-sec', g.email?.security);
        v('gw-em-user', g.email?.username);
        v('gw-em-pass', g.email?.password);
        v('gw-em-from', g.email?.from_addr);
        v('gw-em-to', g.email?.to_addr);

        // Webhook
        c('gw-wh-enabled', g.webhook?.enabled);
        v('gw-wh-url', g.webhook?.url);
        v('gw-wh-token', g.webhook?.bearer_token);

        // Triggers
        c('gw-trg-mention', g.triggers?.on_user_mention);
        c('gw-trg-task-start', g.triggers?.on_task_start);
        c('gw-trg-task-progress', g.triggers?.on_task_progress);
        c('gw-trg-task', g.triggers?.on_task_failure);
        c('gw-trg-task-success', g.triggers?.on_task_success);
        c('gw-trg-disk', g.triggers?.on_disk_warning);
        c('gw-trg-away', g.triggers?.only_when_disconnected);
      } catch (e) { setMsg('gw-save-msg', 'Failed to load: ' + e.message, false); }
    }

    function collectGateways() {
      const v = id => { const el = document.getElementById(id); return el ? el.value : ''; };
      const c = id => { const el = document.getElementById(id); return el ? el.checked : false; };
      return {
        omnichannel: {
          enabled: c('gw-omni-enabled'),
          routing_mode: currentOmnichannelMode,
          dispatcher_agent: v('gw-omni-disp-agent') || 'Chroma',
          dispatcher_model: v('gw-omni-disp-model') || 'gemini-2.5-flash',
          dedicated_agent: v('gw-omni-ded-agent') || 'Solaris',
          dedicated_model: v('gw-omni-ded-model') || '',
          sync_room_id: v('gw-omni-room') || 'general',
          auto_reply_channels: c('gw-omni-autoreply'),
          auto_send_deliverables: c('gw-omni-autofiles'),
          strict_operator_only: c('gw-omni-strict')
        },
        telegram: {
          enabled: c('gw-tg-enabled'),
          only_user_chat_id: c('gw-tg-strict'),
          bot_token: v('gw-tg-token'),
          chat_id: v('gw-tg-chat')
        },
        whatsapp: {
          enabled: c('gw-wa-enabled'),
          mode: currentWhatsAppMode,
          user_phone: v('gw-wa-user-phone'),
          only_user_number: c('gw-wa-strict-user'),
          recipient_phone: v('gw-wa-phone'),
          phone_number_id: v('gw-wa-phone-id'),
          api_url: v('gw-wa-url'),
          api_token: v('gw-wa-token')
        },
        google_drive: {
          enabled: c('gw-gd-enabled'),
          auth_type: v('gw-gd-auth-type') || 'service_account',
          service_account_json: v('gw-gd-sa-json'),
          api_key: v('gw-gd-api-key'),
          target_folder_id: v('gw-gd-folder'),
          auto_sync_deliverables: c('gw-gd-auto-sync')
        },
        email: {
          enabled: c('gw-em-enabled'),
          only_user_email: c('gw-em-strict'),
          smtp_host: v('gw-em-host'),
          smtp_port: parseInt(v('gw-em-port'), 10) || 587,
          security: v('gw-em-sec'),
          username: v('gw-em-user'),
          password: v('gw-em-pass'),
          from_addr: v('gw-em-from'),
          to_addr: v('gw-em-to')
        },
        webhook: { enabled: c('gw-wh-enabled'), url: v('gw-wh-url'), bearer_token: v('gw-wh-token') },
        triggers: {
          on_user_mention: c('gw-trg-mention'),
          on_task_start: c('gw-trg-task-start'),
          on_task_progress: c('gw-trg-task-progress'),
          on_task_failure: c('gw-trg-task'),
          on_task_success: c('gw-trg-task-success'),
          on_disk_warning: c('gw-trg-disk'),
          only_when_disconnected: c('gw-trg-away')
        }
      };
    }

    async function saveGateways(quiet) {
      try {
        await sysJson('/api/system/gateways', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(collectGateways()) });
        if (!quiet) setMsg('gw-save-msg', 'Gateways saved ✓', true);
        await loadGateways();
        return true;
      } catch (e) { setMsg('gw-save-msg', e.message, false); return false; }
    }

    async function testGateway(channel) {
      setMsg(`gw-msg-${channel}`, 'Saving & verifying…', null);
      if (!(await saveGateways(true))) { setMsg(`gw-msg-${channel}`, 'Fix the form errors first', false); return; }
      try {
        const r = await sysJson(`/api/system/gateways/${channel}/test`, { method: 'POST' });
        setMsg(`gw-msg-${channel}`, r.ok ? (r.message || 'Verified ✓') : 'Failed: ' + r.error, !!r.ok);
      } catch (e) { setMsg(`gw-msg-${channel}`, e.message, false); }
    }

    function usePairedAsUserNumber() {
      const waStatusEl = document.getElementById('gw-wa-qr-status');
      const userPhoneEl = document.getElementById('gw-wa-user-phone');
      if (!userPhoneEl) return;
      let num = '';
      if (waStatusEl && waStatusEl.innerText.includes('+')) {
        num = waStatusEl.innerText.split('+')[1].trim();
      }
      if (!num) {
        num = prompt('Enter Operator WhatsApp Phone Number (e.g. 62812345678):') || '';
      }
      if (num) {
        userPhoneEl.value = num.replace(/\D/g, '');
        saveGateways(false);
      }
    }

    let _tgQrPollInterval = null;

    async function generateTelegramQR() {
      const tokenInput = document.getElementById('gw-tg-token');
      const qrBox = document.getElementById('gw-tg-qr-box');
      const badgeEl = document.getElementById('gw-tg-bot-badge');
      const linkContainer = document.getElementById('gw-tg-link-container');
      const linkEl = document.getElementById('gw-tg-link');
      const linkText = document.getElementById('gw-tg-link-text');
      const codeBanner = document.getElementById('gw-tg-code-banner');
      const codeVal = document.getElementById('gw-tg-code-val');

      const token = (tokenInput ? tokenInput.value : '').trim();
      if (!token) {
        setMsg('gw-msg-telegram', 'Please enter your Telegram Bot Token first.', false);
        if (tokenInput) tokenInput.focus();
        return;
      }

      if (_tgQrPollInterval) {
        clearInterval(_tgQrPollInterval);
        _tgQrPollInterval = null;
      }

      if (qrBox) {
        qrBox.innerHTML = '<span class="text-sky-400 text-[10px] font-mono animate-pulse">Querying Telegram…</span>';
      }
      setMsg('gw-msg-telegram', 'Generating pairing code &amp; QR…', null);

      try {
        const res = await sysJson('/api/system/gateways/telegram/qr', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bot_token: token })
        });

        if (res.ok) {
          if (res.qr_svg && qrBox) {
            qrBox.innerHTML = res.qr_svg;
          }
          if (badgeEl) {
            badgeEl.innerText = `@${res.bot_username || res.bot_name}`;
            badgeEl.classList.remove('hidden');
          }
          if (codeBanner && codeVal && res.pairing_code) {
            codeVal.innerText = res.pairing_code;
            codeBanner.classList.remove('hidden');
          }
          if (linkContainer && linkEl && linkText) {
            linkEl.href = res.bot_url;
            linkText.innerText = `Open @${res.bot_username} in Telegram (Code: ${res.pairing_code || ''})`;
            linkContainer.classList.remove('hidden');
          }
          setMsg('gw-msg-telegram', `Code: ${res.pairing_code}. Waiting for you to tap START in Telegram…`, null);

          // Auto-poll every 2.5 seconds to auto-detect when the user scans/starts the bot!
          let pollAttempts = 0;
          _tgQrPollInterval = setInterval(async () => {
            pollAttempts++;
            if (pollAttempts > 45) { // 45 * 2.5s = ~110 seconds
              clearInterval(_tgQrPollInterval);
              _tgQrPollInterval = null;
              return;
            }
            try {
              const checkRes = await sysJson('/api/system/gateways/telegram/detect-chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ bot_token: token })
              });
              if (checkRes.ok && checkRes.chat_id) {
                clearInterval(_tgQrPollInterval);
                _tgQrPollInterval = null;
                const chatInput = document.getElementById('gw-tg-chat');
                if (chatInput) chatInput.value = checkRes.chat_id;
                const tgEnabled = document.getElementById('gw-tg-enabled');
                if (tgEnabled) tgEnabled.checked = true;
                if (qrBox) {
                  qrBox.innerHTML = `<div class="flex flex-col items-center justify-center p-2 text-emerald-400 font-mono text-center"><span class="text-3xl mb-1">✓</span><span class="text-xs font-bold">Telegram Paired!</span><span class="text-[10px] text-emerald-300 mt-1">ID: ${checkRes.chat_id}</span></div>`;
                }
                setMsg('gw-msg-telegram', `Auto-paired with ${checkRes.user_label || 'Operator'} (ID: ${checkRes.chat_id}) ✓`, true);
                await loadGateways();
              }
            } catch (_) {}
          }, 2500);

        } else {
          throw new Error(res.detail || 'Failed to generate QR');
        }
      } catch (e) {
        if (qrBox) {
          qrBox.innerHTML = `<span class="text-rose-400 text-[9px] font-mono text-center p-1">${sysEsc(e.message)}</span>`;
        }
        setMsg('gw-msg-telegram', e.message, false);
      }
    }

    async function detectTelegramChatId() {
      const tokenInput = document.getElementById('gw-tg-token');
      const chatInput = document.getElementById('gw-tg-chat');
      const qrBox = document.getElementById('gw-tg-qr-box');
      const token = (tokenInput ? tokenInput.value : '').trim();

      setMsg('gw-msg-telegram', 'Checking recent bot messages…', null);

      try {
        const res = await sysJson('/api/system/gateways/telegram/detect-chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bot_token: token })
        });

        if (res.ok && res.chat_id) {
          if (chatInput) chatInput.value = res.chat_id;
          const tgEnabled = document.getElementById('gw-tg-enabled');
          if (tgEnabled) tgEnabled.checked = true;
          if (qrBox) {
            qrBox.innerHTML = `<div class="flex flex-col items-center justify-center p-2 text-emerald-400 font-mono text-center"><span class="text-3xl mb-1">✓</span><span class="text-xs font-bold">Telegram Paired!</span><span class="text-[10px] text-emerald-300 mt-1">ID: ${res.chat_id}</span></div>`;
          }
          setMsg('gw-msg-telegram', res.message || `Detected operator Chat ID: ${res.chat_id} ✓`, true);
          await loadGateways();
        } else {
          setMsg('gw-msg-telegram', res.message || 'No recent messages found. Tap START on Telegram first!', false);
        }
      } catch (e) {
        setMsg('gw-msg-telegram', e.message, false);
      }
    }

    window.generateTelegramQR = generateTelegramQR;
    window.detectTelegramChatId = detectTelegramChatId;
    window.usePairedAsUserNumber = usePairedAsUserNumber;
    window.setOmnichannelRoutingMode = setOmnichannelRoutingMode;
    window.onOmniDispatcherAgentChange = onOmniDispatcherAgentChange;
    window.onOmniDedicatedAgentChange = onOmniDedicatedAgentChange;
    window.loadOmnichannelOptions = loadOmnichannelOptions;
    window.loadSystemStorage = loadSystemStorage;
    window.saveStoragePolicy = saveStoragePolicy;
    window.previewStorageCleanup = previewStorageCleanup;
    window.runStorageCleanup = runStorageCleanup;
    window.archiveRoom = archiveRoom;
    window.downloadArchive = downloadArchive;
    window.deleteArchive = deleteArchive;
    window.loadGateways = loadGateways;
    window.saveGateways = saveGateways;
    window.testGateway = testGateway;
    window.setWhatsAppMode = setWhatsAppMode;
    window.toggleGoogleDriveAuthFields = toggleGoogleDriveAuthFields;
    window.requestWhatsAppQR = requestWhatsAppQR;
    window.confirmWhatsAppPairingPrompt = confirmWhatsAppPairingPrompt;
    window.disconnectWhatsAppQR = disconnectWhatsAppQR;


    // --- Safe In-App Git Updater & What's New ---
    async function checkNexusDeskUpdates() {
      const badge = document.getElementById('updater-status-badge');
      const box = document.getElementById('updater-commits-box');
      if (badge) badge.textContent = 'Checking...';
      try {
        const res = await fetch('/api/system/updates/check');
        const data = await res.json();
        if (!data.ok) {
          if (badge) badge.textContent = `Error: ${data.error || 'Failed'}`;
          return;
        }
        if (data.available) {
          if (badge) {
            badge.textContent = `⬆ ${data.behind_count} update${data.behind_count === 1 ? '' : 's'} available (${data.current_commit} → ${data.remote_commit})`;
            badge.className = 'text-[10px] px-2 py-0.5 rounded bg-amber-950 border border-amber-700 text-amber-300 font-mono font-bold';
          }
          if (box && Array.isArray(data.incoming_commits) && data.incoming_commits.length > 0) {
            box.textContent = 'Incoming commits:\n' + data.incoming_commits.join('\n');
            box.classList.remove('hidden');
          }
        } else {
          if (badge) {
            badge.textContent = `✓ Up to date (${data.current_commit})`;
            badge.className = 'text-[10px] px-2 py-0.5 rounded bg-emerald-950 border border-emerald-700 text-emerald-300 font-mono';
          }
          if (box) box.classList.add('hidden');
        }
      } catch (e) {
        if (badge) badge.textContent = 'Check failed';
      }
    }

    let _updaterRestartTimer = null;

    function cancelNexusDeskAutoRestart() {
      if (_updaterRestartTimer) {
        clearInterval(_updaterRestartTimer);
        _updaterRestartTimer = null;
      }
      const badge = document.getElementById('updater-status-badge');
      if (badge) badge.textContent = '✓ Updated (Auto-restart cancelled)';
      const ctrl = document.getElementById('updater-restart-controls');
      if (ctrl) ctrl.innerHTML = '<span class="text-slate-400">Auto-restart cancelled. Restart manually when ready.</span>';
    }

    async function triggerNexusDeskRestartNow() {
      if (_updaterRestartTimer) {
        clearInterval(_updaterRestartTimer);
        _updaterRestartTimer = null;
      }
      const badge = document.getElementById('updater-status-badge');
      if (badge) badge.textContent = 'Restarting NexusDesk...';
      try {
        await fetch('/api/system/restart', { method: 'POST' });
      } catch (_) {}
      setTimeout(() => location.reload(), 4500);
    }

    async function applyNexusDeskUpdate() {
      if (!confirm('Pull latest updates from GitHub (git pull --ff-only), install dependencies, and rebuild frontend?')) return;
      if (_updaterRestartTimer) {
        clearInterval(_updaterRestartTimer);
        _updaterRestartTimer = null;
      }
      const badge = document.getElementById('updater-status-badge');
      const box = document.getElementById('updater-commits-box');
      if (badge) badge.textContent = 'Pulling & rebuilding...';
      try {
        const res = await fetch('/api/system/updates/apply', { method: 'POST' });
        const data = await res.json();
        if (!res.ok) {
          if (badge) badge.textContent = `Blocked: ${data.detail || 'Update failed'}`;
          return;
        }
        let sec = 30;
        if (badge) {
          badge.textContent = `✓ Updated! Restarting in ${sec}s...`;
          badge.className = 'text-[10px] px-2 py-0.5 rounded bg-emerald-950 border border-emerald-700 text-emerald-300 font-mono font-bold';
        }
        if (box) {
          const safeOut = (data.output || 'Updated.').replace(/</g, '&lt;');
          box.innerHTML = `<pre class="whitespace-pre-wrap">${safeOut}</pre>` +
            `<div id="updater-restart-controls" class="mt-2 pt-2 border-t border-slate-800 flex items-center gap-2 flex-wrap">` +
            `<span class="text-emerald-300">Auto-restarting service in <strong id="updater-countdown">${sec}</strong>s...</span>` +
            `<button type="button" onclick="cancelNexusDeskAutoRestart()" class="px-2 py-0.5 rounded bg-rose-950 hover:bg-rose-900 border border-rose-700 text-rose-200 font-mono text-[10px]">Cancel Restart</button>` +
            `<button type="button" onclick="triggerNexusDeskRestartNow()" class="px-2 py-0.5 rounded bg-emerald-950 hover:bg-emerald-900 border border-emerald-700 text-emerald-200 font-mono text-[10px]">Restart Now</button>` +
            `</div>`;
          box.classList.remove('hidden');
        }
        _updaterRestartTimer = setInterval(() => {
          sec -= 1;
          const cd = document.getElementById('updater-countdown');
          if (cd) cd.textContent = String(Math.max(sec, 0));
          if (badge) badge.textContent = `✓ Updated! Restarting in ${Math.max(sec, 0)}s...`;
          if (sec <= 0) {
            triggerNexusDeskRestartNow();
          }
        }, 1000);
      } catch (e) {
        if (badge) badge.textContent = 'Update failed';
      }
    }

    async function toggleWhatsNewChangelog() {
      const el = document.getElementById('updater-changelog-box');
      if (!el) return;
      if (!el.classList.contains('hidden')) {
        el.classList.add('hidden');
        return;
      }
      el.textContent = 'Loading CHANGELOG.md...';
      el.classList.remove('hidden');
      try {
        const res = await fetch('/api/system/updates/changelog');
        const data = await res.json();
        el.textContent = data.content || 'No changelog available.';
      } catch (e) {
        el.textContent = 'Failed to load CHANGELOG.md';
      }
    }

    // --- Outbound Proxy Pool & Residential Routing (BL-SYS-12) ---
    let systemProxyProfiles = [];

    function _escProxyHtml(s) {
      return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function setProxyPoolMsg(text, ok) {
      const el = document.getElementById('proxy-pool-msg');
      if (!el) return;
      el.textContent = text || '';
      el.className = `text-[11px] font-mono ${ok === true ? 'text-emerald-400' : (ok === false ? 'text-rose-400' : 'text-slate-400')}`;
    }

    async function loadSystemProxySettings() {
      try {
        const res = await fetch('/api/system/proxy');
        if (!res.ok) return;
        const cfg = await res.json();
        const enEl = document.getElementById('proxy-pool-enabled');
        const modeEl = document.getElementById('proxy-pool-mode');
        const stratEl = document.getElementById('proxy-pool-strategy');
        const domEl = document.getElementById('proxy-pool-domains');
        const noPxEl = document.getElementById('proxy-pool-noproxy');
        const byLlmEl = document.getElementById('proxy-pool-bypass-llm');
        if (enEl) enEl.checked = Boolean(cfg.enabled);
        if (modeEl) modeEl.value = cfg.mode || 'on_demand';
        if (stratEl) stratEl.value = cfg.strategy || 'failover';
        if (domEl) domEl.value = cfg.proxy_domains || '';
        if (noPxEl) noPxEl.value = cfg.no_proxy || '';
        if (byLlmEl) byLlmEl.checked = cfg.bypass_llm_apis !== false;
        systemProxyProfiles = Array.isArray(cfg.profiles) ? cfg.profiles.map(p => ({ ...p })) : [];
        renderSystemProxyProfiles();
      } catch (e) {
        setProxyPoolMsg('Failed to load proxy settings', false);
      }
    }

    function renderSystemProxyProfiles() {
      const listEl = document.getElementById('proxy-profiles-list');
      if (!listEl) return;
      if (!systemProxyProfiles.length) {
        listEl.innerHTML = `<div class="px-3.5 py-3 rounded-xl bg-[#090b0f] border border-white/[0.06] text-xs font-mono text-slate-500">
          No proxy profiles configured yet. Click "+ Add Profile" to add an HTTP, SOCKS5H, or WebSocket proxy.
        </div>`;
        return;
      }
      listEl.innerHTML = systemProxyProfiles.map((p, idx) => {
        const proto = String(p.protocol || 'http').toUpperCase();
        const dotCls = !p.enabled ? 'bg-slate-600' : (p.healthy === false ? 'bg-amber-400' : 'bg-emerald-400');
        const protoCls = (proto === 'WS' || proto === 'WSS')
          ? 'bg-purple-950/70 text-purple-300 border-purple-700/60'
          : (proto === 'SOCKS5H' ? 'bg-cyan-950/70 text-cyan-300 border-cyan-700/60' : 'bg-slate-800 text-slate-300 border-slate-700');
        const metaBits = [
          p.country ? `🌍 ${p.country}` : '',
          p.session_mode === 'sticky' ? 'Sticky' : 'Rotating',
          `P${p.priority || 1} · Wt ${p.weight || 50}`,
          p.last_latency_ms ? `${p.last_latency_ms}ms` : '',
          p.last_exit_ip ? `Exit ${p.last_exit_ip}` : '',
          `${p.requests || 0} req · ${p.errors || 0} err`,
          p.insecure ? 'Self-signed TLS' : '',
          p.has_password ? '🔒 Auth' : (p.username ? '👤 User' : '')
        ].filter(Boolean).join(' · ');
        return `<div class="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-xl bg-[#090b0f] border border-white/[0.08] text-xs font-mono">
          <div class="flex items-center gap-2.5 min-w-0 flex-1">
            <span class="w-2 h-2 rounded-full ${dotCls} shrink-0" title="${p.enabled ? (p.healthy === false ? 'Cooldown' : 'Healthy') : 'Disabled'}"></span>
            <div class="min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="font-semibold text-white truncate">${_escProxyHtml(p.name)}</span>
                <span class="text-[9.5px] px-1.5 py-0.2 rounded border font-bold ${protoCls}">${_escProxyHtml(proto)}</span>
                <span class="text-[11px] text-slate-400 truncate">${_escProxyHtml(p.endpoint)}</span>
              </div>
              <div class="text-[10px] text-slate-500 mt-0.5 truncate">${_escProxyHtml(metaBits)}</div>
            </div>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <span id="px-test-res-${idx}" class="text-[10px] font-mono text-slate-400"></span>
            <button type="button" onclick="testSystemProxyProfile(${idx})" class="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-cyan-800/70 text-cyan-300 text-[10.5px] cursor-pointer transition">Test</button>
            <button type="button" onclick="openProxyProfileForm(${idx})" class="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 text-[10.5px] cursor-pointer transition">Edit</button>
            <button type="button" onclick="deleteProxyProfile(${idx})" class="px-2 py-1 rounded-lg bg-rose-950/60 hover:bg-rose-900 border border-rose-800/70 text-rose-300 text-[10.5px] cursor-pointer transition">✕</button>
          </div>
        </div>`;
      }).join('');
    }

    function openProxyProfileForm(idx) {
      const ed = document.getElementById('proxy-profile-editor');
      const title = document.getElementById('proxy-profile-editor-title');
      if (!ed) return;
      const isEdit = typeof idx === 'number' && systemProxyProfiles[idx];
      const p = isEdit ? systemProxyProfiles[idx] : {};
      if (title) title.textContent = isEdit ? `Edit Proxy Profile: ${p.name}` : 'Add Proxy Profile';
      document.getElementById('px-edit-id').value = p.id || '';
      document.getElementById('px-edit-name').value = p.name || '';
      document.getElementById('px-edit-protocol').value = p.protocol || 'http';
      document.getElementById('px-edit-endpoint').value = p.endpoint || '';
      document.getElementById('px-edit-username').value = p.username || '';
      document.getElementById('px-edit-password').value = '';
      document.getElementById('px-edit-password').placeholder = p.has_password ? '•••••••• (saved; leave blank to keep)' : 'Optional password';
      document.getElementById('px-edit-country').value = p.country || '';
      document.getElementById('px-edit-session').value = p.session_mode || 'rotating';
      document.getElementById('px-edit-priority').value = p.priority || (systemProxyProfiles.length + 1);
      document.getElementById('px-edit-weight').value = p.weight || 50;
      document.getElementById('px-edit-enabled').checked = p.enabled !== false;
      const insEl = document.getElementById('px-edit-insecure');
      if (insEl) insEl.checked = Boolean(p.insecure);
      ed.dataset.editIndex = isEdit ? String(idx) : '-1';
      ed.classList.remove('hidden');
    }

    function closeProxyProfileForm() {
      const ed = document.getElementById('proxy-profile-editor');
      if (ed) ed.classList.add('hidden');
    }

    function applyProxyProfileForm() {
      const ed = document.getElementById('proxy-profile-editor');
      const editIdx = ed ? parseInt(ed.dataset.editIndex || '-1', 10) : -1;
      const name = (document.getElementById('px-edit-name').value || '').trim();
      const endpoint = (document.getElementById('px-edit-endpoint').value || '').trim();
      if (!name || !endpoint) {
        setProxyPoolMsg('Profile name and endpoint are required.', false);
        return;
      }
      const pwVal = document.getElementById('px-edit-password').value;
      const prev = editIdx >= 0 ? (systemProxyProfiles[editIdx] || {}) : {};
      const item = {
        id: document.getElementById('px-edit-id').value || prev.id || '',
        name,
        protocol: document.getElementById('px-edit-protocol').value || 'http',
        endpoint,
        username: (document.getElementById('px-edit-username').value || '').trim(),
        password: pwVal || undefined,
        has_password: Boolean(pwVal || prev.has_password),
        country: (document.getElementById('px-edit-country').value || '').trim().toUpperCase(),
        session_mode: document.getElementById('px-edit-session').value || 'rotating',
        priority: parseInt(document.getElementById('px-edit-priority').value || '1', 10) || 1,
        weight: parseInt(document.getElementById('px-edit-weight').value || '50', 10) || 50,
        enabled: document.getElementById('px-edit-enabled').checked,
        insecure: Boolean(document.getElementById('px-edit-insecure')?.checked),
        healthy: prev.healthy !== false,
      };
      if (editIdx >= 0 && systemProxyProfiles[editIdx]) systemProxyProfiles[editIdx] = item;
      else systemProxyProfiles.push(item);
      closeProxyProfileForm();
      renderSystemProxyProfiles();
      setProxyPoolMsg('Profile staged — click "Save Pool" to persist.', null);
    }

    function deleteProxyProfile(idx) {
      if (!systemProxyProfiles[idx]) return;
      systemProxyProfiles.splice(idx, 1);
      renderSystemProxyProfiles();
      setProxyPoolMsg('Profile removed — click "Save Pool" to persist.', null);
    }

    async function saveSystemProxySettings() {
      const btn = document.getElementById('btn-save-proxy-pool');
      if (btn) btn.disabled = true;
      setProxyPoolMsg('Saving...', null);
      try {
        const payload = {
          enabled: Boolean(document.getElementById('proxy-pool-enabled')?.checked),
          mode: document.getElementById('proxy-pool-mode')?.value || 'on_demand',
          strategy: document.getElementById('proxy-pool-strategy')?.value || 'failover',
          proxy_domains: (document.getElementById('proxy-pool-domains')?.value || '').trim(),
          no_proxy: (document.getElementById('proxy-pool-noproxy')?.value || '').trim(),
          bypass_llm_apis: Boolean(document.getElementById('proxy-pool-bypass-llm')?.checked),
          profiles: systemProxyProfiles,
        };
        const res = await fetch('/api/system/proxy', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || 'Save failed');
        systemProxyProfiles = (data.config && data.config.profiles) ? data.config.profiles : systemProxyProfiles;
        renderSystemProxyProfiles();
        setProxyPoolMsg('Proxy pool saved ✓', true);
      } catch (e) {
        setProxyPoolMsg(e.message || 'Save failed', false);
      } finally {
        if (btn) btn.disabled = false;
      }
    }

    async function testSystemProxyProfile(idx) {
      const p = systemProxyProfiles[idx];
      if (!p) return;
      const resEl = document.getElementById(`px-test-res-${idx}`);
      if (resEl) { resEl.textContent = 'Testing...'; resEl.className = 'text-[10px] font-mono text-cyan-300'; }
      try {
        const res = await fetch('/api/system/proxy/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(p),
        });
        const data = await res.json();
        if (data.ok) {
          p.healthy = true;
          p.last_latency_ms = data.latency_ms;
          p.last_exit_ip = data.exit_ip;
          if (resEl) {
            resEl.textContent = `✓ ${data.exit_ip || 'OK'} (${data.latency_ms || 0}ms)`;
            resEl.className = 'text-[10px] font-mono text-emerald-400';
          }
        } else {
          p.healthy = false;
          if (resEl) {
            resEl.textContent = `✕ ${(data.detail || 'Failed').slice(0, 48)}`;
            resEl.className = 'text-[10px] font-mono text-rose-400';
          }
        }
      } catch (e) {
        if (resEl) { resEl.textContent = '✕ Network error'; resEl.className = 'text-[10px] font-mono text-rose-400'; }
      }
    }

    async function resetSystemProxyMetrics() {
      try {
        const res = await fetch('/api/system/proxy/metrics/reset', { method: 'POST' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || 'Reset failed');
        systemProxyProfiles = (data.config && data.config.profiles) ? data.config.profiles : systemProxyProfiles;
        renderSystemProxyProfiles();
        setProxyPoolMsg('Metrics reset ✓', true);
      } catch (e) {
        setProxyPoolMsg(e.message || 'Reset failed', false);
      }
    }

    window.loadSystemProxySettings = loadSystemProxySettings;
    window.resetSystemProxyMetrics = resetSystemProxyMetrics;
    window.openProxyProfileForm = openProxyProfileForm;
    window.closeProxyProfileForm = closeProxyProfileForm;
    window.applyProxyProfileForm = applyProxyProfileForm;
    window.deleteProxyProfile = deleteProxyProfile;
    window.saveSystemProxySettings = saveSystemProxySettings;
    window.testSystemProxyProfile = testSystemProxyProfile;
