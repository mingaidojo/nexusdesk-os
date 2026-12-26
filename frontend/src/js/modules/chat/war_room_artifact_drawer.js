/**
 * @module chat/war_room_artifact_drawer.js
 * @description BL-WAR-62 Phase 4 — Unified Right Split-Canvas Inspector Drawer:
 *   - Tab 1: Goal & Plan (delegated to war_room_goal_slash.js)
 *   - Tab 2: Artifacts (lazy live HTML iframe / Markdown / PDF / Image / Code preview + quick export)
 *   - Tab 3: Context (live context % bar, editable pinned directives, 1-click /compact [focus])
 *   - Tab 4: Diff (branch-vs-parent & version-pair color-coded unified diff viewer)
 */

let activeWarRoomInspectorTab = 'goal'; // 'goal' | 'artifacts' | 'context' | 'diff'
let splitCanvasWideMode = false;
let splitCanvasArtifactsCache = { roomId: null, files: [], selectedPath: null, rawMarkdown: false };
let splitCanvasContextCache = { roomId: null, data: null };
let splitCanvasDiffCache = { roomId: null, data: null };

function _escInsp(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function _getInspectorRoomId() {
  return (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
}

function _getAuthTokenQuery() {
  try {
    const tok = (typeof window.getNexusAuthToken === 'function' ? window.getNexusAuthToken() : null)
      || localStorage.getItem('nexusdesk_auth_token')
      || localStorage.getItem('nexusdesk_token')
      || '';
    return tok ? `&token=${encodeURIComponent(tok)}` : '';
  } catch (_) {
    return '';
  }
}

window.toggleWarRoomSplitCanvasWide = function(forceWide = null) {
  const drawer = document.getElementById('warroom-mission-drawer');
  if (!drawer) return;
  splitCanvasWideMode = forceWide === null ? !splitCanvasWideMode : Boolean(forceWide);
  drawer.classList.toggle('is-wide', splitCanvasWideMode);
};

window.switchWarRoomInspectorTab = function(tabName) {
  const nextTab = ['goal', 'artifacts', 'context', 'diff'].includes(tabName) ? tabName : 'goal';
  activeWarRoomInspectorTab = nextTab;

  document.querySelectorAll('#warroom-inspector-tabs [data-inspector-tab]').forEach(btn => {
    btn.classList.toggle('is-active', btn.dataset.inspectorTab === nextTab);
  });

  const panes = {
    goal: document.getElementById('warroom-mission-drawer-body'),
    artifacts: document.getElementById('warroom-inspector-artifacts-pane'),
    context: document.getElementById('warroom-inspector-context-pane'),
    diff: document.getElementById('warroom-inspector-diff-pane'),
  };
  Object.entries(panes).forEach(([key, el]) => {
    if (el) el.classList.toggle('hidden', key !== nextTab);
  });

  if (nextTab === 'goal') {
    if (typeof loadWarRoomMissionState === 'function') loadWarRoomMissionState();
  } else if (nextTab === 'artifacts') {
    loadSplitCanvasArtifacts();
  } else if (nextTab === 'context') {
    loadSplitCanvasContext();
  } else if (nextTab === 'diff') {
    loadSplitCanvasDiff();
  }
};

window.refreshActiveWarRoomInspectorTab = function(roomId = null) {
  const drawer = document.getElementById('warroom-mission-drawer');
  const rid = roomId || _getInspectorRoomId();
  if (splitCanvasArtifactsCache.roomId !== rid) {
    splitCanvasArtifactsCache = { roomId: rid, files: [], selectedPath: null, rawMarkdown: false };
  }
  if (splitCanvasContextCache.roomId !== rid) {
    splitCanvasContextCache = { roomId: rid, data: null };
  }
  if (splitCanvasDiffCache.roomId !== rid) {
    splitCanvasDiffCache = { roomId: rid, data: null };
  }
  if (!drawer || drawer.classList.contains('hidden')) return;
  if (activeWarRoomInspectorTab === 'artifacts') loadSplitCanvasArtifacts();
  else if (activeWarRoomInspectorTab === 'context') loadSplitCanvasContext();
  else if (activeWarRoomInspectorTab === 'diff') loadSplitCanvasDiff();
};

// =========================================================================
// TAB 2: Live Split-Canvas Artifact Previewer
// =========================================================================
window.openArtifactInSplitCanvas = async function(filePath, preferWide = true) {
  const rid = _getInspectorRoomId();
  if (typeof toggleWarRoomMissionDrawer === 'function') {
    toggleWarRoomMissionDrawer(true);
  }
  if (preferWide && window.innerWidth >= 1024) {
    toggleWarRoomSplitCanvasWide(true);
  }
  splitCanvasArtifactsCache.selectedPath = filePath || null;
  switchWarRoomInspectorTab('artifacts');
  if (filePath) {
    await renderSelectedArtifactPreview(rid, filePath);
  }
};

window.loadSplitCanvasArtifacts = async function(forceRefresh = false) {
  const pane = document.getElementById('warroom-inspector-artifacts-pane');
  if (!pane) return;
  const rid = _getInspectorRoomId();

  if (forceRefresh || splitCanvasArtifactsCache.roomId !== rid || splitCanvasArtifactsCache.files.length === 0) {
    pane.innerHTML = '<div class="p-6 text-center text-slate-500 animate-pulse font-mono text-[11px]">Loading deliverables...</div>';
    try {
      const res = await fetch(`/api/war-room/sandbox/files?room_id=${encodeURIComponent(rid)}&category=deliverables&limit=60`);
      const data = await res.json().catch(() => ({}));
      const files = Array.isArray(data.files) ? data.files : [];
      splitCanvasArtifactsCache.roomId = rid;
      splitCanvasArtifactsCache.files = files;

      const countBadge = document.getElementById('inspector-tab-artifacts-count');
      if (countBadge) countBadge.textContent = files.length > 0 ? `(${files.length})` : '';

      if (!splitCanvasArtifactsCache.selectedPath && files.length > 0) {
        splitCanvasArtifactsCache.selectedPath = files[0].abs_path || files[0].rel_path || files[0].path;
      }
    } catch (e) {
      pane.innerHTML = `<div class="p-6 text-center text-rose-400 font-mono text-[11px]">Failed to load artifacts: ${_escInsp(e.message)}</div>`;
      return;
    }
  }

  const files = splitCanvasArtifactsCache.files || [];
  if (!files.length && !splitCanvasArtifactsCache.selectedPath) {
    pane.innerHTML = `
      <div class="p-6 text-center space-y-2">
        <div class="text-slate-400 text-xs font-medium">No deliverables in this room yet</div>
        <p class="text-[11px] text-slate-500 leading-relaxed">Generated HTML pages, Markdown briefs, PDFs, images, and code files in <code class="text-slate-300">deliverables/</code> will preview live right here.</p>
        <button type="button" onclick="loadSplitCanvasArtifacts(true)" class="px-3 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 border border-white/[0.08] text-[11px] cursor-pointer">↻ Refresh</button>
      </div>`;
    return;
  }

  const selPath = splitCanvasArtifactsCache.selectedPath || (files[0] && (files[0].abs_path || files[0].rel_path));
  const optionsHtml = files.map(f => {
    const fPath = f.abs_path || f.rel_path || f.path || '';
    const fName = f.name || fPath.split('/').pop() || 'file';
    const selected = fPath === selPath ? 'selected' : '';
    return `<option value="${_escInsp(fPath)}" ${selected}>${_escInsp(fName)} (${_escInsp(f.size_str || '')})</option>`;
  }).join('');

  pane.innerHTML = `
    <div class="px-3 py-2 border-b border-white/[0.06] bg-[#0b0e14] flex items-center gap-1.5 shrink-0">
      <select id="split-canvas-artifact-select" onchange="selectSplitCanvasArtifact(this.value)"
              class="flex-1 min-w-0 bg-[#11151e] border border-white/[0.1] rounded-lg px-2 py-1 text-[11px] font-mono text-slate-100 outline-none cursor-pointer truncate">
        ${optionsHtml || `<option value="${_escInsp(selPath)}">${_escInsp((selPath || '').split('/').pop())}</option>`}
      </select>
      <button type="button" onclick="loadSplitCanvasArtifacts(true)" class="px-1.5 py-1 rounded-lg bg-white/[0.04] hover:bg-white/[0.09] text-slate-300 border border-white/[0.08] text-[11px] cursor-pointer shrink-0" title="Refresh deliverables">↻</button>
      <button type="button" id="split-canvas-download-btn" onclick="downloadActiveSplitCanvasArtifact()" class="px-2 py-1 rounded-lg bg-cyan-950/80 hover:bg-cyan-900 text-cyan-200 border border-cyan-500/35 text-[10.5px] font-mono font-semibold cursor-pointer shrink-0" title="Download file">↓ Save</button>
    </div>
    <div id="split-canvas-preview-stage" class="flex-1 min-h-0 overflow-hidden flex flex-col bg-[#090b0f]">
      <div class="p-6 text-center text-slate-500 animate-pulse font-mono text-[11px]">Rendering preview...</div>
    </div>`;

  if (selPath) {
    await renderSelectedArtifactPreview(rid, selPath);
  }
};

window.selectSplitCanvasArtifact = async function(path) {
  splitCanvasArtifactsCache.selectedPath = path;
  splitCanvasArtifactsCache.rawMarkdown = false;
  await renderSelectedArtifactPreview(_getInspectorRoomId(), path);
};

window.toggleSplitCanvasMarkdownRaw = async function() {
  splitCanvasArtifactsCache.rawMarkdown = !splitCanvasArtifactsCache.rawMarkdown;
  if (splitCanvasArtifactsCache.selectedPath) {
    await renderSelectedArtifactPreview(_getInspectorRoomId(), splitCanvasArtifactsCache.selectedPath);
  }
};

window.downloadActiveSplitCanvasArtifact = function() {
  const path = splitCanvasArtifactsCache.selectedPath;
  if (!path) return;
  const rid = _getInspectorRoomId();
  const url = `/api/war-room/sandbox-file?path=${encodeURIComponent(path)}&room_id=${encodeURIComponent(rid)}&download=true${_getAuthTokenQuery()}`;
  window.open(url, '_blank', 'noopener,noreferrer');
};

window.copySplitCanvasTextContent = async function(btnEl) {
  const codeEl = document.getElementById('split-canvas-code-content');
  if (!codeEl) return;
  try {
    await navigator.clipboard.writeText(codeEl.textContent || '');
    if (btnEl) {
      const orig = btnEl.textContent;
      btnEl.textContent = '✓ Copied';
      setTimeout(() => { btnEl.textContent = orig; }, 1400);
    }
  } catch (_) {}
};

async function renderSelectedArtifactPreview(roomId, filePath) {
  const stage = document.getElementById('split-canvas-preview-stage');
  if (!stage || !filePath) return;

  const lower = String(filePath).toLowerCase();
  const ext = lower.includes('.') ? '.' + lower.split('.').pop() : '';
  const fileUrl = `/api/war-room/sandbox-file?path=${encodeURIComponent(filePath)}&room_id=${encodeURIComponent(roomId)}${_getAuthTokenQuery()}`;

  if (ext === '.html' || ext === '.htm') {
    stage.innerHTML = `
      <div class="px-3 py-1.5 border-b border-white/[0.06] flex items-center justify-between text-[10px] font-mono text-slate-400 bg-[#0d1016] shrink-0">
        <span class="truncate">Live HTML Canvas</span>
        <a href="${fileUrl}" target="_blank" rel="noopener noreferrer" class="text-cyan-300 hover:underline shrink-0">Open Full Tab ↗</a>
      </div>
      <iframe src="${fileUrl}" sandbox="allow-scripts allow-same-origin allow-downloads" class="flex-1 w-full bg-white border-0"></iframe>`;
    return;
  }

  if (ext === '.pdf') {
    stage.innerHTML = `
      <div class="px-3 py-1.5 border-b border-white/[0.06] flex items-center justify-between text-[10px] font-mono text-slate-400 bg-[#0d1016] shrink-0">
        <span>PDF Preview</span>
        <a href="${fileUrl}" target="_blank" rel="noopener noreferrer" class="text-cyan-300 hover:underline shrink-0">Open Full Tab ↗</a>
      </div>
      <iframe src="${fileUrl}" class="flex-1 w-full bg-[#11151d] border-0"></iframe>`;
    return;
  }

  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext)) {
    stage.innerHTML = `
      <div class="flex-1 overflow-auto p-3 flex items-center justify-center bg-[#07090d]">
        <img src="${fileUrl}" alt="${_escInsp(filePath)}" class="max-w-full max-h-full object-contain rounded-lg border border-white/[0.08] shadow-lg" />
      </div>`;
    return;
  }

  // Text / Markdown / Code preview via bounded text-preview endpoint
  try {
    const res = await fetch(`/api/war-room/sandbox/text-preview?path=${encodeURIComponent(filePath)}&room_id=${encodeURIComponent(roomId)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);

    if (data.is_binary) {
      stage.innerHTML = `
        <div class="p-6 text-center space-y-2">
          <div class="text-slate-300 font-medium">${_escInsp(data.name)}</div>
          <div class="text-[11px] font-mono text-slate-500">Binary file (${_escInsp(data.size_str)}) — download to inspect locally.</div>
          <button type="button" onclick="downloadActiveSplitCanvasArtifact()" class="px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold cursor-pointer">Download File</button>
        </div>`;
      return;
    }

    const isMd = ext === '.md' || ext === '.markdown';
    const rawContent = data.content || '';
    const renderedBody = (isMd && !splitCanvasArtifactsCache.rawMarkdown && typeof marked !== 'undefined' && typeof marked.parse === 'function')
      ? `<div class="prose prose-invert prose-xs max-w-none p-3.5 text-[12.5px] leading-relaxed select-text">${marked.parse(rawContent)}</div>`
      : `<pre id="split-canvas-code-content" class="p-3 font-mono text-[11px] leading-relaxed text-slate-200 whitespace-pre-wrap break-words select-text">${_escInsp(rawContent)}</pre>`;

    stage.innerHTML = `
      <div class="px-3 py-1.5 border-b border-white/[0.06] flex items-center justify-between gap-2 text-[10px] font-mono text-slate-400 bg-[#0d1016] shrink-0">
        <span class="truncate">${_escInsp(data.name)} · ${_escInsp(data.size_str)}${data.truncated ? ' (truncated)' : ''}</span>
        <div class="flex items-center gap-1.5 shrink-0">
          ${isMd ? `<button type="button" onclick="toggleSplitCanvasMarkdownRaw()" class="px-1.5 py-0.5 rounded bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 cursor-pointer">${splitCanvasArtifactsCache.rawMarkdown ? 'Rendered' : 'Raw'}</button>` : ''}
          ${(!isMd || splitCanvasArtifactsCache.rawMarkdown) ? `<button type="button" onclick="copySplitCanvasTextContent(this)" class="px-1.5 py-0.5 rounded bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 cursor-pointer">Copy</button>` : ''}
        </div>
      </div>
      <div class="flex-1 overflow-y-auto custom-scrollbar min-h-0">${renderedBody}</div>`;
  } catch (e) {
    stage.innerHTML = `<div class="p-4 text-center text-rose-400 font-mono text-[11px]">Preview error: ${_escInsp(e.message)}</div>`;
  }
}

// =========================================================================
// TAB 3: Context & Pinned Directives Inspector
// =========================================================================
window.loadSplitCanvasContext = async function() {
  const pane = document.getElementById('warroom-inspector-context-pane');
  if (!pane) return;
  const rid = _getInspectorRoomId();
  pane.innerHTML = '<div class="p-6 text-center text-slate-500 animate-pulse font-mono text-[11px]">Loading context state...</div>';

  try {
    const res = await fetch(`/api/war-room/context?room_id=${encodeURIComponent(rid)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    splitCanvasContextCache = { roomId: rid, data };

    const pct = Number(data.context_pct || 0);
    const pill = document.getElementById('mission-drawer-ctx-pill');
    if (pill) pill.textContent = `${pct}%`;

    pane.innerHTML = `
      <div class="rounded-xl bg-[#11151f] border border-white/[0.08] p-3 space-y-2.5">
        <div class="flex items-center justify-between text-[11px]">
          <span class="font-mono uppercase tracking-wider text-slate-400 font-semibold">Context Window</span>
          <span class="font-mono font-semibold ${pct >= 75 ? 'text-amber-300' : 'text-cyan-300'}">${pct}% · ${_escInsp(data.compaction_mode || 'none')}</span>
        </div>
        <div class="mission-progress-track"><div class="mission-progress-fill" style="width:${pct}%"></div></div>
        <div class="text-[10.5px] font-mono text-slate-400">
          ${data.substantive_messages || 0} substantive turns · window ${data.recent_window_count || 0}/${data.recent_window_limit || 12} · ${data.older_compacted_count || 0} compacted
        </div>
        <div class="flex items-center gap-1.5 pt-1">
          <input id="inspector-compact-focus-input" type="text" placeholder="Optional /compact focus hint..." class="flex-1 min-w-0 bg-[#090b0f] border border-white/[0.09] rounded-lg px-2 py-1 text-[11px] text-slate-100 placeholder-slate-500 outline-none" />
          <button type="button" onclick="triggerInspectorCompact()" class="px-2.5 py-1 rounded-lg bg-purple-600/90 hover:bg-purple-500 text-white text-[11px] font-semibold cursor-pointer shrink-0 transition">/compact</button>
        </div>
      </div>

      <div class="rounded-xl bg-[#11151f] border border-white/[0.08] p-3 space-y-2">
        <div class="flex items-center justify-between">
          <span class="text-[10.5px] font-mono uppercase tracking-wider text-slate-400 font-semibold">Pinned Room Directives</span>
          <button type="button" onclick="saveInspectorPinnedNotes(this)" class="px-2 py-0.5 rounded bg-emerald-600/90 hover:bg-emerald-500 text-white text-[10.5px] font-semibold cursor-pointer transition">Save</button>
        </div>
        <textarea id="inspector-pinned-notes-input" rows="4" placeholder="Locked rules or constraints injected on every turn..." class="w-full bg-[#090b0f] border border-white/[0.09] focus:border-cyan-500/60 rounded-xl p-2.5 text-[11.5px] font-mono text-slate-100 placeholder-slate-500 outline-none leading-relaxed custom-scrollbar">${_escInsp(data.pinned_notes || '')}</textarea>
      </div>

      <div class="rounded-xl bg-[#11151f] border border-white/[0.08] p-3 space-y-1.5">
        <div class="text-[10.5px] font-mono uppercase tracking-wider text-slate-400 font-semibold">Compacted Memory Summary</div>
        <div class="max-h-56 overflow-y-auto custom-scrollbar text-[11px] font-mono text-slate-300 whitespace-pre-wrap leading-relaxed bg-[#090b0f] border border-white/[0.06] rounded-lg p-2.5 select-text">${_escInsp(data.compacted_summary || '(No compacted summary yet — click /compact to generate one.)')}</div>
      </div>`;
  } catch (e) {
    pane.innerHTML = `<div class="p-4 text-center text-rose-400 font-mono text-[11px]">Context load failed: ${_escInsp(e.message)}</div>`;
  }
};

window.triggerInspectorCompact = async function() {
  const focusEl = document.getElementById('inspector-compact-focus-input');
  const focus = focusEl ? focusEl.value.trim() : '';
  if (typeof runWarRoomCompactSlash === 'function') {
    await runWarRoomCompactSlash(focus);
  }
  await loadSplitCanvasContext();
};

window.saveInspectorPinnedNotes = async function(btnEl) {
  const rid = _getInspectorRoomId();
  const ta = document.getElementById('inspector-pinned-notes-input');
  if (!ta) return;
  if (btnEl) btnEl.disabled = true;
  try {
    const res = await fetch('/api/war-room/context', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room_id: rid, pinned_notes: ta.value })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (typeof showToast === 'function') showToast('Pinned room directives saved.', 'success');
  } catch (e) {
    if (typeof showToast === 'function') showToast(`Save failed: ${e.message}`, 'error');
  } finally {
    if (btnEl) btnEl.disabled = false;
  }
};

// =========================================================================
// TAB 4: Branch-vs-Parent & Version-Pair Unified Diff Viewer
// =========================================================================
window.openWarRoomDiffInspector = function() {
  if (typeof toggleWarRoomMissionDrawer === 'function') {
    toggleWarRoomMissionDrawer(true);
  }
  if (window.innerWidth >= 1024) {
    toggleWarRoomSplitCanvasWide(true);
  }
  switchWarRoomInspectorTab('diff');
};

window.loadSplitCanvasDiff = async function() {
  const pane = document.getElementById('warroom-inspector-diff-pane');
  if (!pane) return;
  const rid = _getInspectorRoomId();
  pane.innerHTML = '<div class="p-6 text-center text-slate-500 animate-pulse font-mono text-[11px]">Computing deliverable diffs...</div>';

  try {
    const res = await fetch(`/api/war-room/sandbox/diff?room_id=${encodeURIComponent(rid)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    splitCanvasDiffCache = { roomId: rid, data };

    const files = Array.isArray(data.files) ? data.files : [];
    const sum = data.summary || {};
    const headerDesc = data.mode === 'branch_vs_parent'
      ? `Branch vs Parent (${_escInsp(data.parent_name || data.parent_room_id)}) · <span class="text-emerald-300">+${sum.added || 0} new</span> · <span class="text-amber-300">${sum.modified || 0} modified</span>`
      : `Room Deliverables (${sum.added || 0} files${sum.modified ? ` · ${sum.modified} version diffs` : ''})`;

    if (!files.length) {
      pane.innerHTML = `
        <div class="p-6 text-center space-y-2">
          <div class="text-slate-400 text-xs font-medium">No deliverable diffs to display</div>
          <p class="text-[11px] text-slate-500 leading-relaxed">In a sub-room branch, this tab automatically compares branch <code class="text-slate-300">deliverables/</code> against the parent room.</p>
          <button type="button" onclick="loadSplitCanvasDiff()" class="px-3 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 border border-white/[0.08] text-[11px] cursor-pointer">↻ Refresh</button>
        </div>`;
      return;
    }

    const cardsHtml = files.map((f, idx) => {
      const statusBadge = f.status === 'added'
        ? '<span class="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/35 text-[9.5px] font-mono">ADDED</span>'
        : (f.status === 'modified'
          ? '<span class="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/35 text-[9.5px] font-mono">MODIFIED</span>'
          : (f.status === 'unchanged'
            ? '<span class="px-1.5 py-0.5 rounded bg-white/[0.05] text-slate-400 border border-white/[0.08] text-[9.5px] font-mono">SAME</span>'
            : '<span class="px-1.5 py-0.5 rounded bg-cyan-500/10 text-cyan-300 border border-cyan-500/25 text-[9.5px] font-mono">FILE</span>'));

      const statsStr = (f.additions || f.deletions)
        ? `<span class="text-[10px] font-mono shrink-0"><span class="text-emerald-400">+${f.additions || 0}</span> <span class="text-rose-400">-${f.deletions || 0}</span></span>`
        : `<span class="text-[10px] font-mono text-slate-500 shrink-0">${_escInsp(f.size_str || '')}</span>`;

      const hasDiff = Array.isArray(f.diff_lines) && f.diff_lines.length > 0;
      const diffBodyHtml = hasDiff
        ? `<div class="border-t border-white/[0.06] bg-[#090b0f] max-h-64 overflow-auto custom-scrollbar font-mono text-[10.5px] leading-relaxed">${f.diff_lines.map(ln => {
            const cls = ln.startsWith('+') && !ln.startsWith('+++')
              ? 'diff-line-add'
              : (ln.startsWith('-') && !ln.startsWith('---')
                ? 'diff-line-del'
                : (ln.startsWith('@@') ? 'diff-line-hunk' : 'text-slate-400'));
            return `<div class="px-2.5 py-0.2 whitespace-pre ${cls}">${_escInsp(ln)}</div>`;
          }).join('')}</div>`
        : '';

      const safeRel = _escInsp(f.rel_path || '').replace(/'/g, "\\'");
      return `
        <details ${hasDiff && idx < 2 ? 'open' : ''} class="rounded-xl bg-[#11151f] border border-white/[0.08] overflow-hidden">
          <summary class="px-3 py-2 flex items-center justify-between gap-2 cursor-pointer select-none hover:bg-white/[0.03] transition">
            <div class="flex items-center gap-2 min-w-0 flex-1">
              ${statusBadge}
              <span class="font-mono text-[11px] text-slate-100 truncate" title="${_escInsp(f.rel_path)}">${_escInsp(f.name)}</span>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              ${statsStr}
              <button type="button" onclick="event.preventDefault(); event.stopPropagation(); openArtifactInSplitCanvas('${safeRel}', false);" class="px-1.5 py-0.5 rounded bg-white/[0.05] hover:bg-cyan-500/20 text-slate-300 hover:text-cyan-200 text-[10px] font-mono cursor-pointer">Preview</button>
            </div>
          </summary>
          ${diffBodyHtml}
        </details>`;
    }).join('');

    pane.innerHTML = `
      <div class="flex items-center justify-between gap-2 px-1 pb-1 text-[10.5px] font-mono text-slate-400">
        <span class="truncate">${headerDesc}</span>
        <button type="button" onclick="loadSplitCanvasDiff()" class="text-cyan-300 hover:text-cyan-200 cursor-pointer shrink-0">↻ Refresh</button>
      </div>
      <div class="space-y-2">${cardsHtml}</div>`;
  } catch (e) {
    pane.innerHTML = `<div class="p-4 text-center text-rose-400 font-mono text-[11px]">Diff load failed: ${_escInsp(e.message)}</div>`;
  }
};
