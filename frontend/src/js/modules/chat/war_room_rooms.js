/**
 * @module chat/war_room_rooms.js
 * @description War Room Room Lifecycle & Participants Ribbon.
 * Handles new room creation modal, room listing/loading, effective participant
 * resolution, and participant ribbon rendering.
 *
 * Part of the Console & War Room chat subsystem (concatenated globally by frontend/build.py).
 */

function toggleNewRoomDropdown() {
  const modal = document.getElementById('modal-new-room-picker');
  if (modal) {
    modal.classList.remove('hidden');
    return;
  }
  const dd = document.getElementById('new-room-dropdown');
  if (!dd) return;
  dd.classList.toggle('hidden');
}

function closeNewRoomModal() {
  const modal = document.getElementById('modal-new-room-picker');
  if (modal) modal.classList.add('hidden');
  const dd = document.getElementById('new-room-dropdown');
  if (dd) dd.classList.add('hidden');
}

function createNewDirectChatTabPrompt() {
  closeNewRoomModal();

  const agentListStr = (typeof agents !== 'undefined' && Array.isArray(agents) && agents.length > 0)
    ? agents.map(a => a.name).join(', ')
    : 'Solaris, Claude, Scribe, Pylon';

  const chosen = prompt(`Enter Agent name for new 1-on-1 Chat Tab:\nAvailable: ${agentListStr}`, (selectedAgent ? selectedAgent.name : 'Solaris'));
  if (!chosen || !chosen.trim()) return;
  const cleanName = chosen.trim();

  const existing = consoleTabs.find(t => t.type === 'direct' && t.agent && t.agent.toLowerCase() === cleanName.toLowerCase());
  if (existing) {
    activateConsoleTab(existing.id);
    return;
  }

  const newTabId = 'tab-direct-' + Date.now();
  const newTab = {
    id: newTabId,
    type: 'direct',
    title: `1-on-1: ${cleanName}`,
    agent: cleanName,
    closable: true
  };
  consoleTabs.push(newTab);
  activateConsoleTab(newTabId);
}

let globalConferencePool = [];

async function fetchGlobalConferencePool(forceRefresh = false) {
  if (!forceRefresh && Array.isArray(globalConferencePool) && globalConferencePool.length > 0) {
    return globalConferencePool;
  }
  try {
    // Explicitly request general conference panel to get complete 11-agent fleet
    const res = await fetch('/api/war-room/participants?room_id=general');
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.participants) && data.participants.length > 0) {
        globalConferencePool = data.participants;
        return globalConferencePool;
      }
    }
  } catch (e) {
    console.warn('Could not fetch global conference pool:', e);
  }
  // Fallback to active agents in memory if available
  if (typeof agents !== 'undefined' && Array.isArray(agents) && agents.length > 0) {
    return agents;
  }
  return globalConferencePool.length > 0 ? globalConferencePool : getEffectiveWarRoomParticipants();
}

async function createNewWarRoomTabPrompt() {
  closeNewRoomModal();
  const modal = document.getElementById('modal-create-warroom');
  if (!modal) {
    // Fallback if modal element is missing
    const name = prompt('Enter a name or topic for the new War Room:', `Discussion ${consoleTabs.filter(t => t.type === 'warroom').length + 1}`);
    if (!name || !name.trim()) return;
    await executeCreateWarRoomRequest(name.trim(), name.trim(), ['solaris', 'claude', 'agy']);
    return;
  }

  const nameInput = document.getElementById('create-warroom-name-input');
  const topicInput = document.getElementById('create-warroom-topic-input');
  const searchInput = document.getElementById('create-warroom-search-input');
  const nextNum = consoleTabs.filter(t => t.type === 'warroom').length + 1;
  if (nameInput) nameInput.value = `Discussion ${nextNum}`;
  if (topicInput) topicInput.value = '';
  if (searchInput) searchInput.value = '';

  modal.classList.remove('hidden');
  if (nameInput) {
    setTimeout(() => { nameInput.focus(); nameInput.select(); }, 50);
  }

  const pool = await fetchGlobalConferencePool(true);
  const defaultIds = pool.slice(0, 3).map(p => (p.id || p.name || '').toLowerCase()).filter(Boolean);
  renderCreateWarRoomParticipantsList(pool, defaultIds);
}

window.closeCreateWarRoomModal = function() {
  const modal = document.getElementById('modal-create-warroom');
  if (modal) modal.classList.add('hidden');
};

let cachedCreateWarRoomPool = [];

