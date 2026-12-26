/**
 * @module chat/war_room_tabs_switcher.js
 * @description War Room Multi-Tab Navigation & Room Switcher.
 * Maintains active console mode (`direct` / `warroom`), `activeWarRoomId`, console tabs,
 * searchable room switcher pill, and live/unread room indicators.
 *
 * Part of the Console & War Room chat subsystem (concatenated globally by frontend/build.py).
 */

// ==============================================================
// --- BL-CHAT-18: MULTI-TAB CHAT & WAR ROOM MANAGEMENT ---
// ==============================================================
let currentConsoleMode = 'direct'; // 'direct' | 'warroom'
let activeConsoleTabId = 'tab-direct-default';
let activeWarRoomId = 'general';
let warRoomParticipants = [];
let warRoomDictating = false;
let warRoomRecognition = null;

let consoleTabs = [
  { id: 'tab-direct-default', type: 'direct', title: '1-on-1', agent: 'Solaris', closable: false },
  { id: 'tab-warroom-general', type: 'warroom', title: 'War Room: General', roomId: 'general', closable: false }
];

// ==============================================================
// --- BL-WAR-62 Phase 1: COLLAPSIBLE LEFT RAIL & ⌘K SWITCHER ---
// Scalable War Room navigation with Pinned / Active / Archived
// buckets, All / Live / Needs You triage filters, and centered
// keyboard-navigable ⌘K Quick Switcher.
// ==============================================================
const ROOM_PREFIX_RE = /^War Room:\s*/i;
const roomActivity = {
  live: new Set(),
  unread: {},
  orch: {},
  tasks: {},
  inquiries: {},
  meta: {} // rid -> { pinned, archived, tags, folder, lastActivityAt }
};
let roomSwitcherOpen = false;
let roomSwitcherQuery = '';
let roomSwitcherRenamingId = null;
let roomSwitcherSelectedIdx = 0;
let roomPillRenaming = false;

let warRoomRailCollapsed = false;
try {
  warRoomRailCollapsed = localStorage.getItem('nexusdesk_warroom_rail_collapsed') === '1';
} catch (_) {}
let warRoomRailFilter = 'all'; // 'all' | 'live' | 'needs_you'
let warRoomRailQuery = '';
let warRoomRailArchivedOpen = false;
const collapsedBranchParents = new Set();

window.toggleParentBranchesExpanded = function(parentRid, event) {
  if (event) event.stopPropagation();
  const key = parentRid || 'general';
  if (collapsedBranchParents.has(key)) collapsedBranchParents.delete(key);
  else collapsedBranchParents.add(key);
  renderWarRoomRail();
};

window.isActiveWarRoomBranch = function() {
  const rid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  return Boolean(getRoomMeta(rid).parentRoomId);
};

// 1-on-1 Direct Chat Left Rail state
let agentRailFilter = 'all'; // 'all' | 'online' | 'active'
let pinnedAgentKeys = new Set(['solaris']);
try {
  const savedPins = JSON.parse(localStorage.getItem('nexusdesk_pinned_agents') || 'null');
  if (Array.isArray(savedPins)) pinnedAgentKeys = new Set(savedPins.map(x => String(x).toLowerCase()));
} catch (_) {}

function getAgentRailKey(a) {
  return String((a && (a.id || a.name)) || '').trim().toLowerCase();
}

function isAgentActiveState(a) {
  const st = String((a && a.state) || '').toLowerCase();
  return st === 'working' || st === 'busy' || st === 'running' || st === 'thinking';
}

function isAgentOnlineState(a) {
  const st = String((a && a.state) || '').toLowerCase();
  return st !== 'offline' && st !== 'stopped' && st !== 'error' && st !== 'disabled';
}

window.toggleAgentPin = function(agentKey, event) {
  if (event) event.stopPropagation();
  const key = String(agentKey || '').toLowerCase();
  if (!key) return;
  if (pinnedAgentKeys.has(key)) pinnedAgentKeys.delete(key);
  else pinnedAgentKeys.add(key);
  try {
    localStorage.setItem('nexusdesk_pinned_agents', JSON.stringify(Array.from(pinnedAgentKeys)));
  } catch (_) {}
  renderWarRoomRail();
};

window.handleRailCtaClick = function() {
  if (currentConsoleMode === 'direct') {
    if (typeof createNewDirectChatTabPrompt === 'function') createNewDirectChatTabPrompt();
  } else {
    if (typeof createNewWarRoomTabPrompt === 'function') createNewWarRoomTabPrompt();
  }
};

window.selectAgentFromRail = function(agentKey) {
  const list = (typeof agents !== 'undefined' && Array.isArray(agents)) ? agents : [];
  const target = list.find(a => getAgentRailKey(a) === agentKey || String(a.name || '').toLowerCase() === agentKey);
  if (!target) return;
  if (typeof selectAgent === 'function') selectAgent(target);
  const activeTab = consoleTabs.find(t => t.id === activeConsoleTabId && t.type === 'direct');
  if (activeTab) {
    activeTab.agent = target.name;
    activeTab.title = `1-on-1: ${target.name}`;
  }
  closeWarRoomMobileDrawer();
  renderConsoleTabs();
};

function roomDisplayName(tab) {
  return (tab.title || '').replace(ROOM_PREFIX_RE, '') || 'Room';
}

function escRoomHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function getRoomMeta(rid) {
  const key = rid || 'general';
  return roomActivity.meta[key] || {
    pinned: false,
    archived: false,
    tags: [],
    folder: '',
    lastActivityAt: 0,
    parentRoomId: null,
    branchFromMsgId: null,
    branchStatus: null,
    mergedSummaryMsgId: null,
    mergedAt: null
  };
}

function syncRoomRecordFromApi(room) {
  if (!room || !room.id) return;
  const rid = room.id;
  roomActivity.orch[rid] = room.orchestrator || null;
  if (typeof room.running_tasks === 'number') roomActivity.tasks[rid] = room.running_tasks;
  if (typeof room.pending_inquiries === 'number') roomActivity.inquiries[rid] = room.pending_inquiries;
  const parentRoomId = room.parent_room_id || null;
  roomActivity.meta[rid] = {
    pinned: Boolean(room.pinned),
    archived: rid === 'general' ? false : Boolean(room.archived),
    tags: Array.isArray(room.tags) ? room.tags : [],
    folder: room.folder || '',
    lastActivityAt: Number(room.last_activity_at || room.created_at || 0),
    parentRoomId: parentRoomId,
    branchFromMsgId: room.branch_from_msg_id || null,
    branchStatus: room.branch_status || (parentRoomId ? 'open' : null),
    mergedSummaryMsgId: room.merged_summary_msg_id || null,
    mergedAt: room.merged_at || null
  };
  const existing = consoleTabs.find(t => t.roomId === rid);
  if (existing) {
    if (room.name && rid !== 'general') existing.title = `War Room: ${room.name}`;
    if (room.participants) existing.participants = room.participants;
  } else if (rid !== 'general') {
    consoleTabs.push({
      id: 'tab-warroom-' + rid,
      type: 'warroom',
      title: `War Room: ${room.name}`,
      roomId: rid,
      participants: room.participants || null,
      closable: true
    });
  }
}

function isRoomLive(rid) {
  return roomActivity.live.has(rid) || (roomActivity.tasks[rid] || 0) > 0;
}

function isRoomNeedsYou(rid) {
  return (roomActivity.inquiries[rid] || 0) > 0;
}

function sortRoomTabsForRail(list) {
  return list.slice().sort((a, b) => {
    const ra = a.roomId || 'general';
    const rb = b.roomId || 'general';
    const liveDiff = (isRoomLive(rb) ? 1 : 0) - (isRoomLive(ra) ? 1 : 0);
    if (liveDiff !== 0) return liveDiff;
    const inqDiff = (isRoomNeedsYou(rb) ? 1 : 0) - (isRoomNeedsYou(ra) ? 1 : 0);
    if (inqDiff !== 0) return inqDiff;
    const ta = getRoomMeta(ra).lastActivityAt || 0;
    const tb = getRoomMeta(rb).lastActivityAt || 0;
    if (tb !== ta) return tb - ta;
    if (ra === 'general') return -1;
    if (rb === 'general') return 1;
    return roomDisplayName(a).localeCompare(roomDisplayName(b));
  });
}

function applyWarRoomRailCollapseState() {
  const rail = document.getElementById('warroom-left-rail');
  if (!rail) return;
  rail.classList.toggle('is-collapsed', Boolean(warRoomRailCollapsed));
}

window.toggleWarRoomRailCollapsed = function() {
  warRoomRailCollapsed = !warRoomRailCollapsed;
  try {
    localStorage.setItem('nexusdesk_warroom_rail_collapsed', warRoomRailCollapsed ? '1' : '0');
  } catch (_) {}
  applyWarRoomRailCollapseState();
};

window.openWarRoomMobileDrawer = function() {
  const rail = document.getElementById('warroom-left-rail');
  const backdrop = document.getElementById('warroom-rail-backdrop');
  if (rail) rail.classList.add('mobile-open');
  if (backdrop) backdrop.classList.remove('hidden');
};

window.closeWarRoomMobileDrawer = function() {
  const rail = document.getElementById('warroom-left-rail');
  const backdrop = document.getElementById('warroom-rail-backdrop');
  if (rail) rail.classList.remove('mobile-open');
  if (backdrop) backdrop.classList.add('hidden');
};

window.handleWarRoomRailToggleClick = function() {
  if (window.innerWidth < 1024) {
    const rail = document.getElementById('warroom-left-rail');
    if (rail && rail.classList.contains('mobile-open')) closeWarRoomMobileDrawer();
    else openWarRoomMobileDrawer();
  } else {
    toggleWarRoomRailCollapsed();
  }
};

