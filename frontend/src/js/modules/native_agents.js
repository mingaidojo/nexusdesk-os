/**
 * @module native_agents
 * NexusDesk Native Endpoint Agent Spawner UI Controller (BL-EVO-45)
 * Manages Bring-Your-Own-Endpoint (BYOE) agent creation, editing, live /models discovery drawer,
 * Hermes credential auto-inheritance, URL sanitization, and Open-Core OSS vs. Pro capability badges.
 */

let nativeAgentsCache = [];
let nativePresetsCache = [];
let nativeToolsCatalogCache = [];
let nativeDiscoveredModels = [];
let nativeEditionInfo = { edition: 'pro', limits: { max_native_agents: 0 } };

function sanitizeNativeBaseUrlClient(rawUrl) {
  let u = String(rawUrl || '').trim();
  if (!u) return '';
  u = u.split('?')[0].split('#')[0].replace(/\/+$/, '');
  const suffixes = ['/chat/completions', '/completions', '/responses', '/models', '/embeddings', '/v1/messages', '/messages'];
  const low = u.toLowerCase();
  for (const sfx of suffixes) {
    if (low.endsWith(sfx)) {
      if (sfx === '/v1/messages') {
        u = u.slice(0, -sfx.length);
      } else {
        u = u.slice(0, -sfx.length);
      }
      u = u.replace(/\/+$/, '');
      break;
    }
  }
  return u;
}

function slugifyNativeHandle(rawName) {
  const s = String(rawName || '').trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  return s || 'vortex_coder';
}

function updateNativeHandlePreview(rawName) {
  const mode = document.getElementById('native-modal-mode')?.value || 'create';
  const idInput = document.getElementById('native-agent-id');
  const badge = document.getElementById('native-handle-preview');
  const slug = (mode === 'edit' && idInput?.value) ? idInput.value : slugifyNativeHandle(rawName);
  if (mode === 'create' && idInput) {
    idInput.value = rawName ? slug : '';
  }
  if (badge) {
    badge.innerText = `War Room @mention: @${slug}`;
  }
}

async function loadNativeAgentsRegistry() {
  try {
    const res = await fetch('/api/native-agents');
    if (!res.ok) return;
    const data = await res.json();
    nativeAgentsCache = data.agents || [];
    nativePresetsCache = data.presets || [];
    nativeToolsCatalogCache = data.tools_catalog || [];
    nativeEditionInfo = data.edition_info || { edition: data.edition || 'pro', limits: { max_native_agents: 0 } };
    updateRosterNativeCapacityBadge();
  } catch (e) {
    console.warn('[NATIVE_AGENTS] Failed to load registry:', e);
  }
}

function updateRosterNativeCapacityBadge() {
  const pill = document.getElementById('roster-native-capacity-pill');
  if (!pill) return;
  const count = nativeAgentsCache.length;
  const maxCap = Number(nativeEditionInfo?.limits?.max_native_agents || 0);
  const isPro = nativeEditionInfo?.edition === 'pro';
  if (isPro || maxCap === 0) {
    pill.innerHTML = `<span class="text-cyan-300">⚡ Native Engine:</span> <span class="text-white font-bold">${count}</span> <span class="text-fuchsia-300">• PRO UNLIMITED</span>`;
  } else {
    pill.innerHTML = `<span class="text-cyan-300">⚡ Native Engine:</span> <span class="text-white font-bold">${count}/${maxCap}</span> <span class="text-emerald-300">OSS</span>`;
  }
}