function renderCreateWarRoomParticipantsList(pool, defaultSelectedIds = null) {
  const container = document.getElementById('create-warroom-participants-list');
  if (!container) return;
  container.innerHTML = '';
  cachedCreateWarRoomPool = Array.isArray(pool) ? pool : [];

  if (!cachedCreateWarRoomPool.length) {
    container.innerHTML = '<p class="text-xs text-slate-400 font-mono py-4 col-span-2 text-center">No active agents deployed yet. Spawn a Native Agent or CLI specialist in Agent Roster first.</p>';
    updateCreateWarRoomSelectionCount();
    return;
  }

  const effectiveIds = Array.isArray(defaultSelectedIds)
    ? defaultSelectedIds
    : cachedCreateWarRoomPool.slice(0, 3).map(p => (p.id || p.name || '').toLowerCase());
  const selSet = new Set(effectiveIds.map(x => x.toLowerCase()));

  cachedCreateWarRoomPool.forEach(p => {
    const pid = (p.id || p.name || '').toLowerCase();
    const isChecked = selSet.has(pid) || selSet.has((p.name || '').toLowerCase());
    const eng = (p.engine || 'hermes').toLowerCase();
    const engStyle = ENGINE_BADGE_STYLES[eng] || ENGINE_BADGE_STYLES.hermes;
    const color = p.color || '#06b6d4';
    const fleetLbl = p.fleet || (typeof window.getActiveInstanceKey === 'function' ? window.getActiveInstanceKey() : '') || 'default';

    const row = document.createElement('label');
    row.dataset.agentName = (p.name || '').toLowerCase();
    row.dataset.agentEngine = eng;
    row.dataset.agentRole = (p.role || '').toLowerCase();
    row.className = `create-warroom-agent-card flex items-center gap-2 p-2 rounded-lg border cursor-pointer select-none text-xs transition ${isChecked ? 'border-cyan-600/80 bg-slate-900 shadow-sm' : 'border-slate-800 bg-slate-900/60 hover:border-slate-700'}`;
    row.innerHTML = `
      <input type="checkbox" value="${p.id || p.name.toLowerCase()}" data-fleet="${fleetLbl}" data-engine="${eng}" onchange="updateCreateWarRoomSelectionCount()" class="create-warroom-cb rounded text-cyan-600 focus:ring-cyan-500 accent-cyan-500 cursor-pointer" ${isChecked ? 'checked' : ''} />
      <div class="w-5 h-5 rounded flex items-center justify-center text-[9px] font-pixel font-bold shrink-0" style="background: ${color}22; border: 1px solid ${color}; color: ${color};">${p.name[0]}</div>
      <div class="flex-1 min-w-0">
        <div class="text-slate-100 font-bold font-mono text-[11px] truncate flex items-center gap-1">
          <span>${p.name}</span>
          <span class="text-[8px] text-slate-400 font-normal">(${fleetLbl})</span>
        </div>
        <div class="text-[9px] text-slate-400 font-mono truncate">${p.role || 'Specialist'}</div>
      </div>
      <span class="text-[8px] font-mono px-1.5 py-0.5 rounded font-bold uppercase border shrink-0 ${engStyle}">[${eng.toUpperCase()}]</span>
    `;
    container.appendChild(row);
  });

  updateCreateWarRoomSelectionCount();
}

window.filterCreateWarRoomAgents = function(query) {
  const q = (query || '').toLowerCase().trim();
  const cards = document.querySelectorAll('.create-warroom-agent-card');
  cards.forEach(card => {
    const name = card.dataset.agentName || '';
    const engine = card.dataset.agentEngine || '';
    const role = card.dataset.agentRole || '';
    const matches = !q || name.includes(q) || engine.includes(q) || role.includes(q);
    card.classList.toggle('hidden', !matches);
  });
};

window.updateCreateWarRoomSelectionCount = function() {
  const cbs = Array.from(document.querySelectorAll('.create-warroom-cb'));
  const checkedCount = cbs.filter(cb => cb.checked).length;
  const badge = document.getElementById('create-warroom-selected-count');
  if (badge) {
    badge.innerText = `${checkedCount} selected`;
    badge.className = checkedCount >= 1
      ? 'px-2 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-800 text-[10px] font-mono font-bold'
      : 'px-2 py-0.5 rounded bg-rose-950 text-rose-300 border border-rose-800 text-[10px] font-mono font-bold';
  }
  cbs.forEach(cb => {
    const label = cb.closest('label');
    if (label) {
      if (cb.checked) {
        label.classList.add('border-cyan-600/80', 'bg-slate-900');
        label.classList.remove('border-slate-800', 'bg-slate-900/60');
      } else {
        label.classList.remove('border-cyan-600/80', 'bg-slate-900');
        label.classList.add('border-slate-800', 'bg-slate-900/60');
      }
    }
  });
};

window.selectCreateWarRoomPreset = function(preset) {
  const cbs = Array.from(document.querySelectorAll('.create-warroom-cb'));
  cbs.forEach((cb, idx) => {
    const eng = (cb.getAttribute('data-engine') || '').toLowerCase();
    if (preset === 'core') {
      cb.checked = idx < 3;
    } else if (preset === 'native') {
      cb.checked = eng === 'native';
    } else if (preset === 'all') {
      cb.checked = true;
    } else if (preset === 'none') {
      cb.checked = false;
    }
  });
  updateCreateWarRoomSelectionCount();
};

window.onCreateWarRoomDomainPresetChange = function(presetId) {
  const wtCb = document.getElementById('create-warroom-worktree-cb');
  if (presetId === 'coding_sprint') {
    if (wtCb) wtCb.checked = true;
    selectCreateWarRoomPreset('coding');
  } else if (presetId === 'deep_research') {
    if (wtCb) wtCb.checked = false;
    selectCreateWarRoomPreset('core');
  } else if (presetId === 'security_audit') {
    if (wtCb) wtCb.checked = false;
    const cbs = Array.from(document.querySelectorAll('.create-warroom-cb'));
    const secIds = ['pylon', 'claude', 'codex', 'solaris'];
    cbs.forEach(cb => { cb.checked = secIds.includes((cb.value || '').toLowerCase()); });
    updateCreateWarRoomSelectionCount();
  } else {
    if (wtCb) wtCb.checked = false;
    selectCreateWarRoomPreset('core');
  }
};

