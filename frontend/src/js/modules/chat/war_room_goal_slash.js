/**
 * @module chat/war_room_goal_slash.js
 * @description BL-WAR-62 Phase 3 — Slash Command Palette (/goal, /plan, /compact, /branch,
 * /grill, /review, /schedule, /pause), Autonomous Goal Loop Strip, Plan Approval Gate,
 * and Collapsible Live Mission Checklist Drawer.
 */

const WAR_ROOM_SLASH_COMMANDS = [
  { cmd: '/goal', usage: '/goal <objective>', desc: 'Start bounded autonomous mission loop (10-turn cap, 2-strike guard)', badge: 'AUTONOMOUS', color: '#34d399', needsArg: true },
  { cmd: '/plan', usage: '/plan <objective>', desc: 'Draft reviewable step-by-step milestone plan before executing tools', badge: 'REVIEW GATE', color: '#38bdf8', needsArg: true },
  { cmd: '/compact', usage: '/compact [focus]', desc: 'Compact older turns into pinned memory to free context window', badge: 'CONTEXT', color: '#a78bfa', needsArg: false },
  { cmd: '/branch', usage: '/branch [name]', desc: 'Fork a 1-level isolated sub-room from this War Room', badge: 'BRANCH', color: '#22d3ee', needsArg: false },
  { cmd: '/grill', usage: '/grill <topic>', desc: 'Ask Solaris for 3–4 crisp clarifying questions before starting work', badge: 'CLARIFY', color: '#fbbf24', needsArg: true },
  { cmd: '/review', usage: '/review [focus]', desc: 'Audit recent deliverables & changes for bugs, gaps, or risks', badge: 'QA REVIEW', color: '#f472b6', needsArg: false },
  { cmd: '/schedule', usage: '/schedule', desc: 'Open War Room scheduler for recurring missions & reminders', badge: 'AUTOMATION', color: '#94a3b8', needsArg: false },
  { cmd: '/pause', usage: '/pause', desc: 'Pause the active autonomous /goal loop immediately', badge: 'CONTROL', color: '#fb7185', needsArg: false },
];

let warRoomSlashCandidates = [];
let warRoomSlashIndex = 0;
let activeMissionState = { room_id: 'general', goal: null, plan: null, context_pct: 0, compaction_mode: 'none' };
let warRoomMissionDrawerOpen = false;

