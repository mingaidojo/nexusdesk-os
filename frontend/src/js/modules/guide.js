/**
 * @module guide.js
 * @description Obsidian Glass v2 Help & Playbook + Dedicated Help Chat Assistant (`NexusDesk Guide`).
 * Loads edition-filtered knowledge from `/api/help/kb` and allows chatting with any switchable active agent.
 */

let _guideKb = null;
let _guideCategory = 'all';
let _guideSearch = '';
let _guideSelectedId = '';
let _guideView = 'guide';
let _helpAgents = [];
let _helpSelectedAgent = '';
let _helpIncludeDiag = true;
let _helpChatBusy = false;

const HELP_CHAT_STORAGE_KEY = 'nexusdesk_help_chat_history_v1';

function _escGuide(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function _guideInlineMd(str) {
  let h = _escGuide(str || '');
  h = h.replace(/`([^`]+)`/g, '<code class="px-1 py-0.5 rounded bg-white/[0.06] text-emerald-300 font-mono text-[11px]">$1</code>');
  h = h.replace(/\*\*([^*]+)\*\*/g, '<strong class="text-slate-100 font-semibold">$1</strong>');
  h = h.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  return h;
}

function _stripMdPlain(str) {
  return String(str || '').replace(/[`*]/g, '').trim();
}

function _exportGuideTableCsv(btn) {
  const table = btn.closest('.guide-table-wrap')?.querySelector('table');
  if (!table) return;
  const rows = Array.from(table.querySelectorAll('tr')).map(tr =>
    Array.from(tr.querySelectorAll('th,td')).map(td => `"${(td.innerText || '').replace(/"/g, '""')}"`).join(',')
  );
  const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `nexusdesk_guide_${Date.now()}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}

async function _exportGuideTableXlsx(btn) {
  const table = btn.closest('.guide-table-wrap')?.querySelector('table');
  if (!table) return;
  const headers = Array.from(table.querySelectorAll('thead th')).map(th => (th.innerText || '').trim());
  const rows = Array.from(table.querySelectorAll('tbody tr')).map(tr =>
    Array.from(tr.querySelectorAll('td')).map(td => (td.innerText || '').trim())
  );
  const prev = btn.textContent;
  btn.textContent = '...';
  try {
    const res = await fetch('/api/help/export-xlsx', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ headers, rows, filename: `nexusdesk_guide_${Date.now()}` })
    });
    if (!res.ok) throw new Error('fallback');
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `nexusdesk_guide_${Date.now()}.xlsx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    btn.textContent = '✓';
    setTimeout(() => { btn.textContent = prev; }, 1200);
  } catch (_) {
    btn.textContent = prev;
    _exportGuideTableCsv(btn);
  }
}