window.submitCreateWarRoomModal = async function() {
  const nameInput = document.getElementById('create-warroom-name-input');
  const topicInput = document.getElementById('create-warroom-topic-input');
  const presetSelect = document.getElementById('create-warroom-preset-select');
  const wtCb = document.getElementById('create-warroom-worktree-cb');

  const cleanName = (nameInput ? nameInput.value.trim() : '') || `Discussion ${consoleTabs.filter(t => t.type === 'warroom').length + 1}`;
  const cleanTopic = (topicInput ? topicInput.value.trim() : '') || cleanName;
  const presetId = presetSelect ? presetSelect.value : 'general_conference';
  const worktreeIso = wtCb ? !!wtCb.checked : false;

  const selectedParticipants = Array.from(document.querySelectorAll('.create-warroom-cb:checked')).map(cb => cb.value);
  if (selectedParticipants.length === 0) {
    alert('Please select at least 1 participant for the War Room.');
    return;
  }

  closeCreateWarRoomModal();
  await executeCreateWarRoomRequest(cleanName, cleanTopic, selectedParticipants, presetId, worktreeIso);
};

async function executeCreateWarRoomRequest(cleanName, cleanTopic, participantsList, presetId = 'general_conference', worktreeIso = false) {
  try {
    const res = await fetch('/api/war-room/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: cleanName,
        topic: cleanTopic,
        room_type: 'warroom',
        preset: presetId,
        worktree_isolation: worktreeIso,
        participants: participantsList
      })
    });
    const data = await res.json();
    const createdRoom = data.room || { id: 'room_' + Date.now(), name: cleanName };

    const newTabId = 'tab-warroom-' + createdRoom.id;
    const newTab = {
      id: newTabId,
      type: 'warroom',
      title: `War Room: ${createdRoom.name}`,
      roomId: createdRoom.id,
      closable: true
    };
    consoleTabs.push(newTab);
    activateConsoleTab(newTabId);
  } catch (e) {
    alert('Failed to create new War Room: ' + e);
  }
}

async function closeConsoleTab(tabId) {
  const tabIndex = consoleTabs.findIndex(t => t.id === tabId);
  if (tabIndex === -1) return;
  const tab = consoleTabs[tabIndex];
  if (!tab.closable) return;

  if (tab.type === 'warroom' && tab.roomId && tab.roomId !== 'general') {
    try {
      fetch(`/api/war-room/rooms/${encodeURIComponent(tab.roomId)}`, { method: 'DELETE' }).catch(() => {});
    } catch (_) {}
  }

  const wasActive = tab.id === activeConsoleTabId;
  consoleTabs.splice(tabIndex, 1);

  if (wasActive) {
    const fallback = consoleTabs[Math.max(0, tabIndex - 1)] || consoleTabs[0];
    if (fallback) {
      activateConsoleTab(fallback.id);
      return;
    }
  }
  renderConsoleTabs();
}

async function loadWarRoomRooms() {
  try {
    const res = await fetch('/api/war-room/rooms');
    const data = await res.json();
    if (data.rooms && Array.isArray(data.rooms)) {
      data.rooms.forEach(r => {
        if (typeof syncRoomRecordFromApi === 'function') {
          syncRoomRecordFromApi(r);
        } else {
          const existing = consoleTabs.find(t => t.roomId === r.id);
          if (existing) {
            if (r.participants) existing.participants = r.participants;
          } else if (r.id !== 'general') {
            consoleTabs.push({
              id: 'tab-warroom-' + r.id,
              type: 'warroom',
              title: `War Room: ${r.name}`,
              roomId: r.id,
              participants: r.participants || null,
              closable: true
            });
          }
        }
      });
      renderConsoleTabs();
      if (typeof refreshRoomLiveStates === 'function') {
        refreshRoomLiveStates().then(() => renderConsoleTabs()).catch(() => {});
      }
    }
  } catch (e) {
    console.warn('Failed to load war room list:', e);
  }
}

// Build guaranteed non-empty list of War Room participants (BL-WAR-16: Whitelist-enforced)
function getEffectiveWarRoomParticipants() {
  // BL-WAR-16: If in a specific room (not 'general'), strictly return warRoomParticipants for this room.
  // Do NOT fall back to the 12-agent fleet or uninvited specialists!
  if (activeWarRoomId && activeWarRoomId !== 'general') {
    if (Array.isArray(warRoomParticipants) && warRoomParticipants.length > 0) {
      return warRoomParticipants;
    }
    // If the room participants haven't finished loading over HTTP yet, check if tab has cached list
    const activeTab = consoleTabs.find(t => t.roomId === activeWarRoomId);
    if (activeTab && Array.isArray(activeTab.participants) && activeTab.participants.length > 0) {
      const names = new Set(activeTab.participants.map(n => n.toLowerCase()));
      const subset = (typeof agents !== 'undefined' && Array.isArray(agents))
        ? agents.filter(a => names.has(a.name.toLowerCase()) || names.has((a.id || '').toLowerCase()))
        : [];
      if (subset.length > 0) return subset;
    }
    return (typeof agents !== 'undefined' && Array.isArray(agents)) ? agents.slice(0, 3) : [];
  }

  const merged = [];
  const seen = new Set();

  // 1. Include backend-discovered participants if loaded
  if (Array.isArray(warRoomParticipants) && warRoomParticipants.length > 0) {
    warRoomParticipants.forEach(p => {
      const pid = (p.id || p.name || '').toLowerCase();
      if (pid && !seen.has(pid)) {
        seen.add(pid);
        merged.push(p);
      }
    });
  }

  return merged;
}