window.switchRailMode = function(mode) {
  if (mode === 'direct') {
    switchConsoleMode('direct', true);
  } else {
    switchConsoleMode('warroom', true);
  }
  closeWarRoomMobileDrawer();
};

window.setWarRoomRailFilter = function(filter) {
  if (currentConsoleMode === 'direct') agentRailFilter = filter || 'all';
  else warRoomRailFilter = filter || 'all';
  renderWarRoomRail();
};

window.handleWarRoomRailSearch = function(val) {
  warRoomRailQuery = val || '';
  renderWarRoomRail();
};

window.toggleWarRoomRailArchived = function() {
  warRoomRailArchivedOpen = !warRoomRailArchivedOpen;
  renderWarRoomRail();
};

window.toggleWarRoomPin = async function(roomId, event) {
  if (event) event.stopPropagation();
  const rid = roomId || 'general';
  const prev = { ...getRoomMeta(rid) };
  const nextPinned = !prev.pinned;
  roomActivity.meta[rid] = {
    ...prev,
    pinned: nextPinned,
    archived: nextPinned ? false : prev.archived
  };
  renderWarRoomRail();
  renderConsoleTabs();
  if (roomSwitcherOpen) renderRoomSwitcherPanel();
  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(rid)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pinned: nextPinned })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data.room) syncRoomRecordFromApi(data.room);
  } catch (e) {
    roomActivity.meta[rid] = prev;
    console.error('Failed to toggle pin:', e);
  }
  renderWarRoomRail();
  renderConsoleTabs();
  if (roomSwitcherOpen) renderRoomSwitcherPanel();
};

window.toggleWarRoomArchive = async function(roomId, event) {
  if (event) event.stopPropagation();
  const rid = roomId || 'general';
  if (rid === 'general') return;
  const prev = { ...getRoomMeta(rid) };
  const nextArchived = !prev.archived;
  roomActivity.meta[rid] = {
    ...prev,
    archived: nextArchived,
    pinned: nextArchived ? false : prev.pinned
  };
  renderWarRoomRail();
  renderConsoleTabs();
  if (roomSwitcherOpen) renderRoomSwitcherPanel();
  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(rid)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ archived: nextArchived })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data.room) syncRoomRecordFromApi(data.room);
    if (typeof showToast === 'function') {
      showToast(nextArchived ? 'Room moved to Archived.' : 'Room restored to Active Missions.', 'info');
    }
  } catch (e) {
    roomActivity.meta[rid] = prev;
    console.error('Failed to toggle archive:', e);
  }
  renderWarRoomRail();
  renderConsoleTabs();
  if (roomSwitcherOpen) renderRoomSwitcherPanel();
};

function buildRailRowHtml(tab) {
  const rid = tab.roomId || 'general';
  const meta = getRoomMeta(rid);
  const isCurrent = currentConsoleMode === 'warroom' && (tab.id === activeConsoleTabId || rid === activeWarRoomId);
  const live = isRoomLive(rid);
  const tasks = roomActivity.tasks[rid] || 0;
  const inqs = roomActivity.inquiries[rid] || 0;
  const unread = roomActivity.unread[rid] || 0;
  const isGeneral = rid === 'general';
  const safeTabId = escRoomHtml(tab.id);
  const safeRid = escRoomHtml(rid);
  const displayName = roomDisplayName(tab);

  let dotClass = 'bg-slate-600';
  let dotTitle = 'Idle';
  if (live) {
    dotClass = 'bg-emerald-400 animate-pulse';
    dotTitle = tasks > 0 ? `Live (${tasks} running task${tasks > 1 ? 's' : ''})` : 'Live reasoning';
  } else if (inqs > 0) {
    dotClass = 'bg-amber-400 animate-pulse';
    dotTitle = `${inqs} pending inquiry`;
  } else if (isGeneral) {
    dotClass = 'bg-sky-400';
    dotTitle = 'Default General War Room';
  }

  let badgeHtml = '';
  if (inqs > 0) {
    badgeHtml = `<span class="rail-triage-pill rail-triage-inquiry">${inqs} ${inqs === 1 ? 'inquiry' : 'inquiries'}</span>`;
  } else if (tasks > 0) {
    badgeHtml = `<span class="rail-triage-pill rail-triage-tasks">${tasks} ${tasks === 1 ? 'task' : 'tasks'}</span>`;
  } else if (live) {
    badgeHtml = `<span class="rail-triage-pill rail-triage-tasks">live</span>`;
  } else if (unread > 0) {
    badgeHtml = `<span class="rail-triage-pill rail-triage-unread">${unread}</span>`;
  }

  return `
    <div class="rail-room-row group ${isCurrent ? 'is-active' : ''}" onclick="activateConsoleTab('${safeTabId}'); closeWarRoomMobileDrawer();" title="${escRoomHtml(displayName)}${meta.archived ? ' (Archived)' : ''}">
      <span class="w-2 h-2 rounded-full shrink-0 ${dotClass}" title="${escRoomHtml(dotTitle)}"></span>
      <span class="flex-1 min-w-0 truncate">${escRoomHtml(displayName)}</span>
      ${badgeHtml}
      <div class="rail-row-actions flex items-center gap-0.5 shrink-0">
        <button type="button" onclick="toggleWarRoomPin('${safeRid}', event)" class="p-1 rounded hover:bg-white/[0.08] ${meta.pinned ? 'text-amber-300' : 'text-slate-400 hover:text-amber-300'} transition cursor-pointer" title="${meta.pinned ? 'Unpin room' : 'Pin room'}">
          <svg class="w-3 h-3" viewBox="0 0 24 24" fill="${meta.pinned ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>
        </button>
        ${!isGeneral ? `
          <button type="button" onclick="toggleWarRoomArchive('${safeRid}', event)" class="p-1 rounded hover:bg-white/[0.08] text-slate-400 hover:text-slate-200 transition cursor-pointer" title="${meta.archived ? 'Restore from Archive' : 'Archive room'}">
            <svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><line x1="10" y1="12" x2="14" y2="12"/></svg>
          </button>
        ` : ''}
      </div>
    </div>`;
}

function buildAgentRailRowHtml(a) {
  const key = getAgentRailKey(a);
  const name = String(a.name || key || 'Agent');
  const eng = String(a.engine || 'hermes').toLowerCase();
  const color = a.color || '#10b981';
  const isPinned = pinnedAgentKeys.has(key) || pinnedAgentKeys.has(name.toLowerCase());
  const isCurrent = (typeof selectedAgent !== 'undefined' && selectedAgent) && (
    getAgentRailKey(selectedAgent) === key || String(selectedAgent.name || '').toLowerCase() === name.toLowerCase()
  );
  const working = isAgentActiveState(a);
  const online = isAgentOnlineState(a);
  const dotClass = working
    ? 'bg-emerald-400 animate-pulse'
    : (online ? 'bg-emerald-500' : 'bg-slate-600');
  const dotTitle = working ? 'Working' : (online ? 'Online / Ready' : 'Offline');
  const initials = name.length >= 2 && name.toLowerCase() === 'scribe' ? 'Sc' : name[0].toUpperCase();
  const safeKey = escRoomHtml(key);

  return `
    <div class="rail-room-row group ${isCurrent ? 'is-active' : ''}" onclick="selectAgentFromRail('${safeKey}')" title="${escRoomHtml(name)} • ${escRoomHtml(a.role || eng.toUpperCase())}">
      <span class="w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}" title="${dotTitle}"></span>
      <span class="w-6 h-6 rounded-md flex items-center justify-center text-[10px] font-bold shrink-0 font-sans" style="background:${color}24;border:1px solid ${color}88;color:${color}">${escRoomHtml(initials)}</span>
      <span class="flex-1 min-w-0 truncate flex items-center gap-1.5">
        <span class="truncate">${escRoomHtml(name)}</span>
        <span class="text-[8.5px] font-mono px-1 py-0.5 rounded uppercase bg-white/[0.04] text-slate-400 border border-white/[0.07] shrink-0">${escRoomHtml(eng)}</span>
      </span>
      <div class="rail-row-actions flex items-center gap-0.5 shrink-0">
        <button type="button" onclick="toggleAgentPin('${safeKey}', event)" class="p-1 rounded hover:bg-white/[0.08] ${isPinned ? 'text-amber-300' : 'text-slate-400 hover:text-amber-300'} transition cursor-pointer" title="${isPinned ? 'Unpin agent' : 'Pin agent'}">
          <svg class="w-3 h-3" viewBox="0 0 24 24" fill="${isPinned ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>
        </button>
      </div>
    </div>`;
}