function _escMission(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// =========================================================================
// 1. Slash Command Palette Autocomplete & Keyboard Navigation
// =========================================================================
function hideWarRoomSlashPopover() {
  const pop = document.getElementById('warroom-slash-popover');
  if (pop) pop.classList.add('hidden');
  warRoomSlashCandidates = [];
}

function renderWarRoomSlashPopover() {
  const pop = document.getElementById('warroom-slash-popover');
  if (!pop) return;
  if (!warRoomSlashCandidates.length) {
    pop.classList.add('hidden');
    return;
  }
  const rowsHtml = warRoomSlashCandidates.map((item, idx) => {
    const activeCls = idx === warRoomSlashIndex ? 'is-active' : '';
    return `
      <button type="button" class="slash-cmd-row ${activeCls}"
              onmousedown="event.preventDefault(); applyWarRoomSlashSelection(${idx});"
              onmouseenter="warRoomSlashIndex=${idx}">
        <div class="flex items-center gap-2.5 min-w-0 flex-1">
          <span class="font-mono text-xs font-semibold shrink-0 w-[86px]" style="color:${item.color}">${_escMission(item.cmd)}</span>
          <span class="text-[11.5px] text-slate-300 truncate">${_escMission(item.desc)}</span>
        </div>
        <span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-white/[0.04] border border-white/[0.08] text-slate-400 shrink-0">${_escMission(item.badge)}</span>
      </button>`;
  }).join('');

  pop.innerHTML = `
    <div class="px-2.5 py-1.5 mb-1 border-b border-white/[0.06] flex items-center justify-between text-[9.5px] font-mono text-slate-500">
      <span class="uppercase tracking-wider font-semibold text-slate-400">War Room Slash Commands</span>
      <span>↑↓ navigate · ↵ select · esc</span>
    </div>
    <div class="space-y-0.5">${rowsHtml}</div>`;
  pop.classList.remove('hidden');
}

function syncWarRoomSlashAutocomplete(input) {
  if (!input) return false;
  const val = input.value || '';
  const cursorPos = input.selectionStart || val.length;
  const before = val.slice(0, cursorPos);
  // Only trigger at the very start of the prompt when typing `/command` without spaces yet
  const m = before.match(/^\/([a-zA-Z]*)$/);
  if (!m) {
    hideWarRoomSlashPopover();
    return false;
  }
  // Ensure @mention popover stays closed
  const mentionPop = document.getElementById('warroom-mention-popover');
  if (mentionPop) mentionPop.classList.add('hidden');

  const q = (m[1] || '').toLowerCase();
  warRoomSlashCandidates = WAR_ROOM_SLASH_COMMANDS.filter(item => {
    // Hide /branch inside a child sub-room (max_depth = 1)
    if (item.cmd === '/branch' && typeof window.isActiveWarRoomBranch === 'function' && window.isActiveWarRoomBranch()) {
      return false;
    }
    return item.cmd.slice(1).startsWith(q) || item.desc.toLowerCase().includes(q);
  });
  warRoomSlashIndex = 0;
  renderWarRoomSlashPopover();
  return warRoomSlashCandidates.length > 0;
}

window.toggleWarRoomSlashPalette = function() {
  const input = document.getElementById('warroom-text-input');
  const pop = document.getElementById('warroom-slash-popover');
  if (!input || !pop) return;
  if (!pop.classList.contains('hidden')) {
    hideWarRoomSlashPopover();
    return;
  }
  if (!input.value.trim().startsWith('/')) {
    input.value = '/';
  }
  input.focus();
  try { input.setSelectionRange(input.value.length, input.value.length); } catch (_) {}
  syncWarRoomSlashAutocomplete(input);
};

window.applyWarRoomSlashSelection = function(idx) {
  const chosen = warRoomSlashCandidates[idx];
  const input = document.getElementById('warroom-text-input');
  hideWarRoomSlashPopover();
  if (!chosen || !input) return;

  if (!chosen.needsArg && (chosen.cmd === '/schedule' || chosen.cmd === '/pause')) {
    input.value = '';
    handleWarRoomSlashCommand(chosen.cmd);
    return;
  }
  input.value = `${chosen.cmd} `;
  input.focus();
  if (typeof autoResizeTextarea === 'function') autoResizeTextarea(input);
};

function handleWarRoomSlashKeydown(e) {
  const pop = document.getElementById('warroom-slash-popover');
  const open = pop && !pop.classList.contains('hidden') && warRoomSlashCandidates.length > 0;
  if (!open) return false;

  if (e.key === 'ArrowDown') {
    e.preventDefault();
    warRoomSlashIndex = (warRoomSlashIndex + 1) % warRoomSlashCandidates.length;
    renderWarRoomSlashPopover();
    return true;
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    warRoomSlashIndex = (warRoomSlashIndex - 1 + warRoomSlashCandidates.length) % warRoomSlashCandidates.length;
    renderWarRoomSlashPopover();
    return true;
  }
  if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey)) {
    e.preventDefault();
    applyWarRoomSlashSelection(warRoomSlashIndex);
    return true;
  }
  if (e.key === 'Escape') {
    e.preventDefault();
    hideWarRoomSlashPopover();
    return true;
  }
  return false;
}