let warRoomParticipantsFetchController = null;

async function loadWarRoomParticipants() {
  const targetRoom = activeWarRoomId || 'general';
  if (warRoomParticipantsFetchController) {
    try { warRoomParticipantsFetchController.abort(); } catch (_) {}
  }
  warRoomParticipantsFetchController = new AbortController();

  try {
    const res = await fetch(`/api/war-room/participants?room_id=${encodeURIComponent(targetRoom)}`, {
      signal: warRoomParticipantsFetchController.signal
    });
    if (res.ok) {
      const data = await res.json();
      // Ensure response matches the active room (avoid race condition if user clicked another tab)
      if (targetRoom === (activeWarRoomId || 'general') && Array.isArray(data.participants)) {
        warRoomParticipants = data.participants;
        const currentTab = consoleTabs.find(t => t.roomId === targetRoom);
        if (currentTab) currentTab.participants = data.participants.map(p => p.name.toLowerCase());
      }
    }
  } catch (e) {
    if (e.name !== 'AbortError') {
      console.error('Failed to load war room participants:', e);
    }
  }

  renderWarRoomParticipantsRibbon();
  if (typeof renderWarRoomHeaderAvatarStack === 'function') renderWarRoomHeaderAvatarStack();
  renderWarRoomMentionHelpers();
  populateRoundTablePanelists();
  renderTeamsStageGrid();
}

