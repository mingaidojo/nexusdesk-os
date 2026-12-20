    // --- Agent Station CRUD & Onboarding Logic ---
    const CRUD_ENGINE_META = {
      hermes: {
        label: 'Hermes Agent (Autonomous Shell & Gateway)',
        badge: 'GATEWAY',
        supportsFallback: true,
        promptLabel: 'Initial Persona / Directive (saved to MEMORY.md)',
        promptPlaceholder: 'Core mission instructions and behavioral tone for this specialist...',
        note: 'Full config.yaml agent with fallback model chaining and persistent MEMORY.md.'
      },
      claude: {
        label: 'Claude Code (Headless Orchestrator)',
        badge: 'CLI · CLAUDE',
        supportsFallback: false,
        promptLabel: 'System Directive / Persona (injected per turn)',
        promptPlaceholder: 'Role instructions passed to Claude Code CLI sessions...',
        note: 'Runs via local claude CLI binary. Failover is managed externally by NexusDesk.'
      },
      agy: {
        label: 'Antigravity AGY (Pair Programmer)',
        badge: 'CLI · AGY',
        supportsFallback: false,
        promptLabel: 'System Directive / Persona (injected per turn)',
        promptPlaceholder: 'Role instructions passed to Antigravity AGY CLI sessions...',
        note: 'Runs via local agy CLI binary. Uses its built-in model routing.'
      },
      opencode: {
        label: 'OpenCode (Multi-Model Agent)',
        badge: 'CLI · OPENCODE',
        supportsFallback: false,
        promptLabel: 'System Directive / Persona (injected per turn)',
        promptPlaceholder: 'Role instructions passed to OpenCode CLI sessions...',
        note: 'Runs via local opencode CLI binary. Supports provider/model slugs.'
      },
      codex: {
        label: 'OpenAI Codex (CLI Engine)',
        badge: 'CLI · CODEX',
        supportsFallback: false,
        promptLabel: 'System Directive / Persona (injected per turn)',
        promptPlaceholder: 'Role instructions passed to Codex CLI sessions...',
        note: 'Runs via local codex CLI binary. Failover is managed externally by NexusDesk.'
      }
    };

    function getCrudPreferredEngine() {
      const detected = window.detectedEnginesMap || {};
      const order = Object.keys(CRUD_ENGINE_META);
      const running = order.find(k => detected[k]?.daemon_running);
      if (running) return running;
      const installed = order.find(k => detected[k]?.installed);
      if (installed) return installed;
      if (window.detectedPrimaryEngine && CRUD_ENGINE_META[window.detectedPrimaryEngine]) {
        return window.detectedPrimaryEngine;
      }
      return 'hermes';
    }

    function populateCrudEngineOptions(selectedEngine, allowUninstalledSelected = false) {
      const select = document.getElementById('modal-crud-engine');
      if (!select) return;
      const detected = window.detectedEnginesMap || {};
      const hasDetection = Object.keys(detected).length > 0;
      const chosen = (selectedEngine || getCrudPreferredEngine()).toLowerCase();

      select.innerHTML = Object.entries(CRUD_ENGINE_META).map(([engId, meta]) => {
        const info = detected[engId];
        const isRunning = Boolean(info?.daemon_running);
        const isInstalled = Boolean(info?.installed);
        let statusTag = '';
        let disabledAttr = '';
        if (hasDetection) {
          if (isRunning) statusTag = ' · ● Running';
          else if (isInstalled) statusTag = ' · ✓ Installed';
          else {
            statusTag = ' · not installed';
            if (!(allowUninstalledSelected && engId === chosen)) disabledAttr = 'disabled';
          }
        }
        const selAttr = engId === chosen ? 'selected' : '';
        return `<option value="${engId}" ${selAttr} ${disabledAttr}>${meta.label}${statusTag}</option>`;
      }).join('');
      select.value = chosen;
    }

    function applyCrudEngineUI(engineId) {
      const eng = (engineId || 'hermes').toLowerCase();
      const meta = CRUD_ENGINE_META[eng] || CRUD_ENGINE_META.hermes;
      const badgeEl = document.getElementById('modal-crud-engine-badge');
      const hintEl = document.getElementById('modal-crud-engine-hint');
      const fbWrap = document.getElementById('modal-crud-fallback-wrap');
      const fbHint = document.getElementById('modal-crud-fallback-hint');
      const promptLabel = document.getElementById('modal-crud-prompt-label');
      const promptInput = document.getElementById('modal-crud-prompt');

      const info = (window.detectedEnginesMap || {})[eng];
      if (badgeEl) {
        if (info?.daemon_running) {
          badgeEl.textContent = `${meta.badge} · LIVE`;
          badgeEl.className = 'text-[9px] text-emerald-400 font-mono';
        } else if (info?.installed) {
          badgeEl.textContent = `${meta.badge} · READY`;
          badgeEl.className = 'text-[9px] text-cyan-400 font-mono';
        } else {
          badgeEl.textContent = meta.badge;
          badgeEl.className = 'text-[9px] text-slate-500 font-mono';
        }
      }
      if (hintEl) {
        const pathNote = info?.binary_path ? ` (${info.binary_path})` : '';
        hintEl.textContent = info && !info.installed
          ? `CLI not detected on this host.${meta.note ? ' ' + meta.note : ''}`
          : `${meta.note}${pathNote}`;
      }
      if (fbWrap && fbHint) {
        if (meta.supportsFallback) {
          fbWrap.classList.remove('hidden');
          fbHint.classList.add('hidden');
        } else {
          fbWrap.classList.add('hidden');
          fbHint.classList.remove('hidden');
          fbHint.textContent = `Failover secondary model is specific to Hermes config.yaml. ${eng.toUpperCase()} uses its own CLI model routing.`;
        }
      }
      if (promptLabel) promptLabel.textContent = meta.promptLabel;
      if (promptInput) promptInput.placeholder = meta.promptPlaceholder;
    }

    function setCrudColor(color, theme) {
      document.getElementById('modal-crud-color').value = color;
      document.getElementById('modal-crud-theme').value = theme;
      const buttons = document.querySelectorAll('#crud-color-picker button');
      buttons.forEach(btn => {
        const isMatch = btn.getAttribute('onclick').includes(color);
        btn.classList.toggle('ring-2', isMatch);
        btn.classList.toggle('ring-white', isMatch);
      });
    }

    function renderCrudEngineModelPicks(engineId, query = '') {
      const container = document.getElementById('modal-crud-engine-picks');
      const countEl = document.getElementById('modal-crud-model-count');
      const searchEl = document.getElementById('modal-crud-model-search');
      const modelInput = document.getElementById('modal-crud-model');
      if (!container) return;
      const eng = (engineId || 'hermes').toLowerCase();
      if (!query && searchEl) searchEl.value = '';
      const q = String(query || '').trim().toLowerCase();
      const catalog = (window.engineModelsCatalog && window.engineModelsCatalog[eng])
        ? window.engineModelsCatalog[eng]
        : [];
      const filtered = q
        ? catalog.filter(m => String(m.id || '').toLowerCase().includes(q) || String(m.label || '').toLowerCase().includes(q))
        : catalog;
      if (countEl) countEl.textContent = filtered.length ? `${filtered.length}/${catalog.length}` : '0';
      if (!filtered.length) {
        container.innerHTML = `<div class="px-2 py-1.5 text-[10.5px] text-slate-500 font-mono">No matching models</div>`;
        return;
      }
      const activeVal = modelInput ? modelInput.value.trim() : '';
      container.innerHTML = filtered.map(m => {
        const safeId = String(m.id || '').replace(/'/g, "\\'");
        const isActive = m.id === activeVal;
        const cls = isActive
          ? 'bg-cyan-950/90 border-cyan-600/70 text-cyan-200 font-semibold'
          : 'bg-slate-950/60 hover:bg-slate-800/80 border-transparent hover:border-slate-700 text-slate-300';
        return `<button type="button" onclick="selectCrudEngineModel('${safeId}')" class="w-full px-2 py-1 rounded border text-left text-[10.5px] font-mono flex items-center justify-between gap-2 transition cursor-pointer ${cls}" title="${m.label || m.id}">
          <span class="truncate">${m.id}</span>
          ${isActive ? '<span class="text-cyan-400 shrink-0">✓</span>' : ''}
        </button>`;
      }).join('');
    }

    window.filterCrudEngineModels = function(q) {
      const engEl = document.getElementById('modal-crud-engine');
      renderCrudEngineModelPicks(engEl ? engEl.value : 'hermes', q || '');
    };

    window.selectCrudEngineModel = function(modelId) {
      const modelInput = document.getElementById('modal-crud-model');
      if (modelInput) modelInput.value = modelId;
      const engEl = document.getElementById('modal-crud-engine');
      const searchEl = document.getElementById('modal-crud-model-search');
      renderCrudEngineModelPicks(engEl ? engEl.value : 'hermes', searchEl ? searchEl.value : '');
    };

    window.onCrudEngineChange = function(engineId) {
      const eng = (engineId || 'hermes').toLowerCase();
      applyCrudEngineUI(eng);
      renderCrudEngineModelPicks(eng);
      const modelInput = document.getElementById('modal-crud-model');
      const defModel = (window.engineDefaultsMap && window.engineDefaultsMap[eng]) || '';
      if (modelInput && defModel) {
        modelInput.value = defModel;
      }
    };

    function openCreateAgentModal() {
      document.getElementById('modal-crud-title').innerText = 'DEPLOY NEW SPECIALIST AGENT';
      document.getElementById('modal-crud-mode').value = 'create';
      document.getElementById('modal-crud-orig-name').value = '';
      
      const nameInput = document.getElementById('modal-crud-name');
      nameInput.value = '';
      nameInput.removeAttribute('readonly');
      nameInput.classList.remove('opacity-60');

      const preferredEng = getCrudPreferredEngine();
      populateCrudEngineOptions(preferredEng, false);
      applyCrudEngineUI(preferredEng);
      const defModel = (window.engineDefaultsMap && window.engineDefaultsMap[preferredEng]) || (globalModelConfig && globalModelConfig.default) || '';
      document.getElementById('modal-crud-role').value = '';
      document.getElementById('modal-crud-model').value = defModel;
      renderCrudEngineModelPicks(preferredEng);
      document.getElementById('modal-crud-fallback').value = '';
      setCrudColor('#10b981', 'orchestrator');
      document.getElementById('modal-crud-voice-gender').value = 'female';
      document.getElementById('modal-crud-voice-pitch').value = '1.0';
      document.getElementById('crud-pitch-val').innerText = '1.0';
      document.getElementById('modal-crud-voice-rate').value = '1.0';
      document.getElementById('crud-rate-val').innerText = '1.0';
      document.getElementById('modal-crud-prompt').value = '';

      document.getElementById('modal-crud-decommission-btn').classList.add('hidden');
      document.getElementById('modal-crud-submit-btn').innerHTML = '<span>🚀</span> <span>Deploy New Agent</span>';

      document.getElementById('agent-crud-modal').classList.remove('hidden');
      const createScrollEl = document.querySelector('#agent-crud-modal .overflow-y-auto');
      if (createScrollEl) createScrollEl.scrollTop = 0;
    }

    function openEditAgentModal(agentName) {
      const cfg = (agentConfigsData || []).find(a => a.name.toLowerCase() === agentName.toLowerCase());
      const ag = agents.find(a => a.name.toLowerCase() === agentName.toLowerCase());

      document.getElementById('modal-crud-title').innerText = `EDIT AGENT STATION: ${agentName.toUpperCase()}`;
      document.getElementById('modal-crud-mode').value = 'edit';
      document.getElementById('modal-crud-orig-name').value = agentName;

      const nameInput = document.getElementById('modal-crud-name');
      nameInput.value = agentName;
      nameInput.removeAttribute('readonly');
      nameInput.classList.remove('opacity-60');

      const resolvedEng = (cfg?.engine || ag?.engine || getCrudPreferredEngine()).toLowerCase();
      populateCrudEngineOptions(resolvedEng, true);
      applyCrudEngineUI(resolvedEng);

      document.getElementById('modal-crud-role').value = cfg?.role || ag?.role || '';
      document.getElementById('modal-crud-model').value = cfg?.model || ag?.model || (window.engineDefaultsMap && window.engineDefaultsMap[resolvedEng]) || '';
      renderCrudEngineModelPicks(resolvedEng);
      const fbs = cfg?.fallback_models || (cfg?.fallback_model ? [cfg.fallback_model] : []);
      document.getElementById('modal-crud-fallback').value = fbs[0] || '';
      setCrudColor(ag?.color || '#10b981', ag?.theme || 'orchestrator');

      const v = ag?.voice || {};
      document.getElementById('modal-crud-voice-gender').value = v.gender || 'female';
      document.getElementById('modal-crud-voice-pitch').value = v.pitch !== undefined ? v.pitch : 1.0;
      document.getElementById('crud-pitch-val').innerText = v.pitch !== undefined ? v.pitch : 1.0;
      document.getElementById('modal-crud-voice-rate').value = v.rate !== undefined ? v.rate : 1.0;
      document.getElementById('crud-rate-val').innerText = v.rate !== undefined ? v.rate : 1.0;
      document.getElementById('modal-crud-prompt').value = cfg?.system_prompt || '';

      document.getElementById('modal-crud-decommission-btn').classList.remove('hidden');
      document.getElementById('modal-crud-submit-btn').innerHTML = '<span>💾</span> <span>Save Agent Settings</span>';

      document.getElementById('agent-crud-modal').classList.remove('hidden');
      const editScrollEl = document.querySelector('#agent-crud-modal .overflow-y-auto');
      if (editScrollEl) editScrollEl.scrollTop = 0;
    }

    function closeAgentCrudModal() {
      document.getElementById('agent-crud-modal').classList.add('hidden');
    }

    async function submitSaveAgent() {
      const mode = document.getElementById('modal-crud-mode').value;
      const origName = document.getElementById('modal-crud-orig-name').value;
      const name = document.getElementById('modal-crud-name').value.trim();
      const role = document.getElementById('modal-crud-role').value.trim();
      const engine = document.getElementById('modal-crud-engine')?.value || 'hermes';
      const model = document.getElementById('modal-crud-model').value.trim();
      const fallback = document.getElementById('modal-crud-fallback').value.trim();
      const color = document.getElementById('modal-crud-color').value;
      const theme = document.getElementById('modal-crud-theme').value;
      const voiceGender = document.getElementById('modal-crud-voice-gender').value;
      const voicePitch = parseFloat(document.getElementById('modal-crud-voice-pitch').value);
      const voiceRate = parseFloat(document.getElementById('modal-crud-voice-rate').value);
      const prompt = document.getElementById('modal-crud-prompt').value.trim();
      const activeInstance = (typeof currentInstanceKey !== 'undefined' && currentInstanceKey) ? currentInstanceKey : '';

      if (!name) return alert('Agent Name is required.');
      if (!role) return alert('Role & Responsibility is required.');
      if (!model) return alert('Primary LLM Model is required.');

      try {
        if (mode === 'create') {
          const res = await fetch('/api/agents/create', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: name,
              role: role,
              engine: engine,
              model: model,
              fallback_model: fallback || null,
              fallback_models: fallback ? [fallback] : [],
              color: color,
              theme: theme,
              voice_gender: voiceGender,
              voice_pitch: voicePitch,
              voice_rate: voiceRate,
              system_prompt: prompt,
              instance: activeInstance
            })
          });
          if (!res.ok) {
            const err = await res.json();
            return alert(`Deployment error: ${err.detail || 'Failed to create agent'}`);
          }
          alert(`Agent '${name}' successfully provisioned and deployed to workstation!`);
        } else {
          const updatePayload = {
            role: role,
            engine: engine,
            model: model,
            fallback_model: fallback || null,
            fallback_models: fallback ? [fallback] : [],
            color: color,
            theme: theme,
            voice_gender: voiceGender,
            voice_pitch: voicePitch,
            voice_rate: voiceRate,
            system_prompt: prompt || null,
            instance: activeInstance
          };
          if (name.toLowerCase() !== origName.toLowerCase()) {
            updatePayload.new_name = name;
          }

          const res = await fetch(`/api/agents/${encodeURIComponent(origName)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(updatePayload)
          });
          if (!res.ok) {
            const err = await res.json();
            return alert(`Update error: ${err.detail || 'Failed to update agent'}`);
          }
          const successMsg = updatePayload.new_name
            ? `Agent '${origName}' renamed to '${name}' and updated in config.yaml!`
            : `Workstation changes for '${origName}' saved to config.yaml!`;
          alert(successMsg);
        }

        closeAgentCrudModal();
        await loadModelsConfig();
        if (typeof loadFleetMetrics === 'function') loadFleetMetrics();
        if (activeTab === 'roster' && typeof renderFleetRoster === 'function') renderFleetRoster();
      } catch (e) {
        alert('Error: ' + e);
      }
    }

    async function decommissionCurrentAgent() {
      const origName = document.getElementById('modal-crud-orig-name').value;
      if (!origName) return;

      const confirmed = confirm(`Are you sure you want to decommission '${origName}' from the fleet?\n\nIts workspace and memories will be SAFELY ARCHIVED with a timestamp in the workspace folder. No data will be lost.`);
      if (!confirmed) return;

      const activeInstance = (typeof currentInstanceKey !== 'undefined' && currentInstanceKey) ? currentInstanceKey : '';
      try {
        const res = await fetch(`/api/agents/${encodeURIComponent(origName)}?instance=${encodeURIComponent(activeInstance)}`, { method: 'DELETE' });
        if (!res.ok) {
          const err = await res.json();
          return alert(`Decommission error: ${err.detail || 'Failed to decommission agent'}`);
        }
        alert(`Agent '${origName}' decommissioned. Workstation cleared and workspace archived.`);
        closeAgentCrudModal();
        await loadModelsConfig();
        if (typeof loadFleetMetrics === 'function') loadFleetMetrics();
        if (activeTab === 'roster' && typeof renderFleetRoster === 'function') renderFleetRoster();
      } catch (e) {
        alert('Error: ' + e);
      }
    }