// =========================================================================
// 2. Slash Command Execution Engine
// =========================================================================
window.runWarRoomCompactSlash = async function(focusText = '') {
  const rid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  if (typeof showToast === 'function') {
    showToast(focusText ? `Compacting context (focus: ${focusText})…` : 'Compacting War Room context…', 'info');
  }
  try {
    const res = await fetch('/api/war-room/context/compact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room_id: rid, focus: focusText || '' })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    activeMissionState.context_pct = Number(data.context_pct || 0);
    activeMissionState.compaction_mode = data.compaction_mode || 'deterministic';
    renderWarRoomMissionUI();
    if (typeof showToast === 'function') {
      showToast(`Context compacted (${data.compaction_mode || 'done'} · ${data.context_pct || 0}% utilization).`, 'success');
    }
  } catch (e) {
    if (typeof showToast === 'function') showToast(`Compact failed: ${e.message}`, 'error');
  }
};

async function handleWarRoomSlashCommand(rawText) {
  const text = (rawText || '').trim();
  if (!text.startsWith('/')) return false;
  hideWarRoomSlashPopover();

  const spaceIdx = text.indexOf(' ');
  const cmd = (spaceIdx === -1 ? text : text.slice(0, spaceIdx)).toLowerCase();
  const arg = (spaceIdx === -1 ? '' : text.slice(spaceIdx + 1)).trim();
  const rid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';

  if (cmd === '/compact') {
    await runWarRoomCompactSlash(arg);
    return true;
  }

  if (cmd === '/branch') {
    if (typeof openCreateBranchModal === 'function') {
      await openCreateBranchModal(null, '');
      const nameInput = document.getElementById('branch-create-name-input');
      if (nameInput && arg) nameInput.value = arg;
    }
    return true;
  }

  if (cmd === '/schedule') {
    if (typeof openWarRoomRemindersModal === 'function') openWarRoomRemindersModal();
    return true;
  }

  if (cmd === '/pause') {
    if (activeMissionState.goal && activeMissionState.goal.status === 'running') {
      await controlWarRoomGoal('pause');
      if (typeof showToast === 'function') showToast('Autonomous /goal loop paused.', 'info');
    } else if (typeof handleWarRoomInterruptClick === 'function') {
      handleWarRoomInterruptClick();
    }
    return true;
  }

  if (cmd === '/plan') {
    if (!arg) {
      toggleWarRoomMissionDrawer(true);
      setTimeout(() => document.getElementById('mission-quick-objective')?.focus(), 50);
      return true;
    }
    await draftWarRoomPlanFromUI(arg, '', 10);
    return true;
  }

  if (cmd === '/goal') {
    if (!arg) {
      toggleWarRoomMissionDrawer(true);
      setTimeout(() => document.getElementById('mission-quick-objective')?.focus(), 50);
      return true;
    }
    await startWarRoomGoalFromUI(arg, '', 10);
    return true;
  }

  if (cmd === '/grill') {
    const topic = arg || 'the current mission in this War Room';
    return `@Solaris Before executing any tools or edits on "${topic}", ask me 3–4 crisp multiple-choice clarifying questions to lock down scope, constraints, and acceptance criteria. Yield to @user once asked.`;
  }

  if (cmd === '/review') {
    const focus = arg ? ` Focus specifically on: ${arg}.` : '';
    return `@everyone Perform a concise code & deliverable review of the latest outputs in deliverables/ and recent changes.${focus} Report only concrete bugs, regressions, or missing verifications with exact file paths.`;
  }

  return false;
}

// =========================================================================
// 3. Mission State, Plan Gate & Autonomous Goal API Controllers
// =========================================================================
window.loadWarRoomMissionState = async function(roomId = null) {
  const rid = roomId || (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) || 'general';
  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(rid)}/mission`);
    if (!res.ok) return;
    const data = await res.json();
    if (rid === ((typeof activeWarRoomId !== 'undefined' && activeWarRoomId) || 'general')) {
      activeMissionState = data;
      renderWarRoomMissionUI();
    }
  } catch (e) {
    console.warn('Failed to load mission state:', e);
  }
};

window.handleWarRoomMissionWsEvent = function(payload) {
  if (!payload || !payload.type) return;
  const rid = (payload.data && payload.data.room_id) || 'general';
  const curRid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) || 'general';
  if (rid !== curRid) return;

  if (payload.type === 'war_room_goal_updated' && payload.data) {
    activeMissionState.goal = payload.data.goal || activeMissionState.goal;
    activeMissionState.plan = payload.data.plan || activeMissionState.plan;
    renderWarRoomMissionUI();
  } else if (payload.type === 'war_room_context_updated') {
    loadWarRoomMissionState(curRid);
  }
};

window.toggleWarRoomMissionDrawer = function(forceState = null) {
  const drawer = document.getElementById('warroom-mission-drawer');
  if (!drawer) return;
  const nextOpen = forceState === null ? drawer.classList.contains('hidden') : Boolean(forceState);
  warRoomMissionDrawerOpen = nextOpen;
  drawer.classList.toggle('hidden', !nextOpen);

  // Keep layout uncluttered: close Files sidecar when Mission drawer opens
  if (nextOpen) {
    const filesSidecar = document.getElementById('warroom-files-sidecar');
    if (filesSidecar && !filesSidecar.classList.contains('hidden')) {
      filesSidecar.classList.add('hidden');
    }
    loadWarRoomMissionState();
    if (typeof refreshActiveWarRoomInspectorTab === 'function') {
      refreshActiveWarRoomInspectorTab();
    }
  }
  renderWarRoomMissionUI();
};

window.draftWarRoomPlanFromUI = async function(objective, verifyCmd = '', maxTurns = 10) {
  const rid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  if (typeof showToast === 'function') showToast('Drafting milestone plan (no tools executed)…', 'info');
  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(rid)}/plan/draft`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ objective, verify_cmd: verifyCmd, max_turns: Number(maxTurns) || 10 })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    activeMissionState.goal = data.goal;
    activeMissionState.plan = data.plan;
    toggleWarRoomMissionDrawer(true);
    if (typeof showToast === 'function') showToast('Plan drafted — review and approve in Mission panel.', 'success');
  } catch (e) {
    if (typeof showToast === 'function') showToast(`Plan draft failed: ${e.message}`, 'error');
  }
};