function renderWarRoomParticipantsRibbon() {
  const container = document.getElementById('warroom-participants-chips');
  if (!container) return;
  container.innerHTML = '';

  // BL-CHAT-25: Direct Collective & Operator Omnidirectional Mention Chips at the start of Ribbon
  const specialTags = [
    { tag: 'everyone', label: '👥 @everyone', cls: 'bg-indigo-950/90 hover:bg-indigo-900 text-indigo-300 border-indigo-700/70 hover:border-indigo-500', title: 'Broadcast to all core War Room panelists' },
    { tag: 'everyagents', label: '🤖 @everyagents', cls: 'bg-purple-950/90 hover:bg-purple-900 text-purple-300 border-purple-700/70 hover:border-purple-500', title: 'Consult every active specialist agent in sequence' },
    { tag: 'user', label: '👤 @user', cls: 'bg-emerald-950/90 hover:bg-emerald-900 text-emerald-300 border-emerald-700/70 hover:border-emerald-500', title: 'Tag Human Operator (@user / @Min)' }
  ];

  specialTags.forEach(sp => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.onclick = () => insertWarRoomMention(sp.tag);
    chip.title = sp.title;
    chip.className = `px-2 py-0.5 rounded border text-[10px] font-mono font-bold transition flex items-center gap-1 cursor-pointer shrink-0 select-none ${sp.cls}`;
    chip.innerHTML = `<span>${sp.label}</span>`;
    container.appendChild(chip);
  });

  const sep = document.createElement('span');
  sep.className = 'text-slate-700 text-[10px] px-0.5 shrink-0 select-none';
  sep.innerText = '|';
  container.appendChild(sep);

  const participants = getEffectiveWarRoomParticipants();
  participants.forEach(p => {
    const eng = (p.engine || 'hermes').toLowerCase();
    const engStyle = ENGINE_BADGE_STYLES[eng] || ENGINE_BADGE_STYLES.hermes;
    const color = p.color || '#06b6d4';
    const liveAgent = (typeof agents !== 'undefined' && Array.isArray(agents))
      ? agents.find(a => a.name.toLowerCase() === p.name.toLowerCase())
      : null;
    const isWorking = liveAgent && liveAgent.state === 'working';
    const currentModel = p.model || liveAgent?.model || window.engineDefaultsMap[eng] || '';
    const shortModel = formatShortModelName(currentModel, eng);
    const safeName = p.name.replace(/'/g, "\\'");
    const safeModel = (currentModel || '').replace(/'/g, "\\'");
    const safeFleet = (p.fleet || (typeof window.getActiveInstanceKey === 'function' ? window.getActiveInstanceKey() : '') || 'default').replace(/'/g, "\\'");

    const chipGroup = document.createElement('div');
    chipGroup.className = 'inline-flex items-center rounded-lg bg-slate-900/95 border border-slate-800 hover:border-cyan-500/80 transition select-none shrink-0 shadow-sm overflow-hidden';

    const hasRoomModel = Boolean(p.is_room_model);
    const modelBadgeLabel = hasRoomModel ? `[RM] ${shortModel}` : shortModel;
    const modelBtnTitle = hasRoomModel 
      ? `Room-Specific LLM (${currentModel}) — Click to change`
      : `LLM: ${currentModel || 'Default'} — Click to customize`;
    const modelBtnBorder = hasRoomModel ? 'border-amber-500/80 text-amber-300' : 'border-slate-800 text-cyan-300';

    chipGroup.innerHTML = `
      <button type="button" onclick="insertWarRoomMention('${safeName}')" class="flex items-center gap-1.5 px-2 py-0.5 hover:bg-slate-800/90 cursor-pointer transition" title="${p.name} [${eng.toUpperCase()}] • ${p.role || 'Specialist'} • Click to insert @${p.name}">
        <span class="w-1.5 h-1.5 rounded-full ${isWorking ? 'bg-emerald-400 animate-pulse' : 'bg-emerald-500'} shrink-0"></span>
        <div class="w-3.5 h-3.5 rounded flex items-center justify-center text-[8.5px] font-pixel font-bold shrink-0" style="background: ${color}22; border: 1px solid ${color}; color: ${color};">
          ${p.name[0]}
        </div>
        <span class="text-slate-100 font-bold font-mono text-[10px]">${p.name}</span>
        <span class="text-[7.5px] font-mono px-1 py-0.2 rounded font-bold uppercase border ${engStyle}">[${eng.toUpperCase()}]</span>
      </button>
      <button type="button" onclick="openQuickModelPickerModal('${safeName}', '${eng}', '${safeModel}', '${safeFleet}')" class="px-1.5 py-0.5 border-l border-slate-800 bg-slate-950/80 hover:bg-cyan-950/80 text-[8.5px] font-mono ${modelBtnBorder} hover:text-cyan-200 flex items-center gap-0.5 cursor-pointer transition" title="${modelBtnTitle}">
        <span>🧠</span>
        <span class="max-w-[105px] truncate">${modelBadgeLabel}</span>
        <span class="text-[7px] text-slate-400">▾</span>
      </button>
    `;
    container.appendChild(chipGroup);
  });
}

let cachedBridgeChatAgents = [];

window.openWarRoomChatBridgeModal = async function() {
  const modal = document.getElementById('modal-warroom-chat-bridge');
  const agSel = document.getElementById('wr-bridge-agent-select');
  const allowCb = document.getElementById('wr-bridge-allow-broadcast');
  if (!modal || !agSel) return;
  try {
    const [caRes, rmRes] = await Promise.all([
      fetch('/api/chat-agents'),
      fetch('/api/war-room/rooms')
    ]);
    const caData = await caRes.json();
    const rmData = await rmRes.json();
    cachedBridgeChatAgents = caData.agents || [];
    const rid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
    const room = (rmData.rooms || []).find(r => r.id === rid) || {};
    const curLink = (room.linked_chat_workspaces || [])[0] || null;

    agSel.innerHTML = cachedBridgeChatAgents.map(a =>
      `<option value="${a.id}" ${curLink && curLink.agent_id === a.id ? 'selected' : ''}>${a.name || a.id} (${a.id})</option>`
    ).join('');
    if (allowCb) allowCb.checked = Boolean(curLink && curLink.allow_group_broadcast);
    onWarRoomBridgeAgentChange(curLink ? curLink.scope_id : '');
    modal.classList.remove('hidden');
  } catch (e) {
    alert(`Failed to load Chat Agent workspaces: ${e.message}`);
  }
};

window.closeWarRoomChatBridgeModal = function() {
  document.getElementById('modal-warroom-chat-bridge')?.classList.add('hidden');
};

window.onWarRoomBridgeAgentChange = function(preselectScope = '') {
  const agId = document.getElementById('wr-bridge-agent-select')?.value;
  const scSel = document.getElementById('wr-bridge-scope-select');
  if (!scSel) return;
  const ag = cachedBridgeChatAgents.find(a => a.id === agId);
  const scopes = (ag && ag.subdata_scopes) || [];
  scSel.innerHTML = scopes.map(s =>
    `<option value="${s.id}" ${s.id === preselectScope ? 'selected' : ''}>${s.business_name || s.name || s.id} (${s.id})</option>`
  ).join('') || '<option value="">No workspaces found</option>';
};

window.saveWarRoomChatBridge = async function() {
  const rid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  const aid = document.getElementById('wr-bridge-agent-select')?.value || '';
  const sid = document.getElementById('wr-bridge-scope-select')?.value || '';
  const allowBcast = Boolean(document.getElementById('wr-bridge-allow-broadcast')?.checked);
  if (!aid || !sid) {
    alert('Select a valid Chat Agent and Sub-Data Workspace.');
    return;
  }
  const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(rid)}/linked-workspaces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      linked_chat_workspaces: [{ agent_id: aid, scope_id: sid, allow_group_broadcast: allowBcast }]
    })
  });
  const data = await res.json();
  if (!res.ok) {
    alert(`Save failed: ${data.detail || 'Error'}`);
    return;
  }
  closeWarRoomChatBridgeModal();
  alert(`Linked ${aid}/${sid} to War Room (${allowBcast ? 'WhatsApp broadcast enabled' : 'read/publish only'}).`);
};