function _formatGuideMarkdown(text) {
  const raw = String(text || '');
  const codeBlocks = [];
  const withPlaceholders = raw.replace(/```([\s\S]*?)```/g, (_, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre class="bg-[#090b0f] border border-white/[0.08] rounded-lg p-2.5 overflow-x-auto font-mono text-[11px] text-slate-200 my-1.5">${_escGuide(code.trim())}</pre>`);
    return `@@GUIDE_CODE_${idx}@@`;
  });

  const lines = withPlaceholders.split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (/^@@GUIDE_CODE_(\d+)@@$/.test(trimmed)) {
      const idx = Number(trimmed.match(/^@@GUIDE_CODE_(\d+)@@$/)[1]);
      out.push(codeBlocks[idx] || '');
      i += 1;
      continue;
    }

    // Markdown table detection
    if (trimmed.startsWith('|') && trimmed.endsWith('|') && i + 1 < lines.length && /^\|[\s:|\-]+\|$/.test(lines[i + 1].trim())) {
      const parseRow = r => r.trim().slice(1, -1).split('|').map(c => c.trim());
      const headers = parseRow(trimmed);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim().startsWith('|') && lines[i].trim().endsWith('|')) {
        bodyRows.push(parseRow(lines[i]));
        i += 1;
      }
      const thHtml = headers.map(h => `<th class="px-3 py-2 text-left text-[10.5px] font-semibold uppercase tracking-wider text-emerald-300 border-b border-white/[0.1] whitespace-nowrap">${_guideInlineMd(h)}</th>`).join('');
      const tbHtml = bodyRows.map(r => `<tr class="hover:bg-white/[0.025]">${headers.map((_, ci) => `<td class="px-3 py-2 text-[11.5px] text-slate-200 border-b border-white/[0.05] align-top">${_guideInlineMd(r[ci] || '')}</td>`).join('')}</tr>`).join('');
      out.push(`
        <div class="guide-table-wrap my-2 rounded-xl border border-white/[0.1] bg-[#090b0f] overflow-hidden">
          <div class="flex items-center justify-between px-3 py-1.5 bg-white/[0.03] border-b border-white/[0.07]">
            <span class="text-[10px] font-mono uppercase tracking-wider text-slate-400">Table (${bodyRows.length} rows)</span>
            <div class="flex items-center gap-1.5">
              <button type="button" onclick="_exportGuideTableCsv(this)" class="px-2 py-0.5 rounded bg-white/[0.05] hover:bg-white/[0.12] border border-white/[0.1] text-[10px] font-mono text-slate-200 cursor-pointer">CSV</button>
              <button type="button" onclick="_exportGuideTableXlsx(this)" class="px-2 py-0.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-[10px] font-mono text-emerald-300 cursor-pointer">XLSX</button>
            </div>
          </div>
          <div class="overflow-x-auto"><table class="w-full border-collapse">${`<thead><tr>${thHtml}</tr></thead><tbody>${tbHtml}</tbody>`}</table></div>
        </div>
      `);
      continue;
    }

    if (/^#{1,4}\s+/.test(trimmed)) {
      const hTxt = trimmed.replace(/^#{1,4}\s+/, '');
      out.push(`<div class="text-xs font-semibold text-slate-100 mt-2.5 mb-1">${_guideInlineMd(hTxt)}</div>`);
    } else if (!trimmed) {
      out.push('<div class="h-1.5"></div>');
    } else {
      out.push(`<div>${_guideInlineMd(line)}</div>`);
    }
    i += 1;
  }
  return out.join('');
}

function _fmtGuideTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const _GUIDE_COPY_SVG = '<svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';

function _copyGuideText(text, btn) {
  const done = () => {
    if (!btn) return;
    const prev = btn.innerHTML;
    btn.textContent = '✓';
    setTimeout(() => { btn.innerHTML = prev; }, 1200);
  };
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    navigator.clipboard.writeText(text).then(done).catch(() => _fallbackCopyGuide(text, done));
  } else {
    _fallbackCopyGuide(text, done);
  }
}

function _fallbackCopyGuide(text, done) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); } catch (_) {}
  document.body.removeChild(ta);
  if (done) done();
}

function _getHelpHistory() {
  try {
    const raw = localStorage.getItem(HELP_CHAT_STORAGE_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (_) {
    return [];
  }
}

function _saveHelpHistory(arr) {
  try {
    localStorage.setItem(HELP_CHAT_STORAGE_KEY, JSON.stringify((arr || []).slice(-30)));
  } catch (_) {}
}

async function initGuideTab() {
  if (!_guideKb || !_guideKb.articles || !_guideKb.articles.length) {
    try {
      const res = await fetch('/api/help/kb');
      if (res.ok) _guideKb = await res.json();
    } catch (_) {}
  }
  if (!_guideKb) {
    _guideKb = {
      edition: 'oss',
      categories: [{ id: 'all', label: 'All' }],
      starter_prompts: ['How do I set up my first agent?', 'Tips & tricks for my setup'],
      shortcuts: [],
      edition_limits: [],
      tips_and_tricks: [],
      articles: []
    };
  }
  const edBadge = document.getElementById('guide-edition-badge');
  if (edBadge) edBadge.textContent = `${(_guideKb.edition || 'oss').toUpperCase()} · v${_guideKb.version || '2.0'}`;

  if (!_guideSelectedId && _guideKb.articles.length) {
    _guideSelectedId = _guideKb.articles[0].id;
  }
  renderGuideCategories();
  renderGuideListAndDetail();
  renderGuideShortcutsAndLimits();
  await loadHelpChatAgents();
  renderHelpChatHistory();
}

function openFeatureGuide(preferredView) {
  if (typeof switchMainTab === 'function') switchMainTab('guide');
  initGuideTab().then(() => {
    if (preferredView) switchGuideView(preferredView);
  });
}

function switchGuideView(view) {
  _guideView = ['guide', 'chat', 'shortcuts'].includes(view) ? view : 'guide';
  ['guide', 'chat', 'shortcuts'].forEach(v => {
    const el = document.getElementById(`guide-view-${v}`);
    const btn = document.getElementById(`guide-view-btn-${v}`);
    if (el) el.classList.toggle('hidden', v !== _guideView);
    if (btn) {
      btn.setAttribute('aria-selected', v === _guideView ? 'true' : 'false');
      if (v === _guideView) {
        btn.className = 'guide-view-btn px-3.5 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer bg-emerald-500/15 text-emerald-300 border border-emerald-500/30';
      } else {
        btn.className = 'guide-view-btn px-3.5 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer text-slate-400 hover:text-slate-100 border border-transparent';
      }
    }
  });
  if (_guideView === 'chat') {
    loadHelpChatAgents();
    const inp = document.getElementById('help-chat-input');
    if (inp) setTimeout(() => inp.focus(), 60);
  }
}

function renderGuideCategories() {
  const wrap = document.getElementById('guide-category-pills');
  if (!wrap || !_guideKb) return;
  wrap.innerHTML = (_guideKb.categories || []).map(c => {
    const active = c.id === _guideCategory;
    const cls = active
      ? 'px-3 py-1 rounded-full text-[11.5px] font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/40 cursor-pointer transition'
      : 'px-3 py-1 rounded-full text-[11.5px] font-medium bg-[#11141b] text-slate-400 border border-white/[0.08] hover:text-slate-100 hover:border-white/[0.18] cursor-pointer transition';
    return `<button type="button" class="${cls}" onclick="setGuideCategory('${_escGuide(c.id)}')">${_escGuide(c.label)}</button>`;
  }).join('');
}

function setGuideCategory(catId) {
  _guideCategory = catId || 'all';
  renderGuideCategories();
  renderGuideListAndDetail();
}

function onGuideSearchInput(val) {
  _guideSearch = String(val || '').trim().toLowerCase();
  const clearBtn = document.getElementById('guide-search-clear-btn');
  if (clearBtn) clearBtn.classList.toggle('hidden', !_guideSearch);
  renderGuideListAndDetail();
}

function clearGuideSearch() {
  const inp = document.getElementById('guide-search-input');
  if (inp) inp.value = '';
  onGuideSearchInput('');
}

function selectGuideArticle(id) {
  _guideSelectedId = id;
  renderGuideListAndDetail();
}

function _getFilteredArticles() {
  const list = (_guideKb && _guideKb.articles) || [];
  return list.filter(a => {
    if (_guideCategory !== 'all' && a.category !== _guideCategory) return false;
    if (!_guideSearch) return true;
    const blob = [
      a.title, a.summary, a.whereToClick,
      ...(a.keywords || []),
      ...(a.tips || []),
      ...(a.steps || []).map(s => `${s.title} ${s.detail}`)
    ].join(' ').toLowerCase();
    return blob.includes(_guideSearch);
  });
}

function renderGuideListAndDetail() {
  const listEl = document.getElementById('guide-feature-list');
  const detailEl = document.getElementById('guide-detail-panel');
  if (!listEl || !detailEl) return;

  const items = _getFilteredArticles();
  if (!items.length) {
    listEl.innerHTML = `<div class="p-4 rounded-xl bg-[#11141b] border border-white/[0.07] text-xs text-slate-400">No articles matched. Try asking <strong>NexusDesk Guide</strong> directly.</div>`;
    detailEl.innerHTML = `<div class="space-y-3 text-xs text-slate-400"><p>No matching guide entry found for <code class="text-emerald-300">${_escGuide(_guideSearch)}</code>.</p><button type="button" data-prompt="${_escGuide(_guideSearch || 'Help me find a feature in NexusDesk')}" onclick="askGuidePrompt(this.dataset.prompt)" class="px-3.5 py-2 rounded-lg bg-emerald-500 text-[#04130e] font-semibold cursor-pointer">Ask AI Help →</button></div>`;
    return;
  }

  if (!items.some(x => x.id === _guideSelectedId)) _guideSelectedId = items[0].id;
  const catMap = Object.fromEntries(((_guideKb && _guideKb.categories) || []).map(c => [c.id, c.label]));

  listEl.innerHTML = items.map(a => {
    const active = a.id === _guideSelectedId;
    const cls = active
      ? 'w-full text-left p-3.5 rounded-xl bg-[#131922] border border-emerald-500/45 shadow-[inset_3px_0_0_#34d399] transition cursor-pointer'
      : 'w-full text-left p-3.5 rounded-xl bg-[#11141b] border border-white/[0.07] hover:border-white/[0.16] transition cursor-pointer';
    return `
      <button type="button" class="${cls}" onclick="selectGuideArticle('${_escGuide(a.id)}')">
        <div class="text-[10px] font-semibold uppercase tracking-wider text-emerald-400">${_escGuide(catMap[a.category] || a.category)}</div>
        <div class="text-[13px] font-semibold text-slate-100 mt-0.5">${_escGuide(a.title)}</div>
        <div class="text-[11.5px] text-slate-400 mt-1 line-clamp-2 leading-relaxed">${_escGuide(a.summary)}</div>
      </button>
    `;
  }).join('');

  const cur = items.find(x => x.id === _guideSelectedId) || items[0];
  const sampleQ = (cur.sampleQuestions && cur.sampleQuestions[0]) || `Explain how to use ${cur.title}`;
  const stepsHtml = (cur.steps || []).map((s, idx) => `
    <div class="flex items-start gap-2.5 p-3 rounded-xl bg-white/[0.025] border border-white/[0.06]">
      <div class="w-5 h-5 rounded-md bg-emerald-500/15 text-emerald-300 text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">${idx + 1}</div>
      <div>
        <div class="text-xs font-semibold text-slate-100">${_escGuide(s.title)}</div>
        <div class="text-[11.5px] text-slate-400 mt-0.5 leading-relaxed">${_escGuide(s.detail)}</div>
      </div>
    </div>
  `).join('');

  const tipsHtml = (cur.tips && cur.tips.length)
    ? `<div class="p-3 rounded-xl bg-amber-500/[0.08] border border-amber-500/25 space-y-1">
         <div class="text-[10px] font-semibold uppercase tracking-wider text-amber-300">Tips &amp; Notes</div>
         ${cur.tips.map(t => `<div class="text-[11.5px] text-amber-100/90 leading-relaxed">• ${_escGuide(t)}</div>`).join('')}
       </div>`
    : '';

  const limitsHtml = (cur.limits && cur.limits.length)
    ? `<div class="p-3 rounded-xl bg-sky-500/[0.08] border border-sky-500/25 space-y-1">
         <div class="text-[10px] font-semibold uppercase tracking-wider text-sky-300">Limits</div>
         ${cur.limits.map(t => `<div class="text-[11.5px] text-sky-100/90 leading-relaxed">• ${_escGuide(t)}</div>`).join('')}
       </div>`
    : '';

  detailEl.innerHTML = `
    <div class="inline-flex items-center px-2.5 py-1 rounded-md text-[11px] font-mono text-sky-300 bg-sky-500/10 border border-sky-500/25">${_escGuide(cur.whereToClick)}</div>
    <div>
      <h3 class="text-base font-semibold text-slate-100">${_escGuide(cur.title)}</h3>
      <p class="text-xs text-slate-400 mt-1 leading-relaxed">${_escGuide(cur.summary)}</p>
    </div>
    <div class="flex items-center gap-2 flex-wrap">
      ${cur.targetTab && cur.targetTab !== 'guide'
        ? `<button type="button" onclick="if(typeof switchMainTab==='function') switchMainTab('${_escGuide(cur.targetTab)}')" class="px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-[#04130e] text-xs font-semibold transition cursor-pointer">${_escGuide(cur.targetLabel || 'Open')} →</button>`
        : ''}
      <button type="button" data-prompt="${_escGuide(sampleQ)}" onclick="askGuidePrompt(this.dataset.prompt)" class="px-3.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.12] text-slate-200 text-xs font-medium transition cursor-pointer">Ask AI about this →</button>
    </div>
    <div class="space-y-2">${stepsHtml}</div>
    ${tipsHtml}
    ${limitsHtml}
  `;
}

function renderGuideShortcutsAndLimits() {
  const scEl = document.getElementById('guide-shortcuts-list');
  if (scEl && _guideKb) {
    scEl.innerHTML = (_guideKb.shortcuts || []).map(s => `
      <div class="flex items-center justify-between py-2.5 gap-3 text-xs">
        <span class="text-slate-300">${_escGuide(s.action)}</span>
        <kbd class="px-2 py-0.5 rounded bg-white/[0.05] border border-white/[0.1] font-mono text-[10.5px] text-slate-200 shrink-0">${_escGuide(s.keys)}</kbd>
      </div>
    `).join('');
  }

  const limEl = document.getElementById('guide-limits-tbody');
  if (limEl && _guideKb) {
    limEl.innerHTML = (_guideKb.edition_limits || []).map(r => `
      <tr>
        <td class="py-2 pr-2 text-slate-200">${_escGuide(r.feature)}</td>
        <td class="py-2 px-2 ${r.oss === 'Included' ? 'text-emerald-400 font-medium' : 'text-slate-400'}">${_escGuide(r.oss)}</td>
        <td class="py-2 pl-2 ${r.pro === 'Included' || r.pro.startsWith('Unlimited') ? 'text-emerald-400 font-medium' : 'text-amber-300'}">${_escGuide(r.pro)}</td>
      </tr>
    `).join('');
  }

  const qcEl = document.getElementById('guide-quick-cards');
  if (qcEl && _guideKb) {
    const tips = (_guideKb.tips_and_tricks || []).slice(0, 6);
    qcEl.innerHTML = tips.map(t => `
      <button type="button" data-prompt="${_escGuide('Explain this tip in detail: ' + t.title)}" onclick="askGuidePrompt(this.dataset.prompt)" class="text-left p-3.5 rounded-xl bg-white/[0.025] hover:bg-white/[0.05] border border-white/[0.08] transition cursor-pointer">
        <div class="text-xs font-semibold text-slate-100">${_escGuide(t.title)}</div>
        <div class="text-[11px] text-slate-400 mt-1 leading-relaxed">${_escGuide(t.detail)}</div>
        <div class="text-[11px] text-emerald-400 font-medium mt-2">Ask NexusDesk Guide →</div>
      </button>
    `).join('');
  }
}

async function loadHelpChatAgents() {
  const sel = document.getElementById('help-chat-agent-select');
  const lbl = document.getElementById('help-chat-powered-label');
  const diag = document.getElementById('help-chat-diag-toggle');
  if (!sel || !lbl) return;
  try {
    const res = await fetch('/api/help/agents');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    _helpAgents = data.agents || [];
    const saved = data.selected || {};
    _helpIncludeDiag = saved.include_diagnostics !== false;
    if (diag) diag.checked = _helpIncludeDiag;

    if (!_helpAgents.length) {
      sel.innerHTML = '<option value="">No active agents</option>';
      lbl.textContent = 'Deploy an agent in Intelligence → Agents first';
      return;
    }
    const target = (saved.agent_id || saved.agent_name || '').toLowerCase();
    const matched = _helpAgents.find(a => a.id.toLowerCase() === target || a.name.toLowerCase() === target) || _helpAgents[0];
    _helpSelectedAgent = matched.id;
    sel.innerHTML = _helpAgents.map(a =>
      `<option value="${_escGuide(a.id)}" ${a.id === _helpSelectedAgent ? 'selected' : ''}>@${_escGuide(a.name)} (${_escGuide(a.engine)})</option>`
    ).join('');
    lbl.textContent = `Powered by @${matched.name} (${matched.engine})`;
  } catch (_) {
    lbl.textContent = 'Unable to load agents';
  }
}

async function onHelpAgentChange(agentId) {
  _helpSelectedAgent = agentId;
  const found = _helpAgents.find(a => a.id === agentId);
  const lbl = document.getElementById('help-chat-powered-label');
  if (lbl && found) lbl.textContent = `Powered by @${found.name} (${found.engine})`;
  try {
    await fetch('/api/help/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id: agentId, agent_name: found ? found.name : agentId })
    });
  } catch (_) {}
}

async function onHelpDiagToggle(checked) {
  _helpIncludeDiag = !!checked;
  try {
    await fetch('/api/help/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ include_diagnostics: _helpIncludeDiag })
    });
  } catch (_) {}
}

function renderHelpChatHistory() {
  const box = document.getElementById('help-chat-messages');
  if (!box) return;
  const starters = (_guideKb && _guideKb.starter_prompts) || [];
  const starterHtml = `
    <div class="flex items-center gap-1.5 flex-wrap pb-1" id="help-chat-starters">
      ${starters.map(q => `<button type="button" data-prompt="${_escGuide(q)}" onclick="askGuidePrompt(this.dataset.prompt)" class="px-2.5 py-1 rounded-full bg-white/[0.03] hover:bg-white/[0.08] border border-white/[0.1] text-[11px] text-slate-300 transition cursor-pointer">${_escGuide(q)}</button>`).join('')}
    </div>
  `;
  const hist = _getHelpHistory();
  if (!hist.length) {
    box.innerHTML = starterHtml + `
      <div class="p-4 rounded-xl bg-white/[0.025] border border-white/[0.06] text-xs text-slate-400 leading-relaxed max-w-xl">
        Ask me anything about <strong class="text-slate-200">features</strong>, <strong class="text-slate-200">how-to steps</strong>, <strong class="text-slate-200">tips &amp; tricks</strong>, <strong class="text-slate-200">limits</strong>, <strong class="text-slate-200">workflow ideas</strong>, or <strong class="text-slate-200">troubleshooting</strong>. I use your selected agent in stateless read-only mode.
      </div>
    `;
    return;
  }

  const msgsHtml = hist.map((m, idx) => {
    const timeStr = _fmtGuideTime(m.ts);
    const copyBtn = `<button type="button" title="Copy message" aria-label="Copy message" onclick="_copyGuideText(_getHelpHistory()[${idx}]?.content || '', this)" class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/[0.04] hover:bg-white/[0.1] border border-white/[0.1] text-[10.5px] text-slate-300 cursor-pointer transition">${_GUIDE_COPY_SVG}</button>`;
    if (m.role === 'user') {
      return `
        <div class="flex justify-end">
          <div class="max-w-[78%] px-3.5 py-2.5 rounded-2xl rounded-br-sm bg-[#1b2230] border border-white/[0.08] space-y-1.5">
            <div class="text-xs text-slate-100 leading-relaxed">${_formatGuideMarkdown(m.content)}</div>
            <div class="flex items-center justify-end gap-2 pt-1 border-t border-white/[0.06]">
              ${timeStr ? `<span class="text-[10px] font-mono text-slate-400">${_escGuide(timeStr)}</span>` : ''}
              ${copyBtn}
            </div>
          </div>
        </div>`;
    }
    const sourcesHtml = (m.sources && m.sources.length)
      ? `<div class="flex items-center gap-1.5 flex-wrap"><span class="text-[10.5px] text-slate-500">Sources:</span>${m.sources.map(s => {
          const isArt = s.kind === 'article';
          return isArt
            ? `<button type="button" onclick="jumpToGuideSource('${_escGuide(s.id)}')" class="px-2 py-0.5 rounded bg-sky-500/10 border border-sky-500/25 text-sky-300 text-[10.5px] hover:bg-sky-500/20 cursor-pointer">${_escGuide(s.title)}</button>`
            : `<span class="px-2 py-0.5 rounded bg-white/[0.04] border border-white/[0.08] text-slate-400 text-[10.5px]">${_escGuide(s.title)}</span>`;
        }).join('')}</div>`
      : '<span></span>';
    return `
      <div class="flex justify-start">
        <div class="max-w-[86%] p-3.5 rounded-2xl rounded-bl-sm bg-[#0d1219] border border-white/[0.08] space-y-2.5">
          <div class="flex items-center justify-between gap-3">
            <div class="text-[11px] text-emerald-400 font-semibold">NexusDesk Guide${m.agent_used ? ` • powered by @${_escGuide(m.agent_used)}` : ''}</div>
            ${timeStr ? `<span class="text-[10px] font-mono text-slate-500 shrink-0">${_escGuide(timeStr)}</span>` : ''}
          </div>
          <div class="text-xs text-slate-200 leading-relaxed">${_formatGuideMarkdown(m.content)}</div>
          <div class="pt-2 border-t border-white/[0.06] flex items-center justify-between flex-wrap gap-2">
            ${sourcesHtml}
            ${copyBtn}
          </div>
        </div>
      </div>
    `;
  }).join('');

  box.innerHTML = starterHtml + msgsHtml;
  box.scrollTop = box.scrollHeight;
}