window.startWarRoomGoalFromUI = async function(objective, verifyCmd = '', maxTurns = 10) {
  const rid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(rid)}/goal/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ objective, verify_cmd: verifyCmd, max_turns: Number(maxTurns) || 10 })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    activeMissionState.goal = data.goal;
    activeMissionState.plan = data.plan;
    renderWarRoomMissionUI();
    if (typeof showToast === 'function') showToast('Autonomous /goal loop started.', 'success');
  } catch (e) {
    if (typeof showToast === 'function') showToast(`Goal start failed: ${e.message}`, 'error');
  }
};

window.controlWarRoomGoal = async function(action, milestoneId = null) {
  const rid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(rid)}/goal/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, milestone_id: milestoneId })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    activeMissionState.goal = data.goal;
    activeMissionState.plan = data.plan;
    renderWarRoomMissionUI();
  } catch (e) {
    if (typeof showToast === 'function') showToast(`Goal control error: ${e.message}`, 'error');
  }
};

function _collectEditedPlanSteps() {
  const rows = Array.from(document.querySelectorAll('.mission-plan-step-row'));
  return rows.map((row, idx) => {
    const titleEl = row.querySelector('.plan-step-title');
    const ownerEl = row.querySelector('.plan-step-owner');
    return {
      id: row.dataset.stepId || `m${idx + 1}`,
      title: titleEl ? titleEl.value.trim() : '',
      owner: ownerEl ? ownerEl.value.trim() : 'Solaris',
      status: 'pending'
    };
  }).filter(s => s.title);
}

window.addMissionPlanStepRow = function() {
  const plan = activeMissionState.plan;
  if (!plan) return;
  const currentSteps = _collectEditedPlanSteps();
  const nextIdx = currentSteps.length + 1;
  currentSteps.push({ id: `m${nextIdx}`, title: '', owner: 'Solaris', status: 'pending' });
  plan.steps = currentSteps;
  renderWarRoomMissionUI();
  const inputs = document.querySelectorAll('.plan-step-title');
  if (inputs.length) inputs[inputs.length - 1].focus();
};

window.removeMissionPlanStepRow = function(idx) {
  const plan = activeMissionState.plan;
  if (!plan) return;
  const currentSteps = _collectEditedPlanSteps();
  currentSteps.splice(idx, 1);
  plan.steps = currentSteps;
  renderWarRoomMissionUI();
};

window.approveMissionPlan = async function(mode = 'goal') {
  const rid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  const steps = _collectEditedPlanSteps();
  const verifyEl = document.getElementById('mission-plan-verify-input');
  const turnsEl = document.getElementById('mission-plan-turns-input');
  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(rid)}/plan/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'approve',
        mode,
        steps: steps.length ? steps : null,
        verify_cmd: verifyEl ? verifyEl.value.trim() : '',
        max_turns: turnsEl ? parseInt(turnsEl.value, 10) || 10 : 10
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    activeMissionState.goal = data.goal;
    activeMissionState.plan = data.plan;
    renderWarRoomMissionUI();
    if (typeof showToast === 'function') {
      showToast(mode === 'goal' ? 'Plan approved — autonomous /goal loop started!' : 'Plan approved.', 'success');
    }
  } catch (e) {
    if (typeof showToast === 'function') showToast(`Approve failed: ${e.message}`, 'error');
  }
};