window.clearWarRoomChatBridge = async function() {
  const rid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  await fetch(`/api/war-room/rooms/${encodeURIComponent(rid)}/linked-workspaces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ linked_chat_workspaces: [] })
  });
  closeWarRoomChatBridgeModal();
};

// ==============================================================
// --- BL-WAR-62 Phase 2: 1-LEVEL BRANCH SUB-ROOMS & MERGE UI ---
// ==============================================================
let pendingBranchParentId = null;
let pendingBranchFromMsgId = null;
let cachedMergePreviewData = null;

window.openCreateBranchModal = async function(msgId = null, msgPreview = '') {
  const parentId = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  const meta = typeof getRoomMeta === 'function' ? getRoomMeta(parentId) : {};
  if (meta && meta.parentRoomId) {
    if (typeof showToast === 'function') showToast('Branching is limited to 1 level (Parent → Child only).', 'warning');
    else alert('Branching is limited to 1 level (Parent → Child only).');
    return;
  }

  pendingBranchParentId = parentId;
  pendingBranchFromMsgId = msgId ? String(msgId) : null;

  const modal = document.getElementById('modal-warroom-create-branch');
  if (!modal) return;

  const parentTab = consoleTabs.find(t => t.type === 'warroom' && (t.roomId || 'general') === parentId);
  const parentName = parentTab ? roomDisplayName(parentTab) : parentId;
  const parentNameEl = document.getElementById('branch-create-parent-name');
  if (parentNameEl) parentNameEl.textContent = parentName;

  const anchorBox = document.getElementById('branch-create-anchor-box');
  const anchorIdEl = document.getElementById('branch-create-anchor-id');
  const anchorPrevEl = document.getElementById('branch-create-anchor-preview');
  if (anchorBox) {
    if (pendingBranchFromMsgId || msgPreview) {
      anchorBox.classList.remove('hidden');
      if (anchorIdEl) anchorIdEl.textContent = pendingBranchFromMsgId ? `#${pendingBranchFromMsgId.slice(0, 8)}` : '';
      if (anchorPrevEl) anchorPrevEl.textContent = (msgPreview || 'Selected parent message').slice(0, 260);
    } else {
      anchorBox.classList.add('hidden');
    }
  }

  const nameInput = document.getElementById('branch-create-name-input');
  const topicInput = document.getElementById('branch-create-topic-input');
  if (nameInput) nameInput.value = '';
  if (topicInput) topicInput.value = '';

  const listEl = document.getElementById('branch-create-participants-list');
  const parentParts = getEffectiveWarRoomParticipants();
  if (listEl) {
    listEl.innerHTML = parentParts.map(p => {
      const pid = (p.id || p.name || '').toLowerCase();
      const eng = (p.engine || 'hermes').toLowerCase();
      const color = p.color || '#38bdf8';
      return `
        <label class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-[#090b0f] border border-white/[0.08] hover:border-cyan-500/50 cursor-pointer select-none">
          <input type="checkbox" value="${escRoomHtml(p.name || pid)}" checked onchange="updateBranchCreateAgentCount()" class="branch-create-cb accent-cyan-500 cursor-pointer" />
          <span class="w-5 h-5 rounded flex items-center justify-center text-[10px] font-bold shrink-0" style="background:${color}22;border:1px solid ${color};color:${color}">${escRoomHtml((p.name || '?')[0])}</span>
          <span class="truncate text-slate-200 font-medium flex-1">${escRoomHtml(p.name || pid)}</span>
          <span class="text-[8.5px] font-mono uppercase text-slate-400">${escRoomHtml(eng)}</span>
        </label>`;
    }).join('') || '<div class="col-span-2 text-slate-500 text-center py-2">Will inherit parent room agents</div>';
  }
  updateBranchCreateAgentCount();

  modal.classList.remove('hidden');
  if (nameInput) setTimeout(() => nameInput.focus(), 40);
};

window.closeCreateBranchModal = function() {
  document.getElementById('modal-warroom-create-branch')?.classList.add('hidden');
  pendingBranchParentId = null;
  pendingBranchFromMsgId = null;
};

window.updateBranchCreateAgentCount = function() {
  const checked = document.querySelectorAll('.branch-create-cb:checked').length;
  const el = document.getElementById('branch-create-agent-count');
  if (el) el.textContent = `${checked} selected`;
};

window.submitCreateBranchModal = async function() {
  const parentId = pendingBranchParentId || activeWarRoomId || 'general';
  const nameInput = document.getElementById('branch-create-name-input');
  const topicInput = document.getElementById('branch-create-topic-input');
  const submitBtn = document.getElementById('branch-create-submit-btn');

  const cleanName = (nameInput ? nameInput.value.trim() : '') || `branch-${Date.now().toString().slice(-4)}`;
  const cleanTopic = (topicInput ? topicInput.value.trim() : '') || cleanName;
  const selectedAgents = Array.from(document.querySelectorAll('.branch-create-cb:checked')).map(cb => cb.value);

  if (submitBtn) submitBtn.disabled = true;
  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(parentId)}/branch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: cleanName,
        topic: cleanTopic,
        branch_from_msg_id: pendingBranchFromMsgId,
        participants: selectedAgents.length > 0 ? selectedAgents : null
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);

    const created = data.room;
    closeCreateBranchModal();
    if (created && created.id) {
      if (typeof syncRoomRecordFromApi === 'function') syncRoomRecordFromApi(created);
      const tabId = 'tab-warroom-' + created.id;
      activateConsoleTab(tabId);
      if (typeof showToast === 'function') showToast(`Created sub-room branch "${created.name}".`, 'success');
    }
  } catch (e) {
    if (typeof showToast === 'function') showToast(`Branch failed: ${e.message}`, 'error');
    else alert(`Failed to create branch: ${e.message}`);
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
};