function renderWarRoomRail() {
  applyWarRoomRailCollapseState();

  // Sync mode switcher buttons
  const wrBtn = document.getElementById('rail-mode-warroom-btn');
  const dirBtn = document.getElementById('rail-mode-direct-btn');
  const colDirBtn = document.getElementById('rail-collapsed-direct-btn');
  const isDirect = currentConsoleMode === 'direct';
  if (wrBtn && dirBtn) {
    wrBtn.className = `flex-1 py-1 px-2 rounded-md text-[11px] transition cursor-pointer truncate ${!isDirect ? 'bg-[#161b24] text-white font-semibold' : 'text-slate-400 hover:text-slate-200 font-medium'}`;
    dirBtn.className = `flex-1 py-1 px-2 rounded-md text-[11px] transition cursor-pointer truncate ${isDirect ? 'bg-[#161b24] text-white font-semibold' : 'text-slate-400 hover:text-slate-200 font-medium'}`;
  }
  if (colDirBtn) {
    colDirBtn.className = `w-9 h-9 rounded-lg flex items-center justify-center transition cursor-pointer shrink-0 text-xs font-mono font-bold ${isDirect ? 'bg-[#161b24] text-white border border-white/15' : 'text-slate-400 hover:text-white hover:bg-white/[0.06]'}`;
  }

  // Sync global top breadcrumb when Console tab is active
  const consoleTab = document.getElementById('tab-console');
  if (consoleTab && !consoleTab.classList.contains('hidden')) {
    const bTitleEl = document.getElementById('header-breadcrumb-title');
    if (bTitleEl) bTitleEl.innerText = isDirect ? '1-on-1 Direct Chat' : 'War Rooms';
  }

  // Sync search placeholder & bottom CTA label
  const searchEl = document.getElementById('warroom-rail-search');
  if (searchEl) searchEl.placeholder = isDirect ? 'Search agents...' : 'Search rooms...';
  const ctaLabel = document.getElementById('warroom-rail-cta-label');
  if (ctaLabel) ctaLabel.textContent = isDirect ? 'Open 1-on-1 Tab' : 'New War Room';
  const colCtaBtn = document.getElementById('rail-collapsed-cta-btn');
  if (colCtaBtn) colCtaBtn.title = isDirect ? 'Open 1-on-1 Tab' : 'New War Room';

  const filtersEl = document.getElementById('warroom-rail-filters');
  const listEl = document.getElementById('warroom-rail-list');
  const colList = document.getElementById('warroom-rail-collapsed-list');
  const q = (warRoomRailQuery || '').trim().toLowerCase();

  if (isDirect) {
    const allAgents = (typeof agents !== 'undefined' && Array.isArray(agents)) ? agents : [];
    const onlineCount = allAgents.filter(isAgentOnlineState).length;
    const activeCount = allAgents.filter(isAgentActiveState).length;

    if (filtersEl) {
      filtersEl.innerHTML = `
        <button type="button" data-rail-filter="all" onclick="setWarRoomRailFilter('all')" class="rail-filter-pill ${agentRailFilter === 'all' ? 'is-active' : ''}">All <span class="opacity-75">(${allAgents.length})</span></button>
        <button type="button" data-rail-filter="online" onclick="setWarRoomRailFilter('online')" class="rail-filter-pill ${agentRailFilter === 'online' ? 'is-active' : ''}">Online <span class="opacity-75">(${onlineCount})</span></button>
        <button type="button" data-rail-filter="active" onclick="setWarRoomRailFilter('active')" class="rail-filter-pill ${agentRailFilter === 'active' ? 'is-active' : ''}"><span class="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0"></span>Active <span class="opacity-75">(${activeCount})</span></button>`;
    }

    const filteredAgents = allAgents.filter(a => {
      if (q) {
        const hay = `${a.name || ''} ${a.engine || ''} ${a.role || ''} ${a.id || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (agentRailFilter === 'online') return isAgentOnlineState(a);
      if (agentRailFilter === 'active') return isAgentActiveState(a);
      return true;
    });

    const isPinnedAgent = (a) => pinnedAgentKeys.has(getAgentRailKey(a)) || pinnedAgentKeys.has(String(a.name || '').toLowerCase());
    const pinnedAgents = filteredAgents.filter(isPinnedAgent);
    const otherAgents = filteredAgents.filter(a => !isPinnedAgent(a));

    if (listEl) {
      let html = '';
      if (pinnedAgents.length > 0) {
        html += `<div class="space-y-0.5"><div class="rail-section-label">Pinned</div>${pinnedAgents.map(buildAgentRailRowHtml).join('')}</div>`;
      }
      if (otherAgents.length > 0) {
        html += `<div class="space-y-0.5"><div class="rail-section-label">Fleet Agents</div>${otherAgents.map(buildAgentRailRowHtml).join('')}</div>`;
      }
      if (!html) {
        html = `<div class="py-8 px-3 text-center text-[11px] text-slate-500">${allAgents.length ? 'No agents match this filter.' : 'Loading fleet agents...'}</div>`;
      }
      listEl.innerHTML = html;
    }

    if (colList) {
      const ordered = [...allAgents.filter(isPinnedAgent), ...allAgents.filter(a => !isPinnedAgent(a))];
      colList.innerHTML = ordered.map(a => {
        const key = getAgentRailKey(a);
        const name = String(a.name || 'A');
        const color = a.color || '#10b981';
        const isCurrent = (typeof selectedAgent !== 'undefined' && selectedAgent) && (
          getAgentRailKey(selectedAgent) === key || String(selectedAgent.name || '').toLowerCase() === name.toLowerCase()
        );
        const working = isAgentActiveState(a);
        const online = isAgentOnlineState(a);
        const dot = working
          ? '<span class="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-400 border border-[#0d1016] animate-pulse"></span>'
          : (online ? '<span class="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-500 border border-[#0d1016]"></span>' : '');
        const ch = name.length >= 2 && name.toLowerCase() === 'scribe' ? 'Sc' : name[0].toUpperCase();
        return `
          <button type="button" onclick="selectAgentFromRail('${escRoomHtml(key)}')"
                  class="relative w-9 h-9 rounded-lg flex items-center justify-center text-[11px] font-bold transition cursor-pointer shrink-0 ${isCurrent ? 'ring-1 ring-white/30 shadow-sm' : 'opacity-80 hover:opacity-100'}"
                  style="background:${color}22;border:1px solid ${color}77;color:${color}"
                  title="${escRoomHtml(name)} (${escRoomHtml((a.engine || 'hermes').toUpperCase())})">
            ${escRoomHtml(ch)}
            ${dot}
          </button>`;
      }).join('');
    }
    return;
  }

  // --- WAR ROOMS MODE (1-Level Parent -> Child Branch Tree, BL-WAR-62 Phase 2) ---
  const roomTabs = consoleTabs.filter(t => t.type === 'warroom');
  const roomTabById = new Map(roomTabs.map(t => [t.roomId || 'general', t]));
  const nonArchived = roomTabs.filter(t => !getRoomMeta(t.roomId || 'general').archived);
  const liveCount = roomTabs.filter(t => isRoomLive(t.roomId || 'general')).length;
  const needsCount = roomTabs.filter(t => isRoomNeedsYou(t.roomId || 'general')).length;

  if (filtersEl) {
    filtersEl.innerHTML = `
      <button type="button" data-rail-filter="all" onclick="setWarRoomRailFilter('all')" class="rail-filter-pill ${warRoomRailFilter === 'all' ? 'is-active' : ''}">All <span id="rail-count-all" class="opacity-75">(${nonArchived.length})</span></button>
      <button type="button" data-rail-filter="live" onclick="setWarRoomRailFilter('live')" class="rail-filter-pill ${warRoomRailFilter === 'live' ? 'is-active' : ''}">Live <span id="rail-count-live" class="opacity-75">(${liveCount})</span></button>
      <button type="button" data-rail-filter="needs_you" onclick="setWarRoomRailFilter('needs_you')" class="rail-filter-pill ${warRoomRailFilter === 'needs_you' ? 'is-active' : ''}"><span class="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"></span>Needs You <span id="rail-count-needs" class="opacity-75">(${needsCount})</span></button>`;
  }

  const matchesFilterAndQuery = (t) => {
    const rid = t.roomId || 'general';
    if (q) {
      const name = roomDisplayName(t).toLowerCase();
      const tags = (getRoomMeta(rid).tags || []).join(' ').toLowerCase();
      if (!name.includes(q) && !rid.toLowerCase().includes(q) && !tags.includes(q)) return false;
    }
    if (warRoomRailFilter === 'live') return isRoomLive(rid);
    if (warRoomRailFilter === 'needs_you') return isRoomNeedsYou(rid);
    return true;
  };

  // Group 1-level children under their valid top-level parents
  const childrenByParent = new Map();
  roomTabs.forEach(t => {
    const rid = t.roomId || 'general';
    const pid = getRoomMeta(rid).parentRoomId;
    if (pid && roomTabById.has(pid) && pid !== rid) {
      if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
      childrenByParent.get(pid).push(t);
    }
  });

  const isAttachedChild = (t) => {
    const rid = t.roomId || 'general';
    const pid = getRoomMeta(rid).parentRoomId;
    return Boolean(pid && roomTabById.has(pid) && pid !== rid);
  };

  const buildBranchChildRowHtml = (childTab) => {
    const rid = childTab.roomId || 'general';
    const meta = getRoomMeta(rid);
    const isCurrent = currentConsoleMode === 'warroom' && (childTab.id === activeConsoleTabId || rid === activeWarRoomId);
    const live = isRoomLive(rid);
    const inqs = roomActivity.inquiries[rid] || 0;
    const tasks = roomActivity.tasks[rid] || 0;
    const isMerged = meta.branchStatus === 'merged';
    const safeTabId = escRoomHtml(childTab.id);
    const displayName = roomDisplayName(childTab);

    let statusBadge = '';
    if (isMerged) {
      statusBadge = `<span class="rail-branch-merged-pill">✓ Merged</span>`;
    } else if (inqs > 0) {
      statusBadge = `<span class="rail-triage-pill rail-triage-inquiry">${inqs} inq</span>`;
    } else if (tasks > 0) {
      statusBadge = `<span class="rail-triage-pill rail-triage-tasks">${tasks}</span>`;
    } else if (live) {
      statusBadge = `<span class="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0"></span>`;
    } else {
      statusBadge = `<span class="w-1.5 h-1.5 rounded-full bg-cyan-400/70 shrink-0"></span>`;
    }

    return `
      <div class="rail-room-row rail-branch-row group ${isCurrent ? 'is-active' : ''} ${isMerged && !isCurrent ? 'opacity-75' : ''}"
           onclick="activateConsoleTab('${safeTabId}'); closeWarRoomMobileDrawer();"
           title="${escRoomHtml(displayName)}${isMerged ? ' (Merged)' : ' (Sub-Room Branch)'}">
        <svg class="w-3 h-3 text-cyan-400/80 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>
        <span class="flex-1 min-w-0 truncate">${escRoomHtml(displayName)}</span>
        ${statusBadge}
      </div>`;
  };

  const buildRoomTreeNodeHtml = (parentTab) => {
    const pid = parentTab.roomId || 'general';
    const rawChildren = sortRoomTabsForRail(childrenByParent.get(pid) || []);
    const visibleChildren = rawChildren.filter(c => {
      if (q || warRoomRailFilter !== 'all') return matchesFilterAndQuery(c);
      return true;
    });
    if (visibleChildren.length === 0) return buildRailRowHtml(parentTab);

    const isExpanded = Boolean(q) || !collapsedBranchParents.has(pid) || visibleChildren.some(c => (c.roomId || '') === activeWarRoomId);
    const parentRow = buildRailRowHtml(parentTab);
    const toggleBtn = `
      <button type="button" onclick="toggleParentBranchesExpanded('${escRoomHtml(pid)}', event)"
              class="px-1 py-0.5 text-[9.5px] font-mono text-slate-500 hover:text-cyan-300 transition cursor-pointer flex items-center gap-0.5"
              title="${isExpanded ? 'Collapse branches' : 'Expand branches'} (${visibleChildren.length})">
        <svg class="w-2.5 h-2.5 transition-transform ${isExpanded ? 'rotate-90' : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
        <span>${visibleChildren.length}</span>
      </button>`;
    const enhancedParent = parentRow.replace('<div class="rail-row-actions', `${toggleBtn}<div class="rail-row-actions`);
    const childrenHtml = isExpanded
      ? `<div class="rail-branch-children">${visibleChildren.map(buildBranchChildRowHtml).join('')}</div>`
      : '';
    return `<div>${enhancedParent}${childrenHtml}</div>`;
  };

  const parentMatchesOrHasMatchingChild = (t) => {
    if (matchesFilterAndQuery(t)) return true;
    const kids = childrenByParent.get(t.roomId || 'general') || [];
    return kids.some(matchesFilterAndQuery);
  };

  const topLevelTabs = roomTabs.filter(t => !isAttachedChild(t)).filter(parentMatchesOrHasMatchingChild);
  const pinnedTabs = sortRoomTabsForRail(topLevelTabs.filter(t => !getRoomMeta(t.roomId || 'general').archived && getRoomMeta(t.roomId || 'general').pinned));
  const activeTabs = sortRoomTabsForRail(topLevelTabs.filter(t => !getRoomMeta(t.roomId || 'general').archived && !getRoomMeta(t.roomId || 'general').pinned));
  const archivedTabs = sortRoomTabsForRail(topLevelTabs.filter(t => getRoomMeta(t.roomId || 'general').archived));

  if (listEl) {
    let html = '';
    if (pinnedTabs.length > 0) {
      html += `
        <div class="space-y-0.5">
          <div class="rail-section-label">Pinned</div>
          ${pinnedTabs.map(buildRoomTreeNodeHtml).join('')}
        </div>`;
    }
    if (activeTabs.length > 0) {
      html += `
        <div class="space-y-0.5">
          <div class="rail-section-label">Active Missions</div>
          ${activeTabs.map(buildRoomTreeNodeHtml).join('')}
        </div>`;
    }
    if (archivedTabs.length > 0) {
      const expanded = warRoomRailArchivedOpen || Boolean(q);
      html += `
        <div class="space-y-0.5 pt-1 border-t border-white/[0.05]">
          <button type="button" onclick="toggleWarRoomRailArchived()" class="w-full flex items-center justify-between rail-section-label hover:text-slate-300 transition cursor-pointer">
            <span>Archived (${archivedTabs.length})</span>
            <svg class="w-3 h-3 transition-transform ${expanded ? 'rotate-90' : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
          </button>
          ${expanded ? `<div class="space-y-0.5 opacity-80">${archivedTabs.map(buildRoomTreeNodeHtml).join('')}</div>` : ''}
        </div>`;
    }
    if (!html) {
      html = `<div class="py-8 px-3 text-center text-[11px] text-slate-500">No rooms match this filter.</div>`;
    }
    listEl.innerHTML = html;
  }

  // Collapsed 56px icon rail list
  if (colList) {
    const orderedNonArchived = [
      ...sortRoomTabsForRail(nonArchived.filter(t => getRoomMeta(t.roomId || 'general').pinned)),
      ...sortRoomTabsForRail(nonArchived.filter(t => !getRoomMeta(t.roomId || 'general').pinned))
    ];
    colList.innerHTML = orderedNonArchived.map(t => {
      const rid = t.roomId || 'general';
      const isCurrent = currentConsoleMode === 'warroom' && (t.id === activeConsoleTabId || rid === activeWarRoomId);
      const live = isRoomLive(rid);
      const inqs = roomActivity.inquiries[rid] || 0;
      const name = roomDisplayName(t);
      const initial = (name.trim()[0] || 'R').toUpperCase();
      const dot = live
        ? '<span class="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-400 border border-[#0d1016] animate-pulse"></span>'
        : (inqs > 0 ? '<span class="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-amber-400 border border-[#0d1016]"></span>' : '');
      return `
        <button type="button" onclick="activateConsoleTab('${escRoomHtml(t.id)}')"
                class="relative w-9 h-9 rounded-lg flex items-center justify-center text-xs font-mono font-bold transition cursor-pointer shrink-0 ${isCurrent ? 'bg-[#1a2232] text-white border border-white/20 shadow-sm' : 'bg-white/[0.03] hover:bg-white/[0.08] text-slate-300 border border-transparent'}"
                title="${escRoomHtml(name)}${live ? ' • Live' : ''}${inqs > 0 ? ` • ${inqs} inquiry` : ''}">
          ${escRoomHtml(initial)}
          ${dot}
        </button>`;
    }).join('');
  }
}

function renderWarRoomHeaderAvatarStack() {
  const stack = document.getElementById('warroom-header-avatar-stack');
  if (!stack) return;
  if (currentConsoleMode !== 'warroom') {
    stack.classList.remove('md:flex');
    stack.classList.add('hidden');
    stack.innerHTML = '';
    return;
  }
  const parts = typeof getEffectiveWarRoomParticipants === 'function' ? getEffectiveWarRoomParticipants() : [];
  if (!parts.length) {
    stack.classList.remove('md:flex');
    stack.classList.add('hidden');
    return;
  }
  // Keep `hidden md:flex` intact so mobile viewports never stack avatars vertically
  stack.classList.add('hidden', 'md:flex');
  const maxShow = 4;
  const shown = parts.slice(0, maxShow);
  const extra = parts.length - shown.length;
  stack.innerHTML = shown.map(p => {
    const color = p.color || '#38bdf8';
    const ch = (p.name || '?')[0].toUpperCase();
    return `<span class="w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold border-2 border-[#090b0f] shrink-0" style="background:${color}26;color:${color}" title="${escRoomHtml(p.name)} (${escRoomHtml(p.engine || 'agent')})">${escRoomHtml(ch)}</span>`;
  }).join('') + (extra > 0 ? `<span class="w-6 h-6 rounded-full flex items-center justify-center text-[9.5px] font-mono font-semibold bg-[#161b24] text-slate-300 border-2 border-[#090b0f] shrink-0">+${extra}</span>` : '');
}

function syncWarRoomBranchBanner() {
  const banner = document.getElementById('warroom-branch-banner');
  const branchBtn = document.getElementById('btn-warroom-create-branch');
  const rid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  const meta = getRoomMeta(rid);
  const isBranch = currentConsoleMode === 'warroom' && Boolean(meta.parentRoomId);

  if (branchBtn) {
    // Enforce max_depth = 1 in UI: only top-level rooms can spawn branches
    branchBtn.classList.toggle('hidden', isBranch);
  }
  if (!banner) return;
  if (!isBranch) {
    banner.classList.add('hidden');
    return;
  }

  banner.classList.remove('hidden');
  const parentTab = consoleTabs.find(t => t.type === 'warroom' && (t.roomId || 'general') === meta.parentRoomId);
  const parentName = parentTab ? roomDisplayName(parentTab) : meta.parentRoomId;
  const parentBtn = document.getElementById('branch-banner-parent-btn');
  if (parentBtn) parentBtn.textContent = parentName;

  const isMerged = meta.branchStatus === 'merged';
  const statusPill = document.getElementById('branch-banner-status-pill');
  const mergeLabel = document.getElementById('btn-branch-merge-label');
  if (statusPill) statusPill.classList.toggle('hidden', !isMerged);
  if (mergeLabel) mergeLabel.textContent = isMerged ? 'Re-Merge → Parent' : 'Merge Summary → Parent';
}

function renderConsoleTabs() {
  renderWarRoomRail();
  renderWarRoomHeaderAvatarStack();
  syncWarRoomBranchBanner();

  const container = document.getElementById('console-room-tabs-bar');
  if (!container) return;
  if (roomPillRenaming) return; // keep inline pill editor alive across WS-triggered re-renders

  const roomTabs = consoleTabs.filter(t => t.type === 'warroom');
  const otherTabs = consoleTabs.filter(t => t.type !== 'warroom');
  const currentRoom = roomTabs.find(t => t.id === activeConsoleTabId)
    || roomTabs.find(t => (t.roomId || 'general') === activeWarRoomId)
    || roomTabs[0];

  if (currentConsoleMode === 'direct') {
    const activeAgent = (typeof selectedAgent !== 'undefined' && selectedAgent) ? selectedAgent : null;
    const activeName = activeAgent ? activeAgent.name : 'Select Agent';
    const activeEng = activeAgent ? String(activeAgent.engine || 'hermes').toUpperCase() : '';
    const extraDirectTabs = otherTabs.filter(t => t.closable);
    const tabsHtml = extraDirectTabs.map(tab => {
      const isActive = tab.id === activeConsoleTabId;
      return `
        <div class="group flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] transition cursor-pointer shrink-0 select-none ${isActive ? 'bg-[#161b24] text-white border-white/15 font-medium' : 'bg-transparent hover:bg-white/[0.04] text-slate-400 hover:text-slate-200 border-transparent'}"
             onclick="activateConsoleTab('${escRoomHtml(tab.id)}')" title="${escRoomHtml(tab.title)}">
          <span class="max-w-[110px] truncate">${escRoomHtml(tab.title.replace(/^1-on-1:\s*/i, ''))}</span>
          <button type="button" onclick="event.stopPropagation(); closeConsoleTab('${escRoomHtml(tab.id)}')" class="text-slate-500 hover:text-rose-400 px-0.5 rounded transition" title="Close Tab">✕</button>
        </div>`;
    }).join('');
    container.innerHTML = `
      <div class="flex items-center gap-1.5 min-w-0">
        <span class="text-xs text-slate-400 shrink-0 hidden sm:inline">1-on-1</span>
        <span class="text-slate-600 text-xs hidden sm:inline">/</span>
        <span class="text-xs sm:text-[13px] text-white font-semibold truncate max-w-[160px] sm:max-w-[240px]">${escRoomHtml(activeName)}</span>
        ${activeEng ? `<span class="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-white/[0.04] text-slate-300 border border-white/[0.08] shrink-0">${escRoomHtml(activeEng)}</span>` : ''}
        ${tabsHtml ? `<div class="hidden xl:flex items-center gap-1 ml-2 pl-2 border-l border-white/[0.06]">${tabsHtml}</div>` : ''}
      </div>`;
  } else if (currentRoom) {
    const rid = currentRoom.roomId || 'general';
    const meta = getRoomMeta(rid);
    const live = isRoomLive(rid);
    const displayName = roomDisplayName(currentRoom);
    const parentTab = meta.parentRoomId
      ? consoleTabs.find(t => t.type === 'warroom' && (t.roomId || 'general') === meta.parentRoomId)
      : null;
    const breadcrumbRootHtml = parentTab
      ? `<button type="button" onclick="activateConsoleTab('${escRoomHtml(parentTab.id)}')" class="text-xs text-slate-400 hover:text-cyan-300 transition cursor-pointer shrink-0 truncate max-w-[140px]" title="Back to Parent War Room">${escRoomHtml(roomDisplayName(parentTab))}</button>`
      : `<button type="button" onclick="openRoomSwitcher()" class="text-xs text-slate-400 hover:text-slate-200 transition cursor-pointer shrink-0 hidden sm:inline" title="Quick Switcher (Ctrl+K / ⌘K)">War Rooms</button>`;

    container.innerHTML = `
      <div class="flex items-center gap-1.5 min-w-0">
        ${breadcrumbRootHtml}
        <span class="text-slate-600 text-xs ${parentTab ? '' : 'hidden sm:inline'}">/</span>
        <div role="button" tabindex="0" id="room-switcher-pill" onclick="toggleRoomSwitcher(event)" ondblclick="startRoomPillRename()"
             class="flex items-center gap-1.5 px-2 py-0.5 rounded-lg hover:bg-white/[0.05] text-xs sm:text-[13px] text-white font-semibold transition cursor-pointer select-none min-w-0"
             title="Switch War Room (Ctrl+K) • double-click to rename">
          <span class="w-1.5 h-1.5 rounded-full ${live ? 'bg-emerald-400 animate-pulse' : (meta.parentRoomId ? 'bg-cyan-400' : 'bg-slate-500')} shrink-0"></span>
          <span id="room-pill-name" class="max-w-[140px] sm:max-w-[240px] md:max-w-[320px] truncate">${escRoomHtml(displayName)}</span>
          <span class="text-[9px] text-slate-400 shrink-0">▾</span>
        </div>
        ${meta.parentRoomId ? '<span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 shrink-0">SUB-ROOM</span>' : ''}
        ${meta.branchStatus === 'merged' ? '<span class="rail-branch-merged-pill">✓ Merged</span>' : ''}
        ${meta.pinned ? '<span class="text-[10px] text-amber-300 shrink-0" title="Pinned Room">📌</span>' : ''}
        ${meta.archived && meta.branchStatus !== 'merged' ? '<span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700 shrink-0">ARCHIVED</span>' : ''}
        ${rid !== 'general' ? `<button type="button" onclick="startRoomPillRename()" class="text-slate-500 hover:text-slate-200 p-1 rounded hover:bg-white/[0.05] transition text-xs cursor-pointer shrink-0" title="Rename War Room"><svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg></button>` : ''}
        <span id="warroom-subnav-room-badge" class="hidden md:inline text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-white/[0.04] text-slate-400 border border-white/[0.07] shrink-0 select-none" title="Active Room ID">${escRoomHtml(rid.toUpperCase())}</span>
      </div>`;
  }

  if (roomSwitcherOpen) renderRoomSwitcherPanel();
}

window.startRoomPillRename = function() {
  const roomTabs = consoleTabs.filter(t => t.type === 'warroom');
  const tab = roomTabs.find(t => t.id === activeConsoleTabId) || roomTabs.find(t => (t.roomId || 'general') === activeWarRoomId);
  if (!tab || (tab.roomId || 'general') === 'general') return;
  closeRoomSwitcher();
  const nameEl = document.getElementById('room-pill-name');
  if (!nameEl) return;
  roomPillRenaming = true;
  const original = roomDisplayName(tab);
  const input = document.createElement('input');
  input.type = 'text';
  input.value = original;
  input.className = 'bg-slate-950 border border-cyan-500 rounded px-1.5 py-0.5 text-xs text-white font-mono focus:outline-none w-[150px] sm:w-[220px] shadow-inner';
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    roomPillRenaming = false;
    if (save) await persistRoomRename(tab, input.value);
    renderConsoleTabs();
  };
  input.onkeydown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  };
  input.onblur = () => finish(true);
  input.onclick = (e) => e.stopPropagation();
  input.ondblclick = (e) => e.stopPropagation();
  nameEl.innerHTML = '';
  nameEl.appendChild(input);
  input.focus();
  input.select();
};

async function persistRoomRename(tab, rawName) {
  const newName = (rawName || '').trim().replace(ROOM_PREFIX_RE, '');
  if (!newName || newName === roomDisplayName(tab)) return;
  tab.title = `War Room: ${newName}`;
  try {
    await fetch(`/api/war-room/rooms/${encodeURIComponent(tab.roomId || 'general')}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newName })
    });
  } catch (e) {
    console.error('Failed to persist war room name:', e);
  }
  const headerTitle = document.getElementById('warroom-header-title');
  if (headerTitle && tab.id === activeConsoleTabId) headerTitle.innerText = tab.title;
}

let roomSwitcherLoading = false;

async function refreshRoomLiveStates() {
  const fetchRoomsPromise = fetch('/api/war-room/rooms')
    .then(r => (r.ok ? r.json() : null))
    .then(d => {
      if (!d || !Array.isArray(d.rooms)) return;
      d.rooms.forEach(syncRoomRecordFromApi);
    })
    .catch(() => {});

  const fetchConcPromise = fetch('/api/war-room/concurrency')
    .then(r => (r.ok ? r.json() : null))
    .then(c => {
      if (!c) return;
      roomActivity.live.clear();
      (c.active_rooms || []).forEach(ar => {
        if (ar.busy) roomActivity.live.add(ar.id);
      });
    })
    .catch(async () => {
      const rooms = consoleTabs.filter(t => t.type === 'warroom').map(t => t.roomId || 'general');
      await Promise.all(rooms.map(async rid => {
        try {
          const r = await fetch(`/api/war-room/state?room_id=${encodeURIComponent(rid)}`);
          if (!r.ok) return;
          const s = await r.json();
          if (s.active) roomActivity.live.add(rid); else roomActivity.live.delete(rid);
        } catch (_) {}
      }));
    });

  await Promise.all([fetchRoomsPromise, fetchConcPromise]);
}

function ensureRoomSwitcherPanel() {
  let backdrop = document.getElementById('room-switcher-backdrop');
  if (!backdrop) {
    backdrop = document.createElement('div');
    backdrop.id = 'room-switcher-backdrop';
    backdrop.className = 'cmdk-backdrop hidden';
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeRoomSwitcher();
    });
    const panel = document.createElement('div');
    panel.id = 'room-switcher-panel';
    panel.className = 'w-full max-w-[520px] max-h-[72vh] bg-[#11151d] border border-white/[0.12] rounded-2xl shadow-2xl font-sans text-xs flex flex-col overflow-hidden';
    backdrop.appendChild(panel);
    document.body.appendChild(backdrop);
  }
  return document.getElementById('room-switcher-panel');
}

function positionRoomSwitcherPanel() {
  // Centered command palette modal; positioning handled by .cmdk-backdrop
  ensureRoomSwitcherPanel();
}

function getSwitcherFilteredRooms() {
  const q = roomSwitcherQuery.trim().toLowerCase();
  const roomTabs = consoleTabs.filter(t => t.type === 'warroom');
  const matching = roomTabs.filter(t => {
    if (!q) return true;
    const rid = (t.roomId || 'general').toLowerCase();
    const tags = (getRoomMeta(rid).tags || []).join(' ').toLowerCase();
    return roomDisplayName(t).toLowerCase().includes(q) || rid.includes(q) || tags.includes(q);
  });
  const pinned = sortRoomTabsForRail(matching.filter(t => !getRoomMeta(t.roomId || 'general').archived && getRoomMeta(t.roomId || 'general').pinned));
  const active = sortRoomTabsForRail(matching.filter(t => !getRoomMeta(t.roomId || 'general').archived && !getRoomMeta(t.roomId || 'general').pinned));
  const archived = sortRoomTabsForRail(matching.filter(t => getRoomMeta(t.roomId || 'general').archived));
  return [...pinned, ...active, ...archived];
}

function renderRoomSwitcherPanel() {
  const panel = ensureRoomSwitcherPanel();
  const rows = getSwitcherFilteredRooms();
  if (roomSwitcherSelectedIdx >= rows.length) roomSwitcherSelectedIdx = Math.max(0, rows.length - 1);
  const hadFocusOnSearch = document.activeElement && document.activeElement.id === 'room-switcher-search';

  const rowsHtml = rows.map((t, idx) => {
    const rid = t.roomId || 'general';
    const meta = getRoomMeta(rid);
    const isCurrent = t.id === activeConsoleTabId;
    const isSelected = idx === roomSwitcherSelectedIdx;
    const live = isRoomLive(rid);
    const tasks = roomActivity.tasks[rid] || 0;
    const inqs = roomActivity.inquiries[rid] || 0;
    const unread = roomActivity.unread[rid] || 0;
    const orch = roomActivity.orch[rid];
    const isGeneral = rid === 'general';
    const safeId = escRoomHtml(t.id);
    const safeRid = escRoomHtml(rid);
    const renaming = roomSwitcherRenamingId === t.id;
    const nameHtml = renaming
      ? `<input id="room-switcher-rename-input" type="text" value="${escRoomHtml(roomDisplayName(t))}" class="flex-1 min-w-0 bg-slate-950 border border-cyan-500 rounded px-1.5 py-0.5 text-xs text-white focus:outline-none" onclick="event.stopPropagation()" />
         <span class="text-[9px] text-slate-500 font-mono shrink-0">↵ save · esc</span>`
      : `<span class="truncate ${isCurrent ? 'text-white font-semibold' : 'text-slate-200'}">${escRoomHtml(roomDisplayName(t))}</span>`;

    const rowBg = isSelected
      ? 'bg-[#1c2331] border-white/15'
      : (isCurrent ? 'bg-[#161b25] border-white/[0.08]' : 'hover:bg-white/[0.04] border-transparent');

    return `
      <div class="group flex items-center gap-2 px-3 py-2 rounded-xl cursor-pointer transition border ${rowBg}"
           onmouseenter="roomSwitcherSelectedIdx=${idx}"
           onclick="selectRoomFromSwitcher('${safeId}')">
        <span class="w-2 h-2 rounded-full shrink-0 ${live ? 'bg-emerald-400 animate-pulse' : (inqs > 0 ? 'bg-amber-400' : (meta.parentRoomId ? 'bg-cyan-400' : 'bg-slate-600'))}" title="${live ? 'Live' : (inqs > 0 ? 'Needs You' : 'Idle')}"></span>
        <div class="flex items-center gap-1.5 min-w-0 flex-1">${nameHtml}${!renaming && meta.parentRoomId ? (() => { const pt = consoleTabs.find(x => x.roomId === meta.parentRoomId); return pt ? `<span class="text-[10px] text-slate-500 truncate">↳ ${escRoomHtml(roomDisplayName(pt))}</span>` : ''; })() : ''}</div>
        ${!renaming && meta.branchStatus === 'merged' ? '<span class="rail-branch-merged-pill">✓ Merged</span>' : ''}
        ${!renaming && meta.pinned ? '<span class="text-[10px] text-amber-300 shrink-0" title="Pinned">📌</span>' : ''}
        ${!renaming && meta.archived ? '<span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-slate-800/90 text-slate-400 border border-slate-700 shrink-0">archived</span>' : ''}
        ${!renaming && inqs > 0 ? `<span class="rail-triage-pill rail-triage-inquiry">${inqs} inq</span>` : ''}
        ${!renaming && tasks > 0 ? `<span class="rail-triage-pill rail-triage-tasks">${tasks} tasks</span>` : ''}
        ${!renaming && orch ? `<span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-amber-950/80 text-amber-300 border border-amber-700/60 shrink-0 truncate max-w-[84px]" title="Room Orchestrator: ${escRoomHtml(orch)}">👑 ${escRoomHtml(orch)}</span>` : ''}
        ${!renaming && unread > 0 ? `<span class="rail-triage-pill rail-triage-unread">${unread} new</span>` : ''}
        ${!renaming ? `
          <div class="flex items-center gap-0.5 shrink-0 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition">
            <button type="button" onclick="toggleWarRoomPin('${safeRid}', event)" class="p-1 rounded hover:bg-white/[0.08] ${meta.pinned ? 'text-amber-300' : 'text-slate-400 hover:text-amber-300'}" title="${meta.pinned ? 'Unpin' : 'Pin'}">📌</button>
            ${!isGeneral ? `<button type="button" onclick="toggleWarRoomArchive('${safeRid}', event)" class="p-1 rounded hover:bg-white/[0.08] text-slate-400 hover:text-slate-200" title="${meta.archived ? 'Restore' : 'Archive'}">🗄</button>` : ''}
            ${!isGeneral ? `<button type="button" onclick="event.stopPropagation(); startRoomRenameInSwitcher('${safeId}')" class="p-1 rounded hover:bg-white/[0.08] text-slate-400 hover:text-cyan-300" title="Rename">✏️</button>` : ''}
            ${!isGeneral ? `<button type="button" onclick="event.stopPropagation(); deleteRoomFromSwitcher('${safeId}')" class="p-1 rounded hover:bg-white/[0.08] text-slate-400 hover:text-rose-400" title="Archive & Delete">🗑</button>` : ''}
          </div>` : ''}
      </div>`;
  }).join('');

  panel.innerHTML = `
    <div class="px-3.5 py-2.5 border-b border-white/[0.07] flex items-center gap-2.5">
      <svg class="w-4 h-4 text-slate-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35"/></svg>
      <input id="room-switcher-search" type="text" value="${escRoomHtml(roomSwitcherQuery)}" placeholder="Jump to War Room (pinned, active, archived)…" autocomplete="off"
             class="flex-1 bg-transparent text-[13px] text-slate-100 placeholder-slate-500 focus:outline-none" />
      <kbd class="px-1.5 py-0.5 rounded bg-white/[0.05] border border-white/[0.08] text-[10px] font-mono text-slate-400">ESC</kbd>
    </div>
    <div class="flex-1 overflow-y-auto custom-scrollbar p-2 space-y-1" style="min-height:80px">
      ${rowsHtml || '<div class="py-8 text-center text-slate-500">No rooms match</div>'}
      ${roomSwitcherLoading && rows.length <= 1 ? '<div class="py-2 text-center text-[10px] text-cyan-400/80 animate-pulse">Loading rooms...</div>' : ''}
    </div>
    <div class="px-3 py-2 border-t border-white/[0.07] bg-[#0c0f16] flex items-center justify-between gap-2">
      <button type="button" onclick="closeRoomSwitcher(); createNewWarRoomTabPrompt()" class="px-2.5 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-200 border border-white/[0.08] font-medium flex items-center gap-1.5 cursor-pointer transition"><span class="text-emerald-400 font-bold">+</span> New War Room</button>
      <span class="text-[10px] font-mono text-slate-500">↑↓ navigate · ↵ open · ⌘K toggle</span>
    </div>`;

  const search = document.getElementById('room-switcher-search');
  if (search) {
    search.oninput = () => {
      roomSwitcherQuery = search.value;
      roomSwitcherSelectedIdx = 0;
      const pos = search.selectionStart;
      renderRoomSwitcherPanel();
      const s2 = document.getElementById('room-switcher-search');
      if (s2) { s2.focus(); try { s2.setSelectionRange(pos, pos); } catch (_) {} }
    };
    search.onkeydown = (e) => {
      const currentRows = getSwitcherFilteredRooms();
      if (e.key === 'Escape') { e.preventDefault(); closeRoomSwitcher(); }
      else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (currentRows.length) {
          roomSwitcherSelectedIdx = (roomSwitcherSelectedIdx + 1) % currentRows.length;
          renderRoomSwitcherPanel();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (currentRows.length) {
          roomSwitcherSelectedIdx = (roomSwitcherSelectedIdx - 1 + currentRows.length) % currentRows.length;
          renderRoomSwitcherPanel();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const picked = currentRows[roomSwitcherSelectedIdx] || currentRows[0];
        if (picked) selectRoomFromSwitcher(picked.id);
      }
    };
    if (hadFocusOnSearch || !roomSwitcherRenamingId) {
      if (!roomSwitcherRenamingId && !panel.dataset.focused) {
        panel.dataset.focused = '1';
        search.focus();
      } else if (hadFocusOnSearch) {
        search.focus();
      }
    }
  }

  const rin = document.getElementById('room-switcher-rename-input');
  if (rin) {
    const tab = consoleTabs.find(t => t.id === roomSwitcherRenamingId);
    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      roomSwitcherRenamingId = null;
      if (save && tab) await persistRoomRename(tab, rin.value);
      renderConsoleTabs();
      if (roomSwitcherOpen) renderRoomSwitcherPanel();
    };
    rin.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    };
    rin.onblur = () => finish(true);
    rin.focus();
    rin.select();
  }
}

window.toggleRoomSwitcher = function(event) {
  if (event) event.stopPropagation();
  if (roomSwitcherOpen) closeRoomSwitcher(); else openRoomSwitcher();
};

async function openRoomSwitcher() {
  roomSwitcherOpen = true;
  roomSwitcherQuery = '';
  roomSwitcherRenamingId = null;
  roomSwitcherSelectedIdx = 0;
  roomSwitcherLoading = true;
  const panel = ensureRoomSwitcherPanel();
  const backdrop = document.getElementById('room-switcher-backdrop');
  delete panel.dataset.focused;
  if (backdrop) backdrop.classList.remove('hidden');
  renderRoomSwitcherPanel();
  try {
    await refreshRoomLiveStates();
  } finally {
    roomSwitcherLoading = false;
  }
  if (roomSwitcherOpen) { renderRoomSwitcherPanel(); renderConsoleTabs(); }
}

window.openRoomSwitcher = openRoomSwitcher;

function closeRoomSwitcher() {
  roomSwitcherOpen = false;
  roomSwitcherRenamingId = null;
  const backdrop = document.getElementById('room-switcher-backdrop');
  const panel = document.getElementById('room-switcher-panel');
  if (backdrop) backdrop.classList.add('hidden');
  if (panel) delete panel.dataset.focused;
}
window.closeRoomSwitcher = closeRoomSwitcher;

window.selectRoomFromSwitcher = function(tabId) {
  if (roomSwitcherRenamingId) return;
  closeRoomSwitcher();
  activateConsoleTab(tabId);
};

window.startRoomRenameInSwitcher = function(tabId) {
  roomSwitcherRenamingId = tabId;
  renderRoomSwitcherPanel();
};

let pendingDeleteTab = null;

window.openDeleteWarRoomModal = async function(tabId) {
  const tab = consoleTabs.find(t => t.id === tabId);
  if (!tab || !tab.closable || (tab.roomId || 'general') === 'general') {
    alert('The default General War Room cannot be deleted.');
    return;
  }
  pendingDeleteTab = tab;
  const modal = document.getElementById('modal-delete-warroom');
  if (!modal) return;
  const rid = tab.roomId || 'general';
  const nameEl = document.getElementById('del-wr-room-name');
  const idEl = document.getElementById('del-wr-room-id');
  const statsEl = document.getElementById('del-wr-stats');
  const statusBox = document.getElementById('del-wr-status-box');
  const confirmBtn = document.getElementById('del-wr-confirm-btn');
  const cancelBtn = document.getElementById('del-wr-cancel-btn');

  if (nameEl) nameEl.innerText = roomDisplayName(tab);
  if (idEl) idEl.innerText = rid;
  if (statsEl) statsEl.innerText = 'Loading preview…';
  if (statusBox) statusBox.classList.add('hidden');
  if (confirmBtn) confirmBtn.disabled = false;
  if (cancelBtn) cancelBtn.disabled = false;

  modal.classList.remove('hidden');
  if (roomSwitcherOpen) closeRoomSwitcher();

  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(rid)}/delete-preview`);
    if (res.ok && statsEl) {
      const p = await res.json();
      const s = p.sandbox_stats || {};
      statsEl.innerText = `${p.message_count || 0} msgs · ${s.total_mb || 0} MB (${s.deliverables_count || 0} deliverables, ${s.scratch_count || 0} scratch)`;
      const archDirEl = document.getElementById('delete-room-archive-dir');
      if (archDirEl && p.archive_dir) {
        archDirEl.innerText = p.archive_dir.endsWith('/') ? p.archive_dir : `${p.archive_dir}/`;
      }
    }
  } catch (_) {
    if (statsEl) statsEl.innerText = 'Preview unavailable';
  }
};

window.closeDeleteWarRoomModal = function() {
  const modal = document.getElementById('modal-delete-warroom');
  if (modal) modal.classList.add('hidden');
  pendingDeleteTab = null;
};

window.confirmArchiveAndDeleteWarRoom = async function() {
  if (!pendingDeleteTab) return;
  const tab = pendingDeleteTab;
  const rid = tab.roomId || 'general';
  const pruneScratch = Boolean(document.getElementById('del-wr-prune-scratch')?.checked);
  const pruneDups = Boolean(document.getElementById('del-wr-prune-dups')?.checked);
  const keepLast3 = Boolean(document.getElementById('del-wr-keep-3')?.checked);
  const statusBox = document.getElementById('del-wr-status-box');
  const statusText = document.getElementById('del-wr-status-text');
  const confirmBtn = document.getElementById('del-wr-confirm-btn');
  const cancelBtn = document.getElementById('del-wr-cancel-btn');

  if (statusBox) statusBox.classList.remove('hidden');
  if (statusText) statusText.innerText = '1. Summarizing → 2. Pruning → 3. Zipping → 4. Deleting…';
  if (confirmBtn) confirmBtn.disabled = true;
  if (cancelBtn) cancelBtn.disabled = true;

  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(rid)}/archive-and-delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prune_scratch: pruneScratch,
        prune_duplicates: pruneDups,
        keep_last_versions: keepLast3 ? 3 : null
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.detail || `HTTP ${res.status}`);
    }
    closeDeleteWarRoomModal();

    // Remove tab locally & switch to General
    const idx = consoleTabs.findIndex(t => t.id === tab.id);
    if (idx !== -1) consoleTabs.splice(idx, 1);
    saveConsoleTabs();
    if (activeConsoleTabId === tab.id) {
      const fallback = consoleTabs[0];
      if (fallback) await switchConsoleTab(fallback.id);
    }
    renderConsoleTabs();

    const fallbackArchiveDir = (typeof window !== 'undefined' && window.nexusArchivesDir) ? window.nexusArchivesDir : 'archives/';
    const msg = `Archived to ${data.archive_path || fallbackArchiveDir} (${data.archive_size_mb || 0} MB, pruned ${data.pruned_files || 0} files) and deleted room "${roomDisplayName(tab)}".`;
    if (typeof showToast === 'function') showToast(msg, 'success');
    else alert(msg);
  } catch (err) {
    if (statusText) statusText.innerText = `Error: ${err.message}`;
    if (confirmBtn) confirmBtn.disabled = false;
    if (cancelBtn) cancelBtn.disabled = false;
  }
};