function renderNativeProviderPills(activeProvider) {
  const wrap = document.getElementById('native-provider-pills');
  if (!wrap) return;
  const presets = nativePresetsCache.length ? nativePresetsCache : [
    { id: 'nvidia', label: 'NVIDIA NIM', protocol: 'openai', base_url: 'https://integrate.api.nvidia.com/v1', api_key_env: 'NVIDIA_API_KEY', default_model: 'nvidia/nemotron-3-ultra-550b-a55b', key_detected: true },
    { id: 'abacus', label: 'Abacus RouteLLM', protocol: 'openai', base_url: 'https://routellm.abacus.ai/v1', api_key_env: 'ABACUS_API_KEY', default_model: 'gemini-3.8-flash', key_detected: true },
    { id: 'openrouter', label: 'OpenRouter', protocol: 'openai', base_url: 'https://openrouter.ai/api/v1', api_key_env: 'OPENROUTER_API_KEY', default_model: 'deepseek/deepseek-v4.1-flash', key_detected: true },
    { id: 'groq', label: 'Groq', protocol: 'openai', base_url: 'https://api.groq.com/openai/v1', api_key_env: 'GROQ_API_KEY', default_model: 'openai/gpt-oss-120b', key_detected: true },
    { id: 'ollama', label: 'Ollama (Local)', protocol: 'openai', base_url: 'http://127.0.0.1:11434/v1', api_key_env: '', default_model: 'qwen2.5-coder:32b', key_detected: true },
    { id: 'anthropic', label: 'Anthropic API', protocol: 'anthropic', base_url: 'https://api.anthropic.com', api_key_env: 'ANTHROPIC_API_KEY', default_model: 'claude-sonnet-4-5' },
    { id: 'openai', label: 'OpenAI', protocol: 'openai', base_url: 'https://api.openai.com/v1', api_key_env: 'OPENAI_API_KEY', default_model: 'gpt-4.1' },
    { id: 'custom', label: 'Custom', protocol: 'openai', base_url: '', api_key_env: '', default_model: '' },
  ];
  wrap.innerHTML = presets.map(p => {
    const isAct = p.id === activeProvider;
    const keyDot = p.key_detected ? '<span class="w-1.5 h-1.5 rounded-full bg-emerald-400 inline-block mr-1" title="API Key detected"></span>' : '';
    return `<button type="button" onclick="selectNativeProviderPreset('${p.id}')" class="px-2.5 py-1 rounded-lg text-[11px] font-mono font-semibold border transition cursor-pointer flex items-center ${
      isAct
        ? 'bg-cyan-950/90 border-cyan-500 text-cyan-200 shadow-[0_0_10px_rgba(6,182,212,0.25)]'
        : 'bg-[#111827] border-slate-800 text-slate-400 hover:border-slate-600 hover:text-slate-200'
    }">${keyDot}${p.label}</button>`;
  }).join('');
}

function selectNativeProviderPreset(presetId) {
  document.getElementById('native-modal-provider').value = presetId;
  renderNativeProviderPills(presetId);
  const preset = nativePresetsCache.find(p => p.id === presetId);
  const keyBadge = document.getElementById('native-key-detected-badge');
  const drawer = document.getElementById('native-models-drawer');
  if (drawer) drawer.classList.add('hidden');
  if (!preset) return;
  if (preset.base_url) document.getElementById('native-base-url').value = preset.base_url;
  document.getElementById('native-protocol').value = preset.protocol || 'openai';
  if (preset.api_key_env !== undefined) document.getElementById('native-api-key-env').value = preset.api_key_env || '';
  if (preset.default_model) document.getElementById('native-model-id').value = preset.default_model;

  if (keyBadge) {
    if (preset.key_masked) {
      keyBadge.innerHTML = `✓ Key Auto-Inherited from Hermes (<span class="text-emerald-300">${preset.key_masked}</span>)`;
    } else if (!preset.key_required) {
      keyBadge.innerHTML = `<span class="text-cyan-300">✓ Keyless Local Endpoint</span>`;
    } else {
      keyBadge.innerHTML = `<span class="text-amber-300">Provide Env Var or Direct API Key</span>`;
    }
  }
}