function jumpToGuideSource(articleId) {
  _guideCategory = 'all';
  _guideSelectedId = articleId;
  renderGuideCategories();
  renderGuideListAndDetail();
  switchGuideView('guide');
}

function askGuidePrompt(text) {
  switchGuideView('chat');
  const inp = document.getElementById('help-chat-input');
  if (inp) inp.value = text || '';
  sendHelpChatMessage();
}

function clearHelpChat() {
  _saveHelpHistory([]);
  renderHelpChatHistory();
}

async function sendHelpChatMessage() {
  if (_helpChatBusy) return;
  const inp = document.getElementById('help-chat-input');
  const btn = document.getElementById('help-chat-send-btn');
  const box = document.getElementById('help-chat-messages');
  const msg = (inp ? inp.value : '').trim();
  if (!msg) return;

  _helpChatBusy = true;
  if (inp) inp.value = '';
  if (btn) { btn.disabled = true; btn.textContent = 'Thinking...'; }

  const hist = _getHelpHistory();
  hist.push({ role: 'user', content: msg, ts: Date.now() });
  _saveHelpHistory(hist);
  renderHelpChatHistory();

  if (box) {
    const waitEl = document.createElement('div');
    waitEl.id = 'help-chat-thinking';
    waitEl.className = 'text-xs text-emerald-400/90 px-2 py-1 font-mono';
    waitEl.textContent = 'NexusDesk Guide is thinking...';
    box.appendChild(waitEl);
    box.scrollTop = box.scrollHeight;
  }

  try {
    const res = await fetch('/api/help/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: msg,
        history: hist.slice(-6).map(m => ({ role: String(m.role || 'user'), content: String(m.content || '') })),
        agent_id: _helpSelectedAgent || undefined,
        include_diagnostics: _helpIncludeDiag
      })
    });
    const data = await res.json();
    if (!res.ok) {
      const errDetail = typeof data.detail === 'string'
        ? data.detail
        : (Array.isArray(data.detail) ? data.detail.map(d => d.msg || JSON.stringify(d)).join('; ') : `HTTP ${res.status}`);
      throw new Error(errDetail || `HTTP ${res.status}`);
    }
    hist.push({
      role: 'assistant',
      content: data.reply || 'No response returned.',
      agent_used: data.agent_used || '',
      sources: data.sources || [],
      ts: Date.now()
    });
    _saveHelpHistory(hist);
  } catch (e) {
    hist.push({
      role: 'assistant',
      content: `**Error:** ${e.message || 'Unable to reach Help Assistant.'}`,
      agent_used: '',
      sources: [],
      ts: Date.now()
    });
    _saveHelpHistory(hist);
  } finally {
    _helpChatBusy = false;
    if (btn) { btn.disabled = false; btn.textContent = 'Send ↑'; }
    renderHelpChatHistory();
  }
}

document.addEventListener('DOMContentLoaded', () => {
  initGuideTab();
});
