    function formatLocationBadge(loc) {
      if (!loc) return 'Desk #1';
      return loc
        .replace('Executive Suite', 'Suite')
        .replace('Main Operations', 'Ops')
        .replace('Bullpen Desk', 'Bullpen')
        .replace('Slot ', '#');
    }

    function formatModelDisplay(modelName) {
      if (!modelName) return 'Default';
      const clean = modelName.replace(/\s*\(Default\)$/i, '');
      const parts = clean.split('/');
      const base = parts[parts.length - 1];
      if (/nemotron.*340b/i.test(base)) return 'Nemotron 340B';
      if (/gpt-oss-120b/i.test(base)) return 'GPT-OSS 120B';
      if (/llama-3\.3-70b/i.test(base)) return 'Llama 3.3 70B';
      if (/deepseek-v3/i.test(base)) return 'DeepSeek-V3';
      if (/deepseek-v4/i.test(base)) return 'DeepSeek-V4.1';
      if (/claude-3-7-sonnet/i.test(base)) return 'Claude 3.7';
      if (/claude-3-5-sonnet/i.test(base)) return 'Claude 3.5';
      if (/claude-sonnet-5/i.test(base) || /claude-opus-5/i.test(base)) return 'Claude Sonnet 5.5';
      if (/gemini-3\.8-flash/i.test(base) || /gemini.*3\.8/i.test(base)) return 'Gemini 3.8 Flash';
      if (/gemini-4/i.test(base) || /argon/i.test(base)) return 'Gemini 4.0';
      if (/mimo-v2\.6-flash/i.test(base) || /mimo.*flash/i.test(base)) return 'Mimo Flash (Free)';
      if (/laguna/i.test(base)) return 'Laguna S-2.1';
      return base.length > 17 ? base.slice(0, 15) + '…' : base;
    }

    // --- Cross-Fleet Search & Filter State (BL-EVO-60) ---
    let __rosterAllFleetsCache = null;
    let __rosterAllFleetsLoading = false;
    let __rosterTypeFilter = 'all';

    async function ensureAllFleetsLoadedForRoster(force = false) {
      if (__rosterAllFleetsLoading) return;
      if (__rosterAllFleetsCache && !force) return;
      __rosterAllFleetsLoading = true;
      try {
        const res = await fetch('/api/fleet');
        if (res.ok) {
          const data = await res.json();
          __rosterAllFleetsCache = data || {};
          populateRosterFleetFilter();
        }
      } catch (_) {}
      __rosterAllFleetsLoading = false;
      renderFleetRoster();
    }

    function populateRosterFleetFilter() {
      const sel = document.getElementById('roster-fleet-filter');
      if (!sel || !__rosterAllFleetsCache) return;
      const prev = sel.value || 'current';
      const fleetKeys = Object.keys(__rosterAllFleetsCache).sort();
      sel.innerHTML = `<option value="current">Current Fleet</option><option value="all">All Fleets (${fleetKeys.length})</option>` +
        fleetKeys.map(k => {
          const lbl = (__rosterAllFleetsCache[k]?.label || k).replace(/</g, '&lt;');
          return `<option value="${k}">${lbl}</option>`;
        }).join('');
      if (Array.from(sel.options).some(o => o.value === prev)) sel.value = prev;
    }

    function setRosterTypeFilter(mode) {
      __rosterTypeFilter = mode || 'all';
      document.querySelectorAll('.roster-type-chip').forEach(btn => {
        const active = btn.dataset.rosterScope === __rosterTypeFilter;
        btn.classList.toggle('bg-white/[0.12]', active);
        btn.classList.toggle('text-white', active);
        btn.classList.toggle('border-white/[0.15]', active);
        btn.classList.toggle('bg-transparent', !active);
        btn.classList.toggle('text-slate-400', !active);
        btn.classList.toggle('border-white/[0.07]', !active);
      });
      renderFleetRoster();
    }

    function onRosterFilterChange() {
      const q = (document.getElementById('roster-search-input')?.value || '').trim();
      const sel = document.getElementById('roster-fleet-filter');
      if ((q || (sel && sel.value !== 'current')) && !__rosterAllFleetsCache) {
        ensureAllFleetsLoadedForRoster(false);
      }
      renderFleetRoster();
    }

    async function crossFleetAgentAction(fleetKey, action, arg1, arg2, arg3) {
      const curr = (typeof currentInstanceKey !== 'undefined' && currentInstanceKey) ? currentInstanceKey : '';
      if (fleetKey && fleetKey !== curr && typeof switchFleetInstance === 'function') {
        await switchFleetInstance(fleetKey);
      }
      if (action === 'chat' && typeof openDirectChatWithAgent === 'function') openDirectChatWithAgent(arg1);
      else if (action === 'memory' && typeof openAgentMemory === 'function') openAgentMemory(arg1);
      else if (action === 'config') {
        if (arg2 === 'native' && typeof openEditNativeAgentModal === 'function') openEditNativeAgentModal(arg1);
        else if (typeof openEditAgentModal === 'function') openEditAgentModal(arg1);
      } else if (action === 'model' && typeof openQuickModelPickerModal === 'function') {
        openQuickModelPickerModal(arg1, arg2, arg3, fleetKey);
      }
    }

    window.setRosterTypeFilter = setRosterTypeFilter;
    window.onRosterFilterChange = onRosterFilterChange;
    window.crossFleetAgentAction = crossFleetAgentAction;

    // --- Agent Fleet Roster Renderer (Tidy Display & Clean Station Config) ---
    function renderFleetRoster() {
      const container = document.getElementById('roster-grid');
      if (!container) return;

      const searchEl = document.getElementById('roster-search-input');
      const fleetSel = document.getElementById('roster-fleet-filter');
      const countEl = document.getElementById('roster-match-count');
      const query = (searchEl?.value || '').trim().toLowerCase();
      const fleetScope = fleetSel?.value || 'current';
      const isCrossFleetMode = Boolean(query) || fleetScope === 'all' || (fleetScope !== 'current');
      const currFleet = (typeof currentInstanceKey !== 'undefined' && currentInstanceKey) ? currentInstanceKey : '';

      if (isCrossFleetMode && !__rosterAllFleetsCache && !__rosterAllFleetsLoading) {
        ensureAllFleetsLoadedForRoster(false);
      }

      if (isCrossFleetMode && __rosterAllFleetsCache) {
        let pool = [];
        Object.entries(__rosterAllFleetsCache).forEach(([fKey, fData]) => {
          if (fleetScope !== 'current' && fleetScope !== 'all' && fKey !== fleetScope) return;
          if (!query && fleetScope === 'current' && fKey !== currFleet) return;
          const fLabel = fData?.label || fKey;
          (fData?.agents || []).forEach(a => {
            pool.push({
              ...a,
              id: a.id || (a.name || '').toLowerCase(),
              fleetKey: fKey,
              fleetLabel: fLabel,
              engine: (a.engine || 'hermes').toLowerCase(),
            });
          });
        });
        if (__rosterTypeFilter === 'native') pool = pool.filter(a => a.engine === 'native');
        else if (__rosterTypeFilter === 'cli') pool = pool.filter(a => a.engine !== 'native');
        if (query) {
          pool = pool.filter(a => {
            const hay = `${a.name || ''} ${a.id || ''} ${a.role || ''} ${a.engine || ''} ${a.model || ''} ${a.fleetKey || ''} ${a.fleetLabel || ''}`.toLowerCase();
            return hay.includes(query);
          });
        }
        const uniqueFleets = new Set(pool.map(a => a.fleetKey)).size;
        if (countEl) countEl.textContent = `${pool.length} agent${pool.length === 1 ? '' : 's'} · ${uniqueFleets} fleet${uniqueFleets === 1 ? '' : 's'}`;
        if (!pool.length) {
          container.innerHTML = `<div class="col-span-full bg-[#0d1424] border border-slate-800 rounded-2xl p-8 text-center text-xs font-mono text-slate-400">No agents matched "${query.replace(/</g, '&lt;')}" across selected fleets.</div>`;
          return;
        }
        container.innerHTML = pool.map(agent => {
          const engKey = agent.engine || 'hermes';
          const safeName = String(agent.name || '').replace(/'/g, "\\'");
          const safeId = String(agent.id || agent.name || '').replace(/'/g, "\\'");
          const safeModel = String(agent.model || '').replace(/'/g, "\\'");
          const safeFleet = String(agent.fleetKey || '').replace(/'/g, "\\'");
          const fleetLabelEsc = String(agent.fleetLabel || agent.fleetKey || '').replace(/</g, '&lt;');
          const nameEsc = String(agent.name || '').replace(/</g, '&lt;');
          const roleEsc = String(agent.role || 'Specialist Agent').replace(/</g, '&lt;');
          return `
            <div class="og-card p-5 flex flex-col justify-between group">
              <div>
                <div class="flex items-start justify-between gap-3 mb-3">
                  <div class="flex items-center gap-3 min-w-0">
                    <div onclick="crossFleetAgentAction('${safeFleet}','chat','${safeName}')" class="w-10 h-10 rounded-full bg-white/[0.06] border border-white/[0.09] flex items-center justify-center font-semibold text-sm text-slate-200 shrink-0 cursor-pointer group-hover:border-white/[0.18] transition">
                      ${nameEsc.slice(0, 2)}
                    </div>
                    <div class="min-w-0">
                      <h3 onclick="crossFleetAgentAction('${safeFleet}','chat','${safeName}')" class="font-semibold text-[15px] text-slate-100 hover:text-emerald-400 transition truncate cursor-pointer tracking-tight leading-snug" title="${nameEsc}">${nameEsc}</h3>
                      <div class="flex items-center gap-1.5 mt-0.5 flex-wrap">
                        <span class="text-[10.5px] text-slate-400 bg-white/[0.04] border border-white/[0.07] px-2 py-0.2 rounded-full capitalize">${engKey}</span>
                        <span class="text-[10px] font-mono text-cyan-300 bg-cyan-950/60 border border-cyan-800/60 px-2 py-0.2 rounded-full truncate max-w-[140px]" title="Fleet: ${fleetLabelEsc}">${fleetLabelEsc}</span>
                      </div>
                    </div>
                  </div>
                </div>
                <p class="text-[13px] text-slate-400 leading-relaxed line-clamp-2 min-h-[40px] mb-4" title="${roleEsc}">${roleEsc}</p>
                <div class="pt-3 border-t border-white/[0.06] mb-3">
                  <button type="button" onclick="crossFleetAgentAction('${safeFleet}','model','${safeName}','${engKey}','${safeModel}')" class="font-mono text-[12px] text-slate-200 hover:text-emerald-300 truncate max-w-full text-left cursor-pointer transition" title="${String(agent.model || '').replace(/"/g, '&quot;')}">${formatModelDisplay(agent.model)}</button>
                </div>
              </div>
              <div class="pt-3 border-t border-white/[0.06] grid grid-cols-3 gap-1">
                <button type="button" onclick="crossFleetAgentAction('${safeFleet}','chat','${safeName}')" class="py-1.5 px-2 rounded-lg text-slate-300 hover:text-white hover:bg-white/[0.05] text-[12px] font-medium flex items-center justify-center gap-1.5 transition cursor-pointer">Chat</button>
                <button type="button" onclick="crossFleetAgentAction('${safeFleet}','memory','${safeId}')" class="py-1.5 px-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.05] text-[12px] font-medium flex items-center justify-center gap-1.5 transition cursor-pointer">Memory</button>
                <button type="button" onclick="crossFleetAgentAction('${safeFleet}','config','${engKey === 'native' ? safeId : safeName}','${engKey}')" class="py-1.5 px-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.05] text-[12px] font-medium flex items-center justify-center gap-1.5 transition cursor-pointer">Configure</button>
              </div>
            </div>
          `;
        }).join('');
        return;
      }

      if (countEl) countEl.textContent = agents ? `${agents.length} agent${agents.length === 1 ? '' : 's'}` : '';

      if (!agents || agents.length === 0) {
        container.innerHTML = `
          <div class="col-span-full bg-[#0d1424] border border-cyan-800/60 rounded-2xl p-8 text-center shadow-xl">
            <span class="text-3xl block mb-3">🏢</span>
            <h3 class="font-bold text-base text-slate-100 font-pixel mb-1">NO AGENTS REGISTERED IN ${(currentInstanceKey || 'CURRENT').toUpperCase()} FLEET</h3>
            <p class="text-xs text-slate-400 font-mono mb-5 max-w-md mx-auto">This instance is active and connected, but has 0 agents in config.yaml. 12 Bullpen workstations are ready for immediate onboarding.</p>
            <div class="flex flex-wrap items-center justify-center gap-2.5">
              <button onclick="openSpawnNativeAgentModal()" class="px-5 py-2.5 rounded-xl bg-gradient-to-r from-cyan-600 to-blue-600 hover:from-cyan-500 hover:to-blue-500 text-white text-xs font-bold font-mono transition shadow-md inline-flex items-center gap-2 cursor-pointer">
                <span>⚡</span> <span>Spawn Native Agent</span>
              </button>
              <button onclick="openCreateAgentModal()" class="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-bold font-mono transition shadow-md inline-flex items-center gap-2 cursor-pointer">
                <span>➕</span> <span>Deploy Host CLI Specialist</span>
              </button>
            </div>
          </div>
        `;
        return;
      }

      const standbyIndex = agents.length;
      const standbySlot = (standbyIndex < WORKSTATION_SLOTS.length) ? WORKSTATION_SLOTS[standbyIndex] : null;

      const fullRoster = [
        ...agents.map((a, idx) => {
          const slot = WORKSTATION_SLOTS[idx];
          return {
            ...a,
            isAssigned: true,
            location: slot ? `${slot.wing || 'Bullpen'} • Slot ${idx + 1}` : `Bullpen Desk #${idx + 1}`
          };
        })
      ];

      if (standbySlot) {
        fullRoster.push({
          id: `desk_${standbyIndex + 1}`,
          name: `Workstation #${standbyIndex + 1}`,
          role: 'Available Workstation Slot',
          color: '#f59e0b',
          isAssigned: false,
          location: `Bullpen Desk #${standbyIndex + 1} (Available)`,
          state: 'standby'
        });
      }

      container.innerHTML = fullRoster.map(agent => {
        if (!agent.isAssigned) {
          return `
            <div class="bg-[#0c1220] border-2 border-dashed border-amber-600/40 hover:border-amber-500/70 rounded-2xl p-5 flex flex-col justify-between transition-all duration-200 shadow-xl relative overflow-hidden group">
              <div class="absolute top-0 left-0 right-0 h-1 bg-amber-500/60 shadow-[0_0_8px_rgba(245,158,11,0.3)]"></div>
              <div>
                <div class="flex items-center justify-between gap-2 mb-3 pt-1">
                  <span class="px-2.5 py-0.5 rounded-md bg-amber-950/80 border border-amber-700/80 text-[9px] text-amber-300 font-mono font-bold uppercase tracking-wider shrink-0 flex items-center gap-1.5">
                    <span class="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse"></span>
                    STANDBY • AVAILABLE
                  </span>
                  <span class="text-[10px] text-slate-400 font-mono bg-slate-900/90 px-2.5 py-0.5 rounded-md border border-slate-800/90 shrink-0 whitespace-nowrap">DESK #${standbyIndex + 1}</span>
                </div>
                <div class="flex items-start gap-3 mb-3.5">
                  <div class="w-12 h-12 rounded-xl bg-amber-950/40 border border-amber-600/40 flex items-center justify-center text-xl text-amber-400 font-bold shrink-0 shadow-inner group-hover:scale-105 transition-transform">🖥️</div>
                  <div class="min-w-0 flex-1">
                    <h3 class="font-bold text-sm text-slate-100 font-sans tracking-tight">WORKSTATION #${standbyIndex + 1}</h3>
                    <p class="text-[11px] text-amber-300/80 font-mono mt-1 leading-relaxed line-clamp-2 min-h-[34px]">Reserved for fleet expansion &amp; specialist deployment.</p>
                  </div>
                </div>
                <div class="bg-[#080d18]/90 p-3 rounded-xl border border-slate-800/90 mb-4 space-y-2 font-mono text-[11px]">
                  <div class="flex justify-between items-center text-slate-400">
                    <span class="text-slate-500 text-[10px] uppercase tracking-wider">Wiring</span>
                    <span class="text-amber-300/90 font-medium text-[10px]">Ready for Connection</span>
                  </div>
                  <div class="flex justify-between items-center text-slate-400">
                    <span class="text-slate-500 text-[10px] uppercase tracking-wider">Zone</span>
                    <span class="text-slate-300 text-[10px]">${standbySlot?.wing || 'Main Operations'}</span>
                  </div>
                  <div class="flex justify-between items-center text-slate-400">
                    <span class="text-slate-500 text-[10px] uppercase tracking-wider">Supported</span>
                    <span class="text-cyan-300 text-[10px]">Native LLM Endpoint / CLI</span>
                  </div>
                </div>
              </div>
              <div class="pt-3 border-t border-slate-800/80 flex flex-col gap-2">
                <button type="button" onclick="openSpawnNativeAgentModal()" class="w-full py-2.5 px-3 rounded-lg bg-gradient-to-r from-cyan-600 to-blue-600 hover:from-cyan-500 hover:to-blue-500 text-white text-xs font-mono font-bold transition flex items-center justify-center gap-2 shadow-md cursor-pointer whitespace-nowrap">
                  <span>⚡</span> <span>Spawn Native Agent to Desk #${standbyIndex + 1}</span>
                </button>
                <button type="button" onclick="openCreateAgentModal()" class="w-full py-2 px-3 rounded-lg bg-slate-900/90 hover:bg-slate-800 border border-slate-700/80 hover:border-amber-500/60 text-slate-300 hover:text-amber-300 text-[11px] font-mono font-semibold transition flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap">
                  <span>➕</span> <span>Or Deploy Host CLI Specialist</span>
                </button>
              </div>
            </div>
          `;
        }

        const modelMatch = (agentConfigsData || []).find(cfg => cfg.name.toLowerCase() === agent.id.toLowerCase() || cfg.name.toLowerCase() === agent.name.toLowerCase());
        const memMatch = (typeof agentMemorySpecsData !== 'undefined' && Array.isArray(agentMemorySpecsData))
          ? agentMemorySpecsData.find(m => (m.name || '').toLowerCase() === agent.name.toLowerCase() || (m.name || '').toLowerCase() === agent.id.toLowerCase())
          : null;
        const directFallbacks = modelMatch ? (modelMatch.fallback_models || (modelMatch.fallback_model ? [modelMatch.fallback_model] : [])) : [];
        const globalFallbackCount = (typeof getActiveFallbackCountForAgent === 'function') ? getActiveFallbackCountForAgent(agent.name) : 0;
        const totalFallbacks = directFallbacks.length + globalFallbackCount;
        const fallbackLabel = totalFallbacks > 0
          ? `${totalFallbacks} route${totalFallbacks === 1 ? '' : 's'} (${directFallbacks.length} direct)`
          : 'Global default';

        const ctxPct = memMatch ? Math.min(Math.max(Number(memMatch.utilization_percent) || 0, 0), 100) : null;
        const ctxBarColor = !memMatch ? 'bg-slate-700'
          : (memMatch.health_color === 'emerald' ? 'bg-emerald-500' : memMatch.health_color === 'amber' ? 'bg-amber-500' : 'bg-rose-500');
        const ctxTextLabel = memMatch
          ? `${memMatch.utilization_percent}% of ${memMatch.max_context_label}`
          : 'Syncing…';
        const ctxTitle = memMatch
          ? `Active Memory: ${memMatch.total_kb} KB (~${Number(memMatch.estimated_tokens || 0).toLocaleString()} tokens) / ${memMatch.max_context_label}`
          : 'Context window utilization';

        const engKey = (agent.engine || modelMatch?.engine || 'hermes').toLowerCase();
        const defaultResolved = (window.engineDefaultsMap && window.engineDefaultsMap[engKey]) || globalModelConfig?.default || 'deepseek-ai/DeepSeek-V4.1-Flash';
        const rawModel = agent.model || modelMatch?.model || defaultResolved;
        const modelName = rawModel;
        const safeName = agent.name.replace(/'/g, "\\'");
        const safeModel = String(rawModel).replace(/'/g, "\\'");
        const safeFleet = (typeof currentInstanceKey !== 'undefined' && currentInstanceKey) ? currentInstanceKey : '';
        const engineStyles = {
          hermes: 'bg-emerald-950/80 text-emerald-300 border-emerald-700/60 shadow-[0_0_8px_rgba(16,185,129,0.15)]',
          claude: 'bg-amber-950/80 text-amber-300 border-amber-700/60 shadow-[0_0_8px_rgba(245,158,11,0.15)]',
          agy: 'bg-sky-950/80 text-sky-300 border-sky-700/60 shadow-[0_0_8px_rgba(56,189,248,0.15)]',
          opencode: 'bg-purple-950/80 text-purple-300 border-purple-700/60 shadow-[0_0_8px_rgba(168,85,247,0.15)]',
          codex: 'bg-teal-950/80 text-teal-300 border-teal-700/60 shadow-[0_0_8px_rgba(20,184,166,0.15)]',
          native: 'bg-cyan-950/90 text-cyan-200 border-cyan-500/70 shadow-[0_0_10px_rgba(6,182,212,0.28)]'
        };
        const isNativeAgent = engKey === 'native';
        const configAction = isNativeAgent
          ? `openEditNativeAgentModal('${(agent.id || safeName).replace(/'/g, "\\'")}')`
          : `openEditAgentModal('${safeName}')`;
        const engBadge = `<span class="px-2 py-0.5 rounded text-[9px] font-mono font-bold uppercase border ${engineStyles[engKey] || engineStyles.hermes}">[${engKey.toUpperCase()}]</span>`;

        let statusDotClass = 'bg-emerald-400 shadow-[0_0_6px_#10b981]';
        let statusTextClass = 'text-emerald-400';
        if (agent.state === 'sleeping') {
          statusDotClass = 'bg-purple-400 shadow-[0_0_6px_#c084fc]';
          statusTextClass = 'text-purple-300';
        } else if (agent.state === 'error') {
          statusDotClass = 'bg-rose-400 shadow-[0_0_6px_#f43f5e]';
          statusTextClass = 'text-rose-400';
        } else if (agent.state === 'gossiping' || agent.state === 'restroom') {
          statusDotClass = 'bg-amber-400 shadow-[0_0_6px_#f59e0b]';
          statusTextClass = 'text-amber-300';
        } else if (agent.state === 'briefing' || agent.state === 'conferencing') {
          statusDotClass = 'bg-cyan-400 shadow-[0_0_6px_#06b6d4]';
          statusTextClass = 'text-cyan-300';
        }

        return `
          <div class="og-card p-5 flex flex-col justify-between group">
            <div>
              <!-- Header: Monogram Avatar, Name + Quiet Engine Tag, Subtle Live Dot -->
              <div class="flex items-start justify-between gap-3 mb-3">
                <div class="flex items-center gap-3 min-w-0">
                  <div onclick="openDirectChatWithAgent('${agent.name}')" class="w-10 h-10 rounded-full bg-white/[0.06] border border-white/[0.09] flex items-center justify-center font-semibold text-sm text-slate-200 shrink-0 cursor-pointer group-hover:border-white/[0.18] transition">
                    ${agent.name.slice(0, 2)}
                  </div>
                  <div class="min-w-0">
                    <h3 onclick="openDirectChatWithAgent('${agent.name}')" class="font-semibold text-[15px] text-slate-100 hover:text-emerald-400 transition truncate cursor-pointer tracking-tight leading-snug" title="${agent.name}">${agent.name}</h3>
                    <span class="inline-block mt-0.5 text-[11px] text-slate-400 bg-white/[0.04] border border-white/[0.07] px-2 py-0.2 rounded-full capitalize">${engKey}</span>
                  </div>
                </div>
                <span class="w-2 h-2 rounded-full mt-1.5 shrink-0 ${statusDotClass}" title="${agent.state || 'active'} • ${agent.location}"></span>
              </div>

              <!-- Role Description (Clean Sans-Serif) -->
              <p class="text-[13px] text-slate-400 leading-relaxed line-clamp-2 min-h-[40px] mb-4" title="${agent.role}">
                ${agent.role}
              </p>

              <!-- Hairline Metadata Rows (Zero Nested Boxes) -->
              <div class="pt-3.5 border-t border-white/[0.06] space-y-2.5 mb-4">
                <div class="flex items-center justify-between gap-2 text-[12px]">
                  <button type="button" onclick="openQuickModelPickerModal('${safeName}', '${engKey}', '${safeModel}', '${safeFleet}')" class="font-mono text-slate-200 hover:text-emerald-300 truncate max-w-[185px] text-left cursor-pointer transition" title="Active LLM: ${modelName} — Click to switch">
                    ${formatModelDisplay(modelName)}
                  </button>
                  <button type="button" onclick="if(typeof openAgentModelModal==='function') openAgentModelModal('${safeName}'); else ${configAction};" class="text-[11.5px] text-slate-500 hover:text-slate-200 shrink-0 cursor-pointer transition" title="Edit primary model &amp; direct failover chain">
                    ${totalFallbacks > 0 ? `${totalFallbacks} fallback${totalFallbacks === 1 ? '' : 's'}` : 'Global chain'}
                  </button>
                </div>

                <!-- Ultra-Slim 3px Context Meter -->
                <div class="flex items-center gap-3" title="${ctxTitle}">
                  <div class="flex-1 h-[3px] rounded-full bg-white/[0.07] overflow-hidden">
                    <div class="h-full rounded-full ${ctxBarColor} transition-all duration-300" style="width: ${ctxPct !== null ? Math.max(ctxPct, 4) : 0}%"></div>
                  </div>
                  <span class="text-[11px] font-mono text-slate-400 shrink-0">${memMatch ? `${memMatch.utilization_percent}% · ${String(memMatch.max_context_label || '').replace(/.*\(([^)]+)\).*/, '$1') || memMatch.max_context_label}` : '—'}</span>
                </div>
              </div>
            </div>

            <!-- Quiet Ghost Footer Actions -->
            <div class="pt-3 border-t border-white/[0.06] grid grid-cols-3 gap-1">
              <button type="button" onclick="openDirectChatWithAgent('${agent.name}')" class="py-1.5 px-2 rounded-lg text-slate-300 hover:text-white hover:bg-white/[0.05] text-[12px] font-medium flex items-center justify-center gap-1.5 transition cursor-pointer" title="Open 1-on-1 Direct Chat with ${agent.name}">
                <svg class="w-3.5 h-3.5 text-slate-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
                <span>Chat</span>
              </button>
              <button type="button" onclick="openAgentMemory('${agent.id}')" class="py-1.5 px-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.05] text-[12px] font-medium flex items-center justify-center gap-1.5 transition cursor-pointer" title="Open Memory &amp; Skills for ${agent.name}">
                <svg class="w-3.5 h-3.5 text-slate-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg>
                <span>Memory</span>
              </button>
              <button type="button" onclick="${configAction}" class="py-1.5 px-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.05] text-[12px] font-medium flex items-center justify-center gap-1.5 transition cursor-pointer" title="Configure agent role, model &amp; workstation">
                <svg class="w-3.5 h-3.5 text-slate-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
                <span>Configure</span>
              </button>
            </div>
          </div>
        `;
      }).join('');
    }

    function openAgentMemory(agentId) {
      activeEditorAgent = agentId;
      switchMainTab('memory');
      loadMemoryExplorer(agentId);
    }