window.jumpToActiveBranchParent = function() {
  const rid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  const meta = typeof getRoomMeta === 'function' ? getRoomMeta(rid) : {};
  if (!meta || !meta.parentRoomId) return;
  const parentTab = consoleTabs.find(t => t.type === 'warroom' && (t.roomId || 'general') === meta.parentRoomId);
  if (parentTab) activateConsoleTab(parentTab.id);
};

window.openMergeBranchModal = async function() {
  const branchId = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  const meta = typeof getRoomMeta === 'function' ? getRoomMeta(branchId) : {};
  if (!meta || !meta.parentRoomId) {
    if (typeof showToast === 'function') showToast('This room is not a sub-room branch.', 'info');
    return;
  }

  const modal = document.getElementById('modal-warroom-merge-branch');
  if (!modal) return;
  modal.classList.remove('hidden');

  const statusMsg = document.getElementById('branch-merge-status-msg');
  if (statusMsg) statusMsg.textContent = '';

  await refreshBranchMergePreview(true);
};

window.closeMergeBranchModal = function() {
  document.getElementById('modal-warroom-merge-branch')?.classList.add('hidden');
};

window.refreshBranchMergePreview = async function(useLlm = true) {
  const branchId = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  const statsEl = document.getElementById('branch-merge-stats-text');
  const delivEl = document.getElementById('branch-merge-deliverables-list');
  const summaryEl = document.getElementById('branch-merge-summary-input');
  const modeEl = document.getElementById('branch-merge-summary-mode');
  const conflictRow = document.getElementById('branch-merge-conflict-row');
  const srcNameEl = document.getElementById('branch-merge-source-name');
  const parentNameEl = document.getElementById('branch-merge-parent-name');

  if (statsEl) statsEl.textContent = 'Scanning deliverables & drafting executive summary...';
  if (delivEl) delivEl.innerHTML = '<div class="p-4 text-center text-slate-500 animate-pulse">Scanning branch deliverables...</div>';

  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(branchId)}/merge-preview?use_llm=${useLlm ? 'true' : 'false'}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    cachedMergePreviewData = data;

    if (srcNameEl) srcNameEl.textContent = data.branch_name || branchId;
    if (parentNameEl) parentNameEl.textContent = data.parent_name || data.parent_id;

    const delivs = Array.isArray(data.deliverables) ? data.deliverables : [];
    const conflicts = Number(data.conflict_count || 0);
    if (statsEl) {
      statsEl.textContent = `${delivs.length} Deliverable${delivs.length === 1 ? '' : 's'} · 1 Executive Summary · ${conflicts} Conflict${conflicts === 1 ? '' : 's'}`;
    }
    if (modeEl) {
      modeEl.textContent = data.summary_mode === 'llm' ? 'LLM Draft (editable)' : 'Deterministic Draft (editable)';
    }
    if (summaryEl) summaryEl.value = data.summary || '';
    if (conflictRow) conflictRow.classList.toggle('hidden', conflicts === 0);

    if (delivEl) {
      if (delivs.length === 0) {
        delivEl.innerHTML = '<div class="p-4 text-center text-slate-500">No files in branch deliverables/ (only Executive Summary will be merged).</div>';
      } else {
        delivEl.innerHTML = delivs.map(d => `
          <label class="flex items-center justify-between gap-2 px-3 py-2 hover:bg-white/[0.03] cursor-pointer select-none">
            <div class="flex items-center gap-2 min-w-0">
              <input type="checkbox" value="${escRoomHtml(d.rel_path)}" checked class="branch-merge-deliv-cb accent-emerald-500 cursor-pointer shrink-0" />
              <span class="font-mono text-[11.5px] text-slate-200 truncate">${escRoomHtml(d.rel_path)}</span>
              ${d.conflict ? `<span class="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/35 shrink-0" title="Exists in parent (${escRoomHtml(d.parent_size_str)})">conflict</span>` : ''}
            </div>
            <span class="text-[10.5px] font-mono text-slate-500 shrink-0">${escRoomHtml(d.size_str)}</span>
          </label>`).join('');
      }
    }
  } catch (e) {
    if (statsEl) statsEl.textContent = `Preview failed: ${e.message}`;
    if (delivEl) delivEl.innerHTML = `<div class="p-4 text-center text-rose-400">${escRoomHtml(e.message)}</div>`;
  }
};

window.toggleAllMergeDeliverables = function(checked) {
  document.querySelectorAll('.branch-merge-deliv-cb').forEach(cb => { cb.checked = Boolean(checked); });
};