window.rejectMissionPlan = async function() {
  const rid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(rid)}/plan/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'reject' })
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      activeMissionState.goal = data.goal;
      activeMissionState.plan = data.plan;
      renderWarRoomMissionUI();
    }
  } catch (_) {}
};

window.submitQuickMissionForm = function(mode) {
  const objEl = document.getElementById('mission-quick-objective');
  const verEl = document.getElementById('mission-quick-verify');
  const turnEl = document.getElementById('mission-quick-turns');
  const obj = objEl ? objEl.value.trim() : '';
  if (!obj) {
    if (typeof showToast === 'function') showToast('Enter an objective first.', 'warning');
    return;
  }
  const verify = verEl ? verEl.value.trim() : '';
  const turns = turnEl ? parseInt(turnEl.value, 10) || 10 : 10;
  if (mode === 'plan') draftWarRoomPlanFromUI(obj, verify, turns);
  else startWarRoomGoalFromUI(obj, verify, turns);
};

// =========================================================================
// 4. Non-Cluttered UI Rendering (Slim Goal Strip + Collapsible Mission Drawer)
// =========================================================================
function renderWarRoomMissionUI() {
  const goal = activeMissionState.goal || { status: 'idle', milestones: [] };
  const plan = activeMissionState.plan || { status: 'none', steps: [] };
  const ctxPct = Number(activeMissionState.context_pct || 0);

  const goalStatus = String(goal.status || 'idle').toLowerCase();
  const planPending = plan.status === 'awaiting_approval';
  const goalVisible = goalStatus === 'running' || goalStatus === 'paused' || goalStatus === 'completed';

  // Header indicator dot (shown ONLY when Goal active/paused or Plan awaiting approval)
  const dot = document.getElementById('warroom-mission-dot');
  if (dot) {
    if (goalStatus === 'running') {
      dot.className = 'absolute -top-1 -right-1 w-2 h-2 rounded-full bg-emerald-400 border border-[#090b0f] animate-pulse';
    } else if (planPending || goalStatus === 'paused') {
      dot.className = 'absolute -top-1 -right-1 w-2 h-2 rounded-full bg-amber-400 border border-[#090b0f] animate-pulse';
    } else {
      dot.className = 'hidden';
    }
  }

  // Context pill inside Inspector Context tab
  const ctxPill = document.getElementById('mission-drawer-ctx-pill');
  if (ctxPill) {
    ctxPill.textContent = `${ctxPct}%`;
    ctxPill.className = `font-mono ${ctxPct >= 75 ? 'text-amber-300' : 'opacity-75'}`;
  }

  // Slim 1-line Strip (hidden when idle so chat stays 100% uncluttered!)
  const strip = document.getElementById('warroom-goal-strip');
  if (strip) {
    if (!goalVisible && !planPending) {
      strip.classList.add('hidden');
    } else {
      strip.classList.remove('hidden');
      const badgeEl = document.getElementById('goal-strip-badge');
      const objEl = document.getElementById('goal-strip-objective');
      const progEl = document.getElementById('goal-strip-progress');
      const actEl = document.getElementById('goal-strip-actions');

      if (planPending && goalStatus !== 'running') {
        strip.className = 'mt-1.5 px-3 py-1.5 rounded-xl bg-[#111520] border border-cyan-500/30 flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs';
        if (badgeEl) badgeEl.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse"></span><span>PLAN READY</span>';
        if (badgeEl) badgeEl.className = 'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 font-mono text-[10px] font-semibold shrink-0';
        if (objEl) objEl.textContent = plan.objective || 'Review drafted plan';
        if (progEl) progEl.textContent = `${(plan.steps || []).length} steps · awaiting approval`;
        if (actEl) {
          actEl.innerHTML = `
            <button type="button" onclick="toggleWarRoomMissionDrawer(true)" class="px-2.5 py-1 rounded-lg bg-cyan-600/90 hover:bg-cyan-500 text-white text-[11px] font-semibold cursor-pointer transition">Review &amp; Approve</button>
            <button type="button" onclick="rejectMissionPlan()" class="px-2 py-1 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] text-slate-400 hover:text-white text-[11px] cursor-pointer transition">✕</button>`;
        }
      } else {
        const ms = goal.milestones || [];
        const doneCount = ms.filter(m => m.status === 'done').length;
        const isRunning = goalStatus === 'running';
        const isPaused = goalStatus === 'paused';
        const isCompleted = goalStatus === 'completed';

        strip.className = `mt-1.5 px-3 py-1.5 rounded-xl bg-[#10151e] border ${isRunning ? 'border-emerald-500/30' : (isPaused ? 'border-amber-500/35' : 'border-white/[0.1]')} flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs`;
        if (badgeEl) {
          badgeEl.className = `inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full font-mono text-[10px] font-semibold shrink-0 border ${
            isRunning ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
            : (isPaused ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
            : 'bg-white/[0.06] border-white/[0.12] text-emerald-300')
          }`;
          badgeEl.innerHTML = isRunning
            ? '<span class="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span><span>GOAL LIVE</span>'
            : (isPaused ? '<span class="w-1.5 h-1.5 rounded-full bg-amber-400"></span><span>PAUSED</span>' : '<span>✓ GOAL DONE</span>');
        }
        if (objEl) objEl.textContent = goal.objective || '';
        if (progEl) progEl.textContent = `${doneCount}/${ms.length} steps · Turn ${goal.turns_used || 0}/${goal.max_turns || 10}`;
        if (actEl) {
          actEl.innerHTML = `
            ${isRunning ? `<button type="button" onclick="controlWarRoomGoal('pause')" class="px-2.5 py-0.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 border border-white/[0.1] text-[11px] font-medium cursor-pointer transition">Pause</button>` : ''}
            ${isPaused ? `<button type="button" onclick="controlWarRoomGoal('resume')" class="px-2.5 py-0.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold cursor-pointer transition">Resume</button>` : ''}
            ${(isRunning || isPaused) ? `<button type="button" onclick="controlWarRoomGoal('stop')" class="px-2.5 py-0.5 rounded-lg bg-rose-950/70 hover:bg-rose-900 text-rose-200 border border-rose-500/40 text-[11px] font-medium cursor-pointer transition">Stop</button>` : ''}
            ${isCompleted ? `<button type="button" onclick="controlWarRoomGoal('reset')" class="px-2 py-0.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-400 hover:text-white text-[11px] cursor-pointer transition">Clear</button>` : ''}
            <button type="button" onclick="toggleWarRoomMissionDrawer()" class="px-2 py-0.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.09] text-slate-300 border border-white/[0.08] text-[11px] cursor-pointer transition">Checklist</button>`;
        }
      }
    }
  }

  // Collapsible Mission Drawer Body
  const body = document.getElementById('warroom-mission-drawer-body');
  if (!body) return;
  let html = '';

  // Section A: Drafted Plan Approval Gate
  if (planPending) {
    const stepsHtml = (plan.steps || []).map((st, idx) => `
      <div class="mission-plan-step-row flex items-center gap-1.5" data-step-id="${_escMission(st.id || `m${idx+1}`)}">
        <span class="text-[10px] font-mono text-slate-500 w-4 shrink-0">${idx + 1}.</span>
        <input type="text" class="plan-step-title flex-1 min-w-0 bg-[#090b0f] border border-white/[0.09] focus:border-cyan-500/60 rounded-lg px-2 py-1 text-[11.5px] text-slate-100 outline-none" value="${_escMission(st.title)}" placeholder="Milestone step..." />
        <input type="text" class="plan-step-owner w-16 bg-[#090b0f] border border-white/[0.08] rounded-lg px-1.5 py-1 text-[10px] font-mono text-cyan-300 outline-none text-center" value="${_escMission(st.owner || 'Solaris')}" title="Assigned agent" />
        <button type="button" onclick="removeMissionPlanStepRow(${idx})" class="text-slate-500 hover:text-rose-400 px-1 cursor-pointer" title="Remove step">✕</button>
      </div>`).join('');

    html += `
      <div class="rounded-xl bg-[#11151f] border border-cyan-500/30 p-3 space-y-2.5">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[10px] font-mono uppercase tracking-wider font-semibold text-cyan-300">Plan Approval Gate</span>
          <span class="text-[9.5px] font-mono text-slate-500">${_escMission(plan.draft_mode || 'draft')}</span>
        </div>
        <p class="text-xs text-white font-medium leading-snug">${_escMission(plan.objective)}</p>
        <div class="space-y-1.5">${stepsHtml}</div>
        <button type="button" onclick="addMissionPlanStepRow()" class="text-[11px] font-mono text-cyan-300 hover:text-cyan-200 cursor-pointer">+ Add step</button>
        <div class="grid grid-cols-3 gap-1.5 pt-1 border-t border-white/[0.06]">
          <input id="mission-plan-verify-input" type="text" value="${_escMission(plan.verify_cmd || '')}" placeholder="Verify cmd (optional)" class="col-span-2 bg-[#090b0f] border border-white/[0.08] rounded-lg px-2 py-1 text-[10.5px] font-mono text-slate-200 placeholder-slate-500 outline-none" />
          <input id="mission-plan-turns-input" type="number" min="1" max="25" value="${Number(plan.max_turns || 10)}" title="Max turns budget" class="bg-[#090b0f] border border-white/[0.08] rounded-lg px-2 py-1 text-[10.5px] font-mono text-slate-200 outline-none text-center" />
        </div>
        <div class="flex items-center gap-1.5 pt-1">
          <button type="button" onclick="approveMissionPlan('goal')" class="flex-1 py-1.5 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11.5px] font-semibold cursor-pointer transition">Approve &amp; Run Goal</button>
          <button type="button" onclick="rejectMissionPlan()" class="py-1.5 px-2.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] text-slate-300 border border-white/[0.08] text-[11px] cursor-pointer transition">Dismiss</button>
        </div>
      </div>`;
  }

  // Section B: Active / Paused / Completed Goal Checklist
  if (goal.objective && goalStatus !== 'idle') {
    const ms = goal.milestones || [];
    const doneCount = ms.filter(m => m.status === 'done').length;
    const pct = ms.length ? Math.round((doneCount / ms.length) * 100) : (goalStatus === 'completed' ? 100 : 0);
    const msHtml = ms.map(m => {
      const done = m.status === 'done';
      const active = m.status === 'in_progress';
      const failed = m.status === 'failed';
      return `
        <button type="button" onclick="controlWarRoomGoal('toggle_milestone', '${_escMission(m.id)}')"
                class="w-full text-left px-2.5 py-2 rounded-xl border transition cursor-pointer flex items-start gap-2 ${
                  active ? 'bg-cyan-950/25 border-cyan-500/35' : 'bg-[#090b0f] border-white/[0.06] hover:border-white/[0.14]'
                }">
          <span class="mt-0.5 w-4 h-4 rounded-full flex items-center justify-center text-[10px] shrink-0 ${
            done ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/50'
            : (active ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-400 animate-pulse'
            : (failed ? 'bg-rose-500/20 text-rose-300 border border-rose-500/50'
            : 'border border-slate-600 text-transparent'))
          }">${done ? '✓' : (active ? '●' : (failed ? '!' : '·'))}</span>
          <div class="flex-1 min-w-0">
            <div class="text-[11.5px] leading-snug ${done ? 'text-slate-400 line-through' : 'text-slate-100'}">${_escMission(m.title)}</div>
          </div>
          <span class="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-white/[0.04] text-slate-400 shrink-0">${_escMission(m.owner || 'Agent')}</span>
        </button>`;
    }).join('');

    html += `
      <div class="rounded-xl bg-[#11151f] border border-white/[0.08] p-3 space-y-2.5">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[10px] font-mono uppercase tracking-wider font-semibold text-emerald-300">Autonomous Goal</span>
          <span class="text-[10px] font-mono text-slate-400">Turn ${goal.turns_used || 0} / ${goal.max_turns || 10}</span>
        </div>
        <p class="text-xs text-white font-semibold leading-snug">${_escMission(goal.objective)}</p>
        <div class="space-y-1">
          <div class="flex items-center justify-between text-[10.5px] font-mono text-slate-400">
            <span>${doneCount} / ${ms.length} Milestones</span>
            <span>${pct}%</span>
          </div>
          <div class="mission-progress-track"><div class="mission-progress-fill" style="width:${pct}%"></div></div>
        </div>
        ${goal.verify_cmd ? `<div class="text-[10px] font-mono px-2 py-1 rounded-lg bg-[#090b0f] border border-white/[0.07] text-slate-300 truncate" title="${_escMission(goal.verify_cmd)}">Verify: <span class="text-cyan-300">${_escMission(goal.verify_cmd)}</span></div>` : ''}
        ${goal.pause_reason ? `<div class="text-[10.5px] px-2.5 py-1.5 rounded-lg bg-amber-950/35 border border-amber-500/30 text-amber-200 leading-snug">${_escMission(goal.pause_reason)}</div>` : ''}
        <div class="flex items-center gap-1.5 pt-0.5">
          ${goalStatus === 'running' ? `<button type="button" onclick="controlWarRoomGoal('pause')" class="flex-1 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-white text-[11px] font-medium cursor-pointer">Pause</button>` : ''}
          ${goalStatus === 'paused' ? `<button type="button" onclick="controlWarRoomGoal('resume')" class="flex-1 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold cursor-pointer">Resume</button>` : ''}
          ${(goalStatus === 'running' || goalStatus === 'paused') ? `<button type="button" onclick="controlWarRoomGoal('stop')" class="py-1 px-2.5 rounded-lg bg-rose-950/70 hover:bg-rose-900 text-rose-200 border border-rose-500/35 text-[11px] cursor-pointer">Stop</button>` : ''}
          ${(goalStatus === 'completed' || goalStatus === 'stopped' || goalStatus === 'failed') ? `<button type="button" onclick="controlWarRoomGoal('reset')" class="flex-1 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 text-[11px] cursor-pointer">New Mission</button>` : ''}
        </div>
      </div>
      ${ms.length ? `<div class="space-y-1.5"><div class="text-[10px] font-mono uppercase tracking-wider text-slate-500 px-1">Live Mission Checklist</div>${msHtml}</div>` : ''}`;
  }

  // Section C: Clean Quick-Start Form (when no active goal or pending plan)
  if (!planPending && (!goal.objective || goalStatus === 'idle' || goalStatus === 'stopped' || goalStatus === 'completed')) {
    html += `
      <div class="rounded-xl bg-[#11151f] border border-white/[0.08] p-3 space-y-2.5">
        <div class="text-[10px] font-mono uppercase tracking-wider font-semibold text-slate-400">Start Plan or Autonomous Goal</div>
        <textarea id="mission-quick-objective" rows="3" placeholder="Describe the mission objective (or type /plan or /goal in chat)..." class="w-full bg-[#090b0f] border border-white/[0.09] focus:border-cyan-500/60 rounded-xl p-2.5 text-xs text-slate-100 placeholder-slate-500 outline-none resize-none"></textarea>
        <div class="grid grid-cols-3 gap-1.5">
          <input id="mission-quick-verify" type="text" placeholder="Verify cmd (optional)" class="col-span-2 bg-[#090b0f] border border-white/[0.08] rounded-lg px-2 py-1.5 text-[10.5px] font-mono text-slate-200 placeholder-slate-500 outline-none" />
          <input id="mission-quick-turns" type="number" min="1" max="25" value="10" title="Max turn budget (default 10)" class="bg-[#090b0f] border border-white/[0.08] rounded-lg px-2 py-1.5 text-[10.5px] font-mono text-slate-200 outline-none text-center" />
        </div>
        <div class="flex items-center gap-1.5">
          <button type="button" onclick="submitQuickMissionForm('plan')" class="flex-1 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.11] text-cyan-200 border border-cyan-500/30 text-[11px] font-semibold cursor-pointer transition">Draft /plan</button>
          <button type="button" onclick="submitQuickMissionForm('goal')" class="flex-1 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold cursor-pointer transition">Run /goal</button>
        </div>
        <p class="text-[10px] text-slate-500 leading-relaxed">Guardrails: hard turn cap (default 10) + auto-pause after 2 consecutive failures.</p>
      </div>`;
  }

  body.innerHTML = html;
}

// Close slash popover on outside click
document.addEventListener('click', (e) => {
  const pop = document.getElementById('warroom-slash-popover');
  if (!pop || pop.classList.contains('hidden')) return;
  const zone = document.getElementById('warroom-drop-zone');
  if (zone && zone.contains(e.target)) return;
  hideWarRoomSlashPopover();
});