window.deleteRoomFromSwitcher = function(tabId) {
  openDeleteWarRoomModal(tabId);
};

window.deleteActiveWarRoom = function() {
  const activeTab = consoleTabs.find(t => t.id === activeConsoleTabId);
  if (!activeTab) return;
  openDeleteWarRoomModal(activeTab.id);
};

// Live / unread / orchestrator / triage tracking fed from the WebSocket handler
window.roomSwitcherNote = function(payload) {
  if (!payload || !payload.type) return;
  const rid = (payload.data && payload.data.room_id) || 'general';
  let shouldRerenderRail = false;

  if (payload.type === 'war_room_speaker_start') {
    roomActivity.live.add(rid);
    shouldRerenderRail = true;
  } else if (payload.type === 'war_room_speaker_stop') {
    if ((payload.data && payload.data.agent) === 'all') {
      roomActivity.live.delete(rid);
      shouldRerenderRail = true;
    } else {
      fetch(`/api/war-room/state?room_id=${encodeURIComponent(rid)}`).then(r => r.ok ? r.json() : null).then(s => {
        if (!s) return;
        if (s.active) roomActivity.live.add(rid); else roomActivity.live.delete(rid);
        renderConsoleTabs();
      }).catch(() => {});
    }
  } else if (payload.type === 'war_room_message') {
    const meta = getRoomMeta(rid);
    roomActivity.meta[rid] = { ...meta, lastActivityAt: Date.now() / 1000 };
    const isOpenRoom = (rid === activeWarRoomId) && (typeof currentConsoleMode !== 'undefined' && currentConsoleMode === 'warroom');
    if (!isOpenRoom && payload.data && payload.data.sender_type === 'agent') {
      roomActivity.unread[rid] = (roomActivity.unread[rid] || 0) + 1;
    }
    shouldRerenderRail = true;
  } else if (payload.type === 'war_room_room_orchestrator_updated') {
    roomActivity.orch[rid] = payload.data ? (payload.data.orchestrator || null) : null;
    shouldRerenderRail = true;
  } else if (payload.type === 'war_room_inquiries_updated') {
    const inqs = (payload.data && Array.isArray(payload.data.inquiries)) ? payload.data.inquiries : [];
    roomActivity.inquiries[rid] = inqs.length;
    shouldRerenderRail = true;
  } else if (payload.type === 'war_room_bg_tasks_updated' || payload.type === 'war_room_bg_task_updated') {
    if (payload.data && Array.isArray(payload.data.tasks)) {
      roomActivity.tasks[rid] = payload.data.tasks.filter(t => t && ['running', 'queued', 'in_progress'].includes(String(t.status || '').toLowerCase())).length;
      shouldRerenderRail = true;
    } else {
      refreshRoomLiveStates().then(() => renderConsoleTabs()).catch(() => {});
    }
  } else if (payload.type === 'war_room_room_updated' && payload.data && payload.data.room) {
    syncRoomRecordFromApi(payload.data.room);
    shouldRerenderRail = true;
  } else if (payload.type === 'war_room_room_created' && payload.data && payload.data.id) {
    syncRoomRecordFromApi(payload.data);
    shouldRerenderRail = true;
  } else if (payload.type === 'war_room_room_renamed' && payload.data && payload.data.room_id) {
    const existing = consoleTabs.find(t => t.roomId === payload.data.room_id);
    if (existing && payload.data.name) existing.title = `War Room: ${payload.data.name}`;
    shouldRerenderRail = true;
  } else if (payload.type === 'war_room_room_deleted' && payload.data && payload.data.room_id) {
    const idx = consoleTabs.findIndex(t => t.roomId === payload.data.room_id);
    if (idx !== -1) consoleTabs.splice(idx, 1);
    shouldRerenderRail = true;
  } else if (payload.type === 'war_room_branch_merged') {
    shouldRerenderRail = true;
    syncWarRoomBranchBanner();
  }

  if (shouldRerenderRail) {
    renderWarRoomRail();
    syncWarRoomBranchBanner();
    if (roomSwitcherOpen) renderRoomSwitcherPanel();
  }
};