window.submitMergeBranchModal = async function() {
  const branchId = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  const summaryEl = document.getElementById('branch-merge-summary-input');
  const overwriteCb = document.getElementById('branch-merge-overwrite-cb');
  const archiveCb = document.getElementById('branch-merge-archive-cb');
  const confirmBtn = document.getElementById('branch-merge-confirm-btn');
  const statusMsg = document.getElementById('branch-merge-status-msg');

  const summary = (summaryEl ? summaryEl.value.trim() : '');
  if (!summary) {
    if (statusMsg) statusMsg.textContent = 'Please provide an executive summary before merging.';
    return;
  }
  const selectedDeliverables = Array.from(document.querySelectorAll('.branch-merge-deliv-cb:checked')).map(cb => cb.value);

  if (confirmBtn) confirmBtn.disabled = true;
  if (statusMsg) statusMsg.textContent = 'Merging summary & copying deliverables...';

  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(branchId)}/merge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        summary,
        selected_deliverables: selectedDeliverables,
        overwrite_conflicts: Boolean(overwriteCb && overwriteCb.checked),
        auto_archive: Boolean(!archiveCb || archiveCb.checked)
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);

    if (data.room && typeof syncRoomRecordFromApi === 'function') syncRoomRecordFromApi(data.room);
    closeMergeBranchModal();

    const copiedCount = Array.isArray(data.copied_files) ? data.copied_files.length : 0;
    if (typeof showToast === 'function') {
      showToast(`Merged into parent (${copiedCount} deliverable${copiedCount === 1 ? '' : 's'} copied).`, 'success');
    }

    // Jump operator straight to parent room to inspect the merged summary card
    const parentTab = consoleTabs.find(t => t.type === 'warroom' && (t.roomId || 'general') === data.parent_room_id);
    if (parentTab) {
      activateConsoleTab(parentTab.id);
    } else {
      renderConsoleTabs();
    }
  } catch (e) {
    if (statusMsg) statusMsg.textContent = `Merge failed: ${e.message}`;
  } finally {
    if (confirmBtn) confirmBtn.disabled = false;
  }
};

// ==============================================================
// --- BL-WAR-62: AGENT-PROPOSED BRANCH APPROVAL (HUMAN-IN-LOOP) ---
// ==============================================================
window.approveProposedBranch = async function(proposal, inquiryId = null, agentName = null, btnEl = null) {
  if (!proposal || !proposal.name) return;
  const parentId = proposal.parent_room_id || (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) || 'general';
  const prevText = btnEl ? btnEl.textContent : '';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = 'Creating branch...';
  }
  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(parentId)}/branch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: proposal.name,
        topic: proposal.topic || proposal.reason || proposal.name,
        branch_from_msg_id: proposal.branch_from_msg_id || null,
        participants: Array.isArray(proposal.agents) && proposal.agents.length > 0 ? proposal.agents : null
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);

    if (inquiryId && typeof resolveInquiry === 'function') {
      await resolveInquiry(inquiryId, agentName || proposal.proposed_by || '');
    }
    const created = data.room;
    if (created && created.id) {
      if (typeof syncRoomRecordFromApi === 'function') syncRoomRecordFromApi(created);
      activateConsoleTab('tab-warroom-' + created.id);
      if (typeof showToast === 'function') {
        showToast(`Approved & created sub-room branch "${created.name}".`, 'success');
      }
    }
  } catch (e) {
    if (typeof showToast === 'function') showToast(`Branch creation failed: ${e.message}`, 'error');
    else alert(`Branch creation failed: ${e.message}`);
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = prevText || 'Approve & Create Branch';
    }
  }
};

window.customizeProposedBranch = async function(proposal) {
  if (!proposal) return;
  await openCreateBranchModal(proposal.branch_from_msg_id || null, proposal.reason || proposal.topic || '');
  const nameInput = document.getElementById('branch-create-name-input');
  const topicInput = document.getElementById('branch-create-topic-input');
  if (nameInput && proposal.name) nameInput.value = proposal.name;
  if (topicInput && (proposal.topic || proposal.reason)) topicInput.value = proposal.topic || proposal.reason;
  if (Array.isArray(proposal.agents) && proposal.agents.length > 0) {
    const wanted = new Set(proposal.agents.map(a => String(a).toLowerCase()));
    document.querySelectorAll('.branch-create-cb').forEach(cb => {
      cb.checked = wanted.has(String(cb.value || '').toLowerCase());
    });
    updateBranchCreateAgentCount();
  }
};

window.approveProposedBranchByKey = function(key, btnEl = null) {
  const payload = window._branchProposalPayloads && window._branchProposalPayloads[key];
  if (!payload) return;
  let matchedInqId = null;
  if (typeof activeRoomInquiries !== 'undefined' && Array.isArray(activeRoomInquiries)) {
    const found = activeRoomInquiries.find(i =>
      i && i.branch_proposal && (
        (payload.branch_from_msg_id && i.branch_proposal.branch_from_msg_id === payload.branch_from_msg_id) ||
        String(i.branch_proposal.name || '').toLowerCase() === String(payload.name || '').toLowerCase()
      )
    );
    if (found) matchedInqId = found.id;
  }
  approveProposedBranch(payload, matchedInqId, payload.proposed_by || null, btnEl);
};

window.customizeProposedBranchByKey = function(key) {
  const payload = window._branchProposalPayloads && window._branchProposalPayloads[key];
  if (!payload) return;
  customizeProposedBranch(payload);
};