function renderDiscoveredNativeModels(filterQuery = '') {
  const listEl = document.getElementById('native-models-list');
  const countEl = document.getElementById('native-models-count-badge');
  if (!listEl) return;
  const q = String(filterQuery || '').trim().toLowerCase();
  const filtered = q
    ? nativeDiscoveredModels.filter(m => m.toLowerCase().includes(q))
    : nativeDiscoveredModels;

  if (countEl) {
    countEl.innerText = `${filtered.length} / ${nativeDiscoveredModels.length} models`;
  }
  const currentVal = document.getElementById('native-model-id')?.value.trim() || '';
  if (!filtered.length) {
    listEl.innerHTML = `<div class="text-[11px] font-mono text-slate-500 py-2">No models match "${filterQuery}".</div>`;
    return;
  }
  listEl.innerHTML = filtered.slice(0, 120).map(m => {
    const safeM = m.replace(/'/g, "\\'");
    const isSel = m === currentVal;
    return `<button type="button" onclick="pickDiscoveredNativeModel('${safeM}')" class="px-2 py-1 rounded text-[10.5px] font-mono border transition cursor-pointer text-left truncate max-w-full ${
      isSel
        ? 'bg-cyan-900/80 border-cyan-400 text-white font-bold'
        : 'bg-[#111827] hover:bg-cyan-950/70 border-slate-800 hover:border-cyan-600 text-cyan-200'
    }" title="Click to select ${m}">${m}</button>`;
  }).join('');
}

function filterDiscoveredNativeModels(val) {
  renderDiscoveredNativeModels(val);
}

function pickDiscoveredNativeModel(modelId) {
  const inp = document.getElementById('native-model-id');
  if (inp) inp.value = modelId;
  renderDiscoveredNativeModels(document.getElementById('native-models-filter')?.value || '');
  showNativeProbeMessage(true, `✓ Selected model: <strong>${modelId}</strong>`);
}

function renderNativeToolsGrid(selectedTools) {
  const grid = document.getElementById('native-tools-grid');
  if (!grid) return;
  const tools = (nativeToolsCatalogCache.length ? nativeToolsCatalogCache : [
    { id: 'run_bash', label: 'run_bash', desc: 'Async shell subprocess', tier: 'oss', default: true },
    { id: 'edit_file', label: 'edit_file', desc: 'Surgical diff str_replace', tier: 'oss', default: true },
    { id: 'read_file', label: 'read_file', desc: 'Line-numbered reader', tier: 'oss', default: true },
    { id: 'write_file', label: 'write_file', desc: 'Atomic file writer', tier: 'oss', default: true },
    { id: 'glob_files', label: 'glob_files', desc: 'Fast file globbing', tier: 'oss', default: true },
    { id: 'ripgrep_search', label: 'ripgrep_search', desc: 'Fast regex search', tier: 'oss', default: true },
    { id: 'web_fetch', label: 'web_fetch', desc: 'Fetch web pages/docs', tier: 'oss', default: true },
  ]).filter(t => t.tier !== 'pro');

  const selSet = new Set(selectedTools || tools.filter(t => t.default).map(t => t.id));
  grid.innerHTML = tools.map(t => {
    const checked = selSet.has(t.id);
    return `
      <label class="flex items-center justify-between gap-2 p-2 rounded-lg bg-[#111827] border ${checked ? 'border-emerald-600/50 bg-emerald-950/15' : 'border-slate-800'} cursor-pointer hover:border-slate-600 transition">
        <div class="min-w-0">
          <div class="text-[11px] font-mono font-bold text-slate-200 truncate">${t.label}</div>
          <div class="text-[9.5px] text-slate-400 truncate">${t.desc}</div>
        </div>
        <input type="checkbox" class="native-tool-cb accent-emerald-500 w-3.5 h-3.5 shrink-0" value="${t.id}" ${checked ? 'checked' : ''} />
      </label>
    `;
  }).join('');
}

function toggleNativeSmartRouterFields() {
  const cb = document.getElementById('native-smart-router-enabled');
  const box = document.getElementById('native-smart-router-fields');
  if (cb && box) {
    box.classList.toggle('hidden', !cb.checked);
  }
}

function applyNativeEditionGatingToModal() {
  const isPro = nativeEditionInfo?.edition === 'pro';
  const subCb = document.getElementById('native-allow-subagents');
  const srCb = document.getElementById('native-smart-router-enabled');
  const sbSel = document.getElementById('native-sandbox-mode');
  const proBadge = document.getElementById('native-pro-badge');

  if (proBadge) {
    proBadge.innerText = isPro ? '✦ PRO UNLOCKED' : '🔒 PRO TIER ONLY';
  }
  if (subCb) subCb.disabled = !isPro;
  if (srCb) srCb.disabled = !isPro;
  if (sbSel) {
    const dockerOpt = sbSel.querySelector('option[value="docker"]');
    if (dockerOpt) dockerOpt.disabled = !isPro;
  }
}

function showNativeProbeMessage(ok, htmlMsg) {
  const box = document.getElementById('native-probe-status');
  if (!box) return;
  box.classList.remove('hidden', 'bg-emerald-950/60', 'border-emerald-600/60', 'text-emerald-200', 'bg-rose-950/60', 'border-rose-600/60', 'text-rose-200');
  if (ok) {
    box.classList.add('bg-emerald-950/60', 'border-emerald-600/60', 'text-emerald-200');
  } else {
    box.classList.add('bg-rose-950/60', 'border-rose-600/60', 'text-rose-200');
  }
  box.innerHTML = htmlMsg;
}

function populateNativeFleetScopeSelect(selectedFleet) {
  const sel = document.getElementById('native-agent-fleet');
  if (!sel) return;
  const activeInst = (typeof currentInstanceKey !== 'undefined' && currentInstanceKey) ? currentInstanceKey : 'agents_bs';
  const instList = (typeof availableInstances !== 'undefined' && Array.isArray(availableInstances) && availableInstances.length)
    ? availableInstances
    : [{ key: activeInst, label: activeInst }];

  const opts = instList.map(i => `<option value="${i.key}">Fleet: ${i.label || i.key} (${i.key})</option>`);
  opts.push(`<option value="all">🌐 All Fleets (Global)</option>`);
  sel.innerHTML = opts.join('');

  const targetVal = (!selectedFleet || selectedFleet === 'native') ? activeInst : selectedFleet;
  if (Array.from(sel.options).some(o => o.value === targetVal)) {
    sel.value = targetVal;
  } else {
    sel.value = activeInst;
  }
}

async function openSpawnNativeAgentModal() {
  await loadNativeAgentsRegistry();
  document.getElementById('native-modal-title').innerText = 'SPAWN NATIVE AUTONOMOUS AGENT';
  document.getElementById('native-modal-mode').value = 'create';
  document.getElementById('native-modal-orig-id').value = '';
  document.getElementById('native-agent-name').value = '';
  document.getElementById('native-agent-id').value = '';
  updateNativeHandlePreview('');
  document.getElementById('native-agent-role').value = '';
  populateNativeFleetScopeSelect(null);
  document.getElementById('native-agent-voice').value = 'en-US-GuyNeural';
  document.getElementById('native-agent-color').value = '#06b6d4';
  document.getElementById('native-api-key').value = '';
  document.getElementById('native-max-context').value = '128000';
  document.getElementById('native-max-steps').value = '30';
  document.getElementById('native-temperature').value = '0.2';
  document.getElementById('native-system-prompt').value = '';
  document.getElementById('native-allow-subagents').checked = false;
  document.getElementById('native-smart-router-enabled').checked = false;
  document.getElementById('native-fast-model').value = '';
  document.getElementById('native-fast-url').value = '';
  document.getElementById('native-fallback-models').value = '';
  document.getElementById('native-sandbox-mode').value = 'host_sandbox';
  toggleNativeSmartRouterFields();

  selectNativeProviderPreset('nvidia');
  renderNativeToolsGrid(null);
  applyNativeEditionGatingToModal();

  document.getElementById('native-models-drawer').classList.add('hidden');
  document.getElementById('native-probe-status').classList.add('hidden');
  document.getElementById('native-delete-btn').classList.add('hidden');
  document.getElementById('native-submit-btn').innerText = '⚡ Spawn Agent Onto Floor & War Room';
  document.getElementById('native-agent-modal').classList.remove('hidden');
}

async function openEditNativeAgentModal(agentIdOrName) {
  await loadNativeAgentsRegistry();
  const q = String(agentIdOrName || '').toLowerCase().trim();
  const ag = nativeAgentsCache.find(a => String(a.id || '').toLowerCase() === q || String(a.name || '').toLowerCase() === q);
  if (!ag) {
    return openSpawnNativeAgentModal();
  }

  document.getElementById('native-modal-title').innerText = `CONFIGURE NATIVE AGENT: ${ag.name.toUpperCase()}`;
  document.getElementById('native-modal-mode').value = 'edit';
  document.getElementById('native-modal-orig-id').value = ag.id;
  document.getElementById('native-modal-provider').value = ag.provider || 'custom';
  renderNativeProviderPills(ag.provider || 'custom');

  document.getElementById('native-agent-name').value = ag.name || '';
  document.getElementById('native-agent-id').value = ag.id || '';
  updateNativeHandlePreview(ag.name || '');
  document.getElementById('native-agent-role').value = ag.role || '';
  populateNativeFleetScopeSelect(ag.fleet === 'native' ? 'all' : (ag.fleet || 'all'));
  document.getElementById('native-agent-voice').value = ag.voice?.voiceName || 'en-US-GuyNeural';
  document.getElementById('native-agent-color').value = ag.color || '#06b6d4';

  document.getElementById('native-base-url').value = ag.base_url || '';
  document.getElementById('native-protocol').value = ag.protocol || 'openai';
  document.getElementById('native-model-id').value = ag.model || '';
  document.getElementById('native-api-key-env').value = ag.api_key_env || '';
  document.getElementById('native-api-key').value = '';
  document.getElementById('native-api-key').placeholder = ag.api_key_masked ? `Active Key (${ag.api_key_masked})` : 'Leave blank to keep current';

  const keyBadge = document.getElementById('native-key-detected-badge');
  if (keyBadge) {
    keyBadge.innerHTML = ag.api_key_masked ? `✓ Active Key (${ag.api_key_source}: ${ag.api_key_masked})` : '';
  }

  document.getElementById('native-max-context').value = ag.max_context_tokens || 128000;
  document.getElementById('native-max-steps').value = ag.max_steps || 30;
  document.getElementById('native-temperature').value = ag.temperature ?? 0.2;
  document.getElementById('native-system-prompt').value = ag.system_prompt || '';

  renderNativeToolsGrid(ag.allowed_tools || []);

  document.getElementById('native-allow-subagents').checked = !!ag.allow_subagents;
  const sr = ag.smart_router || {};
  document.getElementById('native-smart-router-enabled').checked = !!sr.enabled;
  document.getElementById('native-fast-model').value = sr.fast_model || '';
  document.getElementById('native-fast-url').value = sr.fast_base_url || '';
  document.getElementById('native-fallback-models').value = (sr.fallback_models || []).join(', ');
  document.getElementById('native-sandbox-mode').value = ag.sandbox_mode || 'host_sandbox';
  toggleNativeSmartRouterFields();
  applyNativeEditionGatingToModal();

  document.getElementById('native-models-drawer').classList.add('hidden');
  document.getElementById('native-probe-status').classList.add('hidden');
  document.getElementById('native-delete-btn').classList.remove('hidden');
  document.getElementById('native-submit-btn').innerText = '💾 Save Native Agent Config';
  document.getElementById('native-agent-modal').classList.remove('hidden');
}

function closeNativeAgentModal() {
  document.getElementById('native-agent-modal').classList.add('hidden');
}

async function discoverNativeEndpointModels() {
  const urlInput = document.getElementById('native-base-url');
  const baseUrl = sanitizeNativeBaseUrlClient(urlInput.value);
  urlInput.value = baseUrl;
  const protocol = document.getElementById('native-protocol').value;
  const apiKeyEnv = document.getElementById('native-api-key-env').value.trim();
  const apiKey = document.getElementById('native-api-key').value.trim();
  if (!baseUrl) return showNativeProbeMessage(false, '⚠️ Enter an Endpoint Base URL first.');

  showNativeProbeMessage(true, '⏳ Querying endpoint /models ...');
  try {
    const res = await fetch('/api/native-agents/discover-models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base_url: baseUrl, protocol, api_key_env: apiKeyEnv, api_key: apiKey }),
    });
    const data = await res.json();
    if (data.normalized_base_url) {
      urlInput.value = data.normalized_base_url;
    }
    if (!data.ok) {
      return showNativeProbeMessage(false, `❌ Discovery failed (${data.latency_ms || 0}ms): ${data.error || 'Unknown error'}`);
    }
    nativeDiscoveredModels = data.models || [];
    const drawer = document.getElementById('native-models-drawer');
    const filterInput = document.getElementById('native-models-filter');
    if (filterInput) filterInput.value = '';
    if (drawer) drawer.classList.remove('hidden');
    renderDiscoveredNativeModels('');

    if (nativeDiscoveredModels.length && !document.getElementById('native-model-id').value.trim()) {
      document.getElementById('native-model-id').value = nativeDiscoveredModels[0];
    }
    const srcLabel = data.source === 'hermes_cache' ? 'Hermes Provider Cache' : 'Live /models API';
    showNativeProbeMessage(true, `✓ Loaded <strong>${data.model_count}</strong> models from ${srcLabel} (${data.latency_ms}ms) — click any model pill above to select it.`);
  } catch (e) {
    showNativeProbeMessage(false, `❌ Network error: ${e}`);
  }
}