// Global keyboard shortcuts
document.addEventListener('keydown', (e) => {
  const consoleTab = document.getElementById('tab-console');
  if (!consoleTab || consoleTab.classList.contains('hidden')) return;
  if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
    e.preventDefault();
    if (roomSwitcherOpen) closeRoomSwitcher(); else openRoomSwitcher();
  } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    const rooms = consoleTabs.filter(t => t.type === 'warroom');
    if (rooms.length < 2) return;
    e.preventDefault();
    const idx = rooms.findIndex(t => t.id === activeConsoleTabId);
    const next = rooms[(idx + (e.key === 'ArrowDown' ? 1 : -1) + rooms.length) % rooms.length];
    activateConsoleTab(next.id);
  } else if (e.key === 'Escape' && roomSwitcherOpen && !roomSwitcherRenamingId) {
    closeRoomSwitcher();
  }
});

let lastTabTapId = null;
let lastTabTapTime = 0;

window.handleConsoleTabClick = function(event, tabId) {
  const now = Date.now();
  const tab = consoleTabs.find(t => t.id === tabId);
  if (tab && tab.type === 'warroom') {
    // Check if user tapped the already active tab, or double-tapped within 400ms
    if ((tabId === activeConsoleTabId && (now - lastTabTapTime < 500 || now - lastTabTapTime > 600)) || (lastTabTapId === tabId && (now - lastTabTapTime < 450))) {
      startEditingConsoleTabTitle(tabId);
      lastTabTapTime = 0;
      return;
    }
  }
  lastTabTapId = tabId;
  lastTabTapTime = now;
  activateConsoleTab(tabId);
};