async function testNativeEndpointConnection() {
  const urlInput = document.getElementById('native-base-url');
  const baseUrl = sanitizeNativeBaseUrlClient(urlInput.value);
  urlInput.value = baseUrl;
  const model = document.getElementById('native-model-id').value.trim();
  const protocol = document.getElementById('native-protocol').value;
  const apiKeyEnv = document.getElementById('native-api-key-env').value.trim();
  const apiKey = document.getElementById('native-api-key').value.trim();
  if (!baseUrl || !model) return showNativeProbeMessage(false, '⚠️ Base URL and Model Identifier are required to test.');

  const btn = document.getElementById('native-test-btn');
  if (btn) btn.disabled = true;
  showNativeProbeMessage(true, `⏳ Testing live completion &amp; tool calling on <strong>${model}</strong>...`);
  try {
    const res = await fetch('/api/native-agents/test-endpoint', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base_url: baseUrl, model, protocol, api_key_env: apiKeyEnv, api_key: apiKey, verify_tool_calling: true }),
    });
    const data = await res.json();
    if (data.normalized_base_url) {
      urlInput.value = data.normalized_base_url;
    }
    if (!data.ok) {
      showNativeProbeMessage(false, `❌ Handshake failed (${data.latency_ms || 0}ms): ${data.error || 'Unknown error'}`);
    } else {
      const tcBadge = data.tool_calling_supported
        ? '<span class="text-emerald-300 font-bold">✓ Tool Calling Ready</span>'
        : '<span class="text-amber-300 font-bold">⚠️ Text-Only (No Tool Schema)</span>';
      showNativeProbeMessage(true, `✓ Connected in <strong>${data.latency_ms}ms</strong> • ${tcBadge}<div class="text-[10.5px] text-slate-300 mt-1">Preview: ${data.reply_preview || 'OK'}</div>`);
    }
  } catch (e) {
    showNativeProbeMessage(false, `❌ Test error: ${e}`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function submitNativeAgentForm() {
  const mode = document.getElementById('native-modal-mode').value;
  const origId = document.getElementById('native-modal-orig-id').value;
  const name = document.getElementById('native-agent-name').value.trim();
  const idVal = document.getElementById('native-agent-id').value.trim() || slugifyNativeHandle(name);
  const role = document.getElementById('native-agent-role').value.trim() || 'Autonomous Endpoint Specialist';
  const urlInput = document.getElementById('native-base-url');
  const baseUrl = sanitizeNativeBaseUrlClient(urlInput.value);
  urlInput.value = baseUrl;
  const model = document.getElementById('native-model-id').value.trim();

  if (!name || !baseUrl || !model) {
    return showNativeProbeMessage(false, '⚠️ Agent Name, Endpoint Base URL, and Model Identifier are required.');
  }

  const allowedTools = Array.from(document.querySelectorAll('.native-tool-cb:checked')).map(el => el.value);
  const allowSubagents = document.getElementById('native-allow-subagents').checked;
  const srEnabled = document.getElementById('native-smart-router-enabled').checked;
  const fbRaw = document.getElementById('native-fallback-models').value || '';
  const fallbackModels = fbRaw.split(',').map(s => s.trim()).filter(Boolean);

  const payload = {
    id: idVal || undefined,
    name,
    role,
    provider: document.getElementById('native-modal-provider').value || 'custom',
    protocol: document.getElementById('native-protocol').value || 'openai',
    base_url: baseUrl,
    model,
    api_key_env: document.getElementById('native-api-key-env').value.trim(),
    api_key: document.getElementById('native-api-key').value.trim() || undefined,
    system_prompt: document.getElementById('native-system-prompt').value.trim(),
    allowed_tools: allowedTools,
    max_context_tokens: parseInt(document.getElementById('native-max-context').value, 10) || 128000,
    max_steps: parseInt(document.getElementById('native-max-steps').value, 10) || 30,
    temperature: parseFloat(document.getElementById('native-temperature').value) || 0.2,
    color: document.getElementById('native-agent-color').value || '#06b6d4',
    voice_id: document.getElementById('native-agent-voice').value || 'en-US-GuyNeural',
    fleet: document.getElementById('native-agent-fleet')?.value || ((typeof currentInstanceKey !== 'undefined' && currentInstanceKey) ? currentInstanceKey : 'all'),
    allow_subagents: allowSubagents,
    smart_router: {
      enabled: srEnabled,
      fast_model: document.getElementById('native-fast-model').value.trim(),
      fast_base_url: sanitizeNativeBaseUrlClient(document.getElementById('native-fast-url').value),
      fallback_models: fallbackModels,
    },
    sandbox_mode: document.getElementById('native-sandbox-mode').value || 'host_sandbox',
  };

  try {
    const url = mode === 'edit' ? `/api/native-agents/${encodeURIComponent(origId)}` : '/api/native-agents';
    const method = mode === 'edit' ? 'PUT' : 'POST';
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      return showNativeProbeMessage(false, `❌ ${data.detail || 'Failed to save native agent'}`);
    }
    closeNativeAgentModal();
    await loadNativeAgentsRegistry();
    if (typeof loadModelsConfig === 'function') await loadModelsConfig();
    if (typeof loadWarRoomParticipants === 'function') await loadWarRoomParticipants();
    if (typeof invalidateIsoBuffer === 'function') invalidateIsoBuffer();
    if (typeof renderFleetRoster === 'function') renderFleetRoster();
    const notices = (data.notices || []).length ? `\n\nNotes:\n- ${data.notices.join('\n- ')}` : '';
    alert(`⚡ Native Agent '${data.agent.name}' (@${data.agent.id} • ${data.agent.model}) is now live on AgentFloor, 1-on-1 Chat & War Rooms!${notices}`);
  } catch (e) {
    showNativeProbeMessage(false, `❌ Save failed: ${e}`);
  }
}

async function deleteCurrentNativeAgent() {
  const origId = document.getElementById('native-modal-orig-id').value;
  if (!origId) return;
  if (!confirm(`Decommission native endpoint agent '${origId}' and clear its session history?`)) return;
  try {
    const res = await fetch(`/api/native-agents/${encodeURIComponent(origId)}`, { method: 'DELETE' });
    if (!res.ok) {
      const err = await res.json();
      return alert(`Failed to delete: ${err.detail || 'Error'}`);
    }
    closeNativeAgentModal();
    await loadNativeAgentsRegistry();
    if (typeof loadModelsConfig === 'function') await loadModelsConfig();
    if (typeof loadWarRoomParticipants === 'function') await loadWarRoomParticipants();
    if (typeof invalidateIsoBuffer === 'function') invalidateIsoBuffer();
    if (typeof renderFleetRoster === 'function') renderFleetRoster();
  } catch (e) {
    alert(`Delete error: ${e}`);
  }
}

// Auto-hydrate native capacity pill on boot
document.addEventListener('DOMContentLoaded', () => {
  setTimeout(() => loadNativeAgentsRegistry(), 800);
});