window.startEditingConsoleTabTitle = function(tabId) {
  const tab = consoleTabs.find(t => t.id === tabId);
  if (!tab || tab.type !== 'warroom') return;

  const titleEl = document.getElementById(`tab-title-text-${tabId}`);
  if (!titleEl || titleEl.querySelector('input')) return;

  const currentText = tab.title;
  const input = document.createElement('input');
  input.type = 'text';
  input.value = currentText;
  input.className = 'bg-slate-950 border border-cyan-500 rounded px-1.5 py-0.5 text-xs text-white font-mono focus:outline-none max-w-[120px] sm:max-w-[150px] shadow-inner';

  let isCommitting = false;
  const commitChange = async () => {
    if (isCommitting) return;
    isCommitting = true;
    const newName = input.value.trim() || currentText;
    if (newName !== currentText) {
      tab.title = newName;
      const roomId = tab.roomId || 'general';
      try {
        await fetch(`/api/war-room/rooms/${encodeURIComponent(roomId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: newName })
        });
      } catch (e) {
        console.error('Failed to persist war room name:', e);
      }
    }
    renderConsoleTabs();
    const headerTitle = document.getElementById('warroom-header-title');
    if (headerTitle && tab.id === activeConsoleTabId) {
      headerTitle.innerText = tab.title;
    }
  };

  input.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitChange();
    } else if (e.key === 'Escape') {
      isCommitting = true;
      renderConsoleTabs();
    }
  };

  input.onblur = commitChange;
  input.onclick = (e) => e.stopPropagation();

  titleEl.innerHTML = '';
  titleEl.appendChild(input);
  input.focus();
  input.select();
};

function activateConsoleTab(tabId) {
  const tab = consoleTabs.find(t => t.id === tabId);
  if (!tab) return;
  activeConsoleTabId = tab.id;

  if (tab.type === 'warroom') {
    activeWarRoomId = tab.roomId || 'general';
    if (typeof roomActivity !== 'undefined') roomActivity.unread[activeWarRoomId] = 0;
    switchConsoleMode('warroom', false);
    const headerTitle = document.getElementById('warroom-header-title');
    const headerBadge = document.getElementById('warroom-header-room-badge');
    const subnavBadge = document.getElementById('warroom-subnav-room-badge');
    const rName = (tab.roomId || 'general').toUpperCase();
    if (headerTitle) headerTitle.innerText = tab.title;
    if (headerBadge) headerBadge.innerText = rName;
    if (subnavBadge) subnavBadge.innerText = rName;
    loadWarRoomMessages(activeWarRoomId);
    loadWarRoomSandboxStats(activeWarRoomId);
    if (typeof loadWarRoomMissionState === 'function') loadWarRoomMissionState(activeWarRoomId);
    if (typeof refreshActiveWarRoomInspectorTab === 'function') refreshActiveWarRoomInspectorTab(activeWarRoomId);
    // BL-WAR-32: Synchronize reasoning status banner for the newly activated war room
    syncSpeakerBannerVisibility();
  } else {
    // Direct chat tab
    switchConsoleMode('direct', false);
    if (tab.agent && typeof agents !== 'undefined' && Array.isArray(agents)) {
      const target = agents.find(a => a.name.toLowerCase() === tab.agent.toLowerCase());
      if (target && typeof selectAgent === 'function') {
        selectAgent(target);
      }
    }
  }
  renderConsoleTabs();
  // Ensure the activated tab is scrolled into view smoothly
  setTimeout(() => {
    const activeTabEl = document.querySelector(`[onclick*="activateConsoleTab('${tab.id}')"]`);
    if (activeTabEl && typeof activeTabEl.scrollIntoView === 'function') {
      activeTabEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    }
  }, 50);
}

function switchConsoleMode(mode, syncTab = true) {
  currentConsoleMode = mode;
  const viewDirect = document.getElementById('console-direct-view');
  const viewWarroom = document.getElementById('console-warroom-view');
  const metaText = document.getElementById('console-subnav-meta-text');

  if (mode === 'warroom') {
    if (viewDirect) {
      viewDirect.classList.add('hidden');
      viewDirect.style.display = 'none';
    }
    if (viewWarroom) {
      viewWarroom.classList.remove('hidden');
      viewWarroom.style.display = 'flex';
    }
    if (metaText) metaText.innerText = 'Boardroom Bus • Multi-Agent Discussion';

    // Clear any orphan direct-chat timer when navigating away to war room
    if (activeDirectChatTimerInterval) {
      clearInterval(activeDirectChatTimerInterval);
      activeDirectChatTimerInterval = null;
    }
    const chatBanner = document.getElementById('chat-status-banner');
    if (chatBanner) chatBanner.classList.add('hidden');

    loadWarRoomParticipants();

    if (syncTab) {
      const activeTab = consoleTabs.find(t => t.id === activeConsoleTabId);
      if (!activeTab || activeTab.type !== 'warroom') {
        const warTab = consoleTabs.find(t => t.type === 'warroom') || consoleTabs[1];
        if (warTab) {
          activeConsoleTabId = warTab.id;
          activeWarRoomId = warTab.roomId || 'general';
        }
      }
      const headerTitle = document.getElementById('warroom-header-title');
      const headerBadge = document.getElementById('warroom-header-room-badge');
      const subnavBadge = document.getElementById('warroom-subnav-room-badge');
      const currentTab = consoleTabs.find(t => t.id === activeConsoleTabId);
      const rName = (activeWarRoomId || 'general').toUpperCase();
      if (headerTitle && currentTab) headerTitle.innerText = currentTab.title;
      if (headerBadge) headerBadge.innerText = rName;
      if (subnavBadge) subnavBadge.innerText = rName;
      loadWarRoomMessages(activeWarRoomId);
      loadWarRoomSandboxStats(activeWarRoomId);
      if (typeof loadWarRoomMissionState === 'function') loadWarRoomMissionState(activeWarRoomId);
    }

    // Animate canvas agents walking into Room 2
    if (typeof gatherAgentsToConferenceTable === 'function') {
      gatherAgentsToConferenceTable();
    }
  } else {
    // Direct 1-on-1 Chat Mode
    if (viewWarroom) {
      viewWarroom.classList.add('hidden');
      viewWarroom.style.display = 'none';
    }
    if (viewDirect) {
      viewDirect.classList.remove('hidden');
      viewDirect.style.display = '';
    }
    if (metaText) metaText.innerText = 'Single Agent Direct Memory Session';

    if (syncTab) {
      const activeTab = consoleTabs.find(t => t.id === activeConsoleTabId);
      if (!activeTab || activeTab.type !== 'direct') {
        const dirTab = consoleTabs.find(t => t.type === 'direct') || consoleTabs[0];
        if (dirTab) {
          activeConsoleTabId = dirTab.id;
          if (dirTab.agent && typeof agents !== 'undefined' && Array.isArray(agents)) {
            const target = agents.find(a => a.name.toLowerCase() === dirTab.agent.toLowerCase());
            if (target && typeof selectAgent === 'function') selectAgent(target);
          }
        }
      }
    }

    // Animate canvas agents returning to bullpen desks
    if (typeof dismissAgentsFromConferenceTable === 'function') {
      dismissAgentsFromConferenceTable();
    }
  }
  renderConsoleTabs();
}
