    // --- Agent Stations & Autonomous State Machine ---
    // Realistic positioning inside the architectural office floor
    // Populated dynamically from backend fleet API
    let agents = [];

    // --- Responsive Collapsible Sidebar Logic ---
    let isSidebarCollapsed = false;

    function initSidebar() {
      const saved = localStorage.getItem('nexusdesk_sidebar_collapsed');
      if (saved === 'true') {
        setSidebarCollapsed(true, false);
      } else if (saved === 'false') {
        setSidebarCollapsed(false, false);
      } else {
        // BL-UI-50: Auto-collapse to mini-rail (60px) on tablet viewports (768px - 1100px) by default
        const isTablet = window.innerWidth >= 768 && window.innerWidth <= 1100;
        setSidebarCollapsed(isTablet, false);
      }
    }

    function toggleSidebarCollapse() {
      setSidebarCollapsed(!isSidebarCollapsed, true);
    }

    function setSidebarCollapsed(collapsed, save = true) {
      isSidebarCollapsed = collapsed;
      if (save) localStorage.setItem('nexusdesk_sidebar_collapsed', collapsed ? 'true' : 'false');

      const sidebar = document.getElementById('main-sidebar');
      const toggleBtn = document.getElementById('btn-toggle-sidebar');
      const chevron = document.getElementById('sidebar-toggle-chevron');
      const bottomToggleText = document.getElementById('sidebar-bottom-toggle-text');
      const bottomToggleIcon = document.getElementById('sidebar-bottom-toggle-icon');
      const labels = document.querySelectorAll('.sidebar-label');
      const headers = document.querySelectorAll('.sidebar-group-header');

      if (!sidebar) return;

      if (collapsed) {
        sidebar.classList.remove('w-[224px]', 'w-60', 'w-64');
        sidebar.classList.add('w-[60px]', 'is-collapsed');
        labels.forEach(el => el.classList.add('hidden'));
        headers.forEach(el => el.classList.add('hidden'));
        if (chevron) chevron.innerText = '▶';
        if (bottomToggleText) bottomToggleText.classList.add('hidden');
        if (bottomToggleIcon) bottomToggleIcon.innerText = '▶';
      } else {
        sidebar.classList.remove('w-[60px]', 'w-[68px]', 'w-[72px]', 'w-60', 'w-64', 'is-collapsed');
        sidebar.classList.add('w-[224px]');
        labels.forEach(el => el.classList.remove('hidden'));
        headers.forEach(el => el.classList.remove('hidden'));
        if (chevron) chevron.innerText = '◀';
        if (bottomToggleText) bottomToggleText.classList.remove('hidden');
        if (bottomToggleIcon) bottomToggleIcon.innerText = '◀';
      }
    }

    function toggleMobileSidebar(open) {
      const sidebar = document.getElementById('main-sidebar');
      const backdrop = document.getElementById('sidebar-backdrop');
      if (!sidebar || !backdrop) return;
      if (open) {
        sidebar.classList.remove('-translate-x-full');
        sidebar.classList.add('translate-x-0');
        backdrop.classList.remove('hidden');
      } else {
        sidebar.classList.add('-translate-x-full');
        sidebar.classList.remove('translate-x-0');
        backdrop.classList.add('hidden');
      }
    }

    function closeMobileSidebarIfMobile() {
      if (window.innerWidth < 768) {
        toggleMobileSidebar(false);
      }
    }

    // --- Tab Switching with Breadcrumbs & Render Triggers ---
    function switchMainTab(tab) {
      let targetTab = tab;
      if (targetTab === 'tools') targetTab = 'tools-configured';
      if (targetTab === 'models') targetTab = 'models-failover';
      if (targetTab === 'modellib') targetTab = 'models-library';
      if (targetTab === 'models-agents' || targetTab === 'models-memory') targetTab = 'roster';
      if (targetTab === 'system-logs') targetTab = 'system-daemon';
      if (targetTab === 'settings') targetTab = 'system-profile';
      if (targetTab === 'automations') targetTab = 'workflows';
      activeTab = targetTab;

      const allTabs = [
        'floor', 'console', 'roster', 'memory',
        'tools-matrix', 'tools-configured', 'tools-catalog',
        'models-agents', 'models-failover', 'models-reasoning', 'models-memory', 'models-library',
        'chat-agents', 'crons', 'workflows', 'security', 'system-daemon', 'system-logs', 'system-dispatcher', 'system-storage', 'system-gateways', 'system-profile', 'self-evolving', 'guide'
      ];
      allTabs.forEach(t => {
        const el = document.getElementById(`tab-${t}`);
        if (el) el.classList.toggle('hidden', t !== targetTab);
      });

      // BL-UI-40, BL-UI-41, BL-UI-46, BL-UI-59: Console view vs Standard scrollable page views
      const contentWrapper = document.getElementById('content-wrapper');
      const mainEl = document.querySelector('main');
      const footerEl = document.getElementById('main-footer');
      if (targetTab === 'console' || targetTab === 'floor') {
        document.documentElement.classList.add('console-active-mode');
        document.body.classList.add('console-active-mode');
        if (contentWrapper) {
          contentWrapper.classList.add('overflow-hidden');
          contentWrapper.classList.remove('overflow-y-auto');
        }
        if (mainEl) {
          mainEl.classList.add('overflow-hidden', 'p-2', 'sm:p-3', 'pb-0', 'sm:pb-0');
          mainEl.classList.remove('p-3', 'sm:p-5', 'pb-16', 'sm:pb-20');
        }
        if (footerEl) {
          footerEl.classList.remove('hidden');
          footerEl.classList.add('console-docked-footer');
        }
        if (targetTab === 'floor' && typeof floorViewMode !== 'undefined' && floorViewMode === '3d_spatial') {
          if (window.Floor3D && typeof window.Floor3D.activate === 'function') {
            setTimeout(() => { window.Floor3D.activate(); window.Floor3D.resize(); }, 25);
          }
        }
      } else {
        document.documentElement.classList.remove('console-active-mode');
        document.body.classList.remove('console-active-mode');
        if (contentWrapper) {
          contentWrapper.classList.remove('overflow-hidden');
          contentWrapper.classList.add('overflow-y-auto');
        }
        if (mainEl) {
          mainEl.classList.remove('overflow-hidden', 'pb-0', 'sm:pb-0');
          mainEl.classList.add('p-3', 'sm:p-5', 'pb-16', 'sm:pb-20');
        }
        if (footerEl) {
          footerEl.classList.remove('hidden', 'console-docked-footer');
        }
      }

      // Reset window scroll to top on tab switch so no section title is occluded
      window.scrollTo({ top: 0, behavior: 'instant' });

      // Update active state on sidebar navigation buttons (9 calm destinations, Direction A + B frosted active pill)
      const modelsGroupTabs = new Set(['models-failover', 'models-reasoning', 'system-dispatcher', 'models-library']);
      const knowledgeToolsTabs = new Set(['memory', 'tools-configured', 'tools-catalog', 'tools-matrix']);
      const settingsGroupTabs = new Set(['system-profile', 'security', 'system-gateways', 'system-storage', 'system-daemon', 'system-logs']);
      const automationsGroupTabs = new Set(['workflows', 'crons']);

      document.querySelectorAll('.sidebar-nav-btn').forEach(btn => {
        const bTab = btn.dataset.tab;
        if (!bTab) return;
        const isParentActive = (
          bTab === targetTab ||
          (bTab === 'workflows' && automationsGroupTabs.has(targetTab)) ||
          (bTab === 'models-failover' && modelsGroupTabs.has(targetTab)) ||
          (bTab === 'memory' && knowledgeToolsTabs.has(targetTab)) ||
          (bTab === 'system-profile' && settingsGroupTabs.has(targetTab))
        );
        const iconEl = btn.querySelector('.sidebar-nav-icon');
        if (isParentActive) {
          btn.className = 'sidebar-nav-btn group w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition font-medium text-[13px] text-left relative bg-white/[0.07] text-slate-100 border border-white/[0.08] cursor-pointer';
          if (iconEl) iconEl.className = 'w-[18px] h-[18px] shrink-0 text-emerald-400 sidebar-nav-icon';
          const ind = btn.querySelector('.sidebar-active-indicator');
          if (ind) ind.classList.remove('hidden');
        } else {
          btn.className = 'sidebar-nav-btn group w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition font-medium text-[13px] text-left relative text-slate-400 hover:text-slate-100 hover:bg-white/[0.04] border border-transparent cursor-pointer';
          if (iconEl) iconEl.className = 'w-[18px] h-[18px] shrink-0 text-slate-400 group-hover:text-slate-200 sidebar-nav-icon';
          const ind = btn.querySelector('.sidebar-active-indicator');
          if (ind) ind.classList.add('hidden');
        }
      });

      // Update whisper-quiet header breadcrumb (Parent / Active View)
      const breadcrumbParents = {
        console: 'Workspace',
        floor: 'Workspace',
        'chat-agents': 'Workspace',
        workflows: 'Workspace',
        crons: 'Workspace',
        roster: 'Intelligence',
        'models-agents': 'Intelligence',
        'models-memory': 'Intelligence',
        'models-failover': 'Intelligence',
        'models-reasoning': 'Intelligence',
        'system-dispatcher': 'Intelligence',
        'models-library': 'Intelligence',
        memory: 'Intelligence',
        'tools-configured': 'Intelligence',
        'tools-catalog': 'Intelligence',
        'tools-matrix': 'Intelligence',
        'self-evolving': 'System',
        'system-profile': 'System',
        security: 'System',
        'system-gateways': 'System',
        'system-storage': 'System',
        'system-daemon': 'System',
        'system-logs': 'System',
        guide: 'NexusDesk'
      };
      const breadcrumbTitles = {
        console: 'War Rooms',
        floor: 'AgentFloor',
        'chat-agents': 'AI Teammates',
        workflows: 'Automations · Workflows',
        crons: 'Automations · Crons',
        roster: 'Agents',
        'models-agents': 'Agents',
        'models-memory': 'Agents',
        'models-failover': 'Models & Routing · Failover',
        'models-reasoning': 'Models & Routing · Reasoning',
        'system-dispatcher': 'Models & Routing · Dispatcher',
        'models-library': 'Models & Routing · Library',
        memory: 'Knowledge & Tools · Memory',
        'tools-configured': 'Knowledge & Tools · Active MCP',
        'tools-catalog': 'Knowledge & Tools · Catalog',
        'tools-matrix': 'Knowledge & Tools · Privileges',
        'self-evolving': 'Self-Evolving',
        'system-profile': 'Settings · Profile',
        security: 'Settings · Security & Keys',
        'system-gateways': 'Settings · Channels & Gateways',
        'system-storage': 'Settings · Storage & Retention',
        'system-daemon': 'Settings · Service & Logs',
        'system-logs': 'Settings · Service & Logs',
        guide: 'Help & Playbook'
      };

      const bParentEl = document.getElementById('header-breadcrumb-parent');
      if (bParentEl) bParentEl.innerText = breadcrumbParents[targetTab] || 'Workspace';

      const bTitleEl = document.getElementById('header-breadcrumb-title');
      if (bTitleEl) bTitleEl.innerText = breadcrumbTitles[targetTab] || targetTab;

      const bBadgeEl = document.getElementById('header-breadcrumb-badge');
      if (bBadgeEl) bBadgeEl.innerText = breadcrumbTitles[targetTab] || '';

      if (targetTab === 'console') renderConsoleAgentCards();
      if (targetTab === 'guide' && typeof renderGuideTab === 'function') renderGuideTab();
      if (targetTab === 'memory') loadMemoryExplorer(activeEditorAgent);
      if (targetTab.startsWith('tools-')) loadToolsAndMcpHub();
      if (targetTab.startsWith('models-')) loadModelsConfig();
      if (targetTab === 'chat-agents' && typeof loadChatAgentsHub === 'function') loadChatAgentsHub();
      if (targetTab === 'crons') loadCronsTable();
      if (targetTab === 'workflows') {
        loadWorkflowsDAG();
        if (typeof loadWorkflowRunsHistory === 'function') loadWorkflowRunsHistory();
      }
      if (targetTab === 'roster') {
        renderFleetRoster();
        if (typeof loadModelsConfig === 'function') loadModelsConfig();
        if (typeof loadAgentMemorySpecs === 'function') loadAgentMemorySpecs();
      }
      if (targetTab === 'security') syncSecuritySettingsTab();
      if (targetTab === 'system-gateways' && typeof loadGateways === 'function') loadGateways();
      if (targetTab === 'system-storage' && typeof loadSystemStorage === 'function') loadSystemStorage();
      if (targetTab === 'system-profile' && typeof loadUserProfileSettings === 'function') loadUserProfileSettings();
      if (targetTab === 'system-daemon') {
        refreshDaemonTelemetry();
        refreshDaemonLogs();
      }
      if (targetTab === 'self-evolving' && typeof fetchSelfEvolvingData === 'function') fetchSelfEvolvingData();
    }

    window.nexusOperatorName = window.nexusOperatorName || 'User';
    window.nexusUserTzOffset = (typeof window.nexusUserTzOffset === 'number')
      ? window.nexusUserTzOffset
      : (parseFloat(localStorage.getItem('nexusdesk_user_tz_offset')) || 7.0);
    window.nexusUserTzLabel = window.nexusUserTzLabel || localStorage.getItem('nexusdesk_user_tz_name') || 'GMT+7';

    window.formatNexusDateTime = function(unixSec, includeSeconds = true) {
      if (!unixSec) return '';
      const tzOffset = (typeof window.nexusUserTzOffset === 'number')
        ? window.nexusUserTzOffset
        : (parseFloat(localStorage.getItem('nexusdesk_user_tz_offset')) || 7.0);
      const d = new Date((Number(unixSec) + tzOffset * 3600) * 1000);
      const pad = (n) => String(n).padStart(2, '0');
      const datePart = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
      const timePart = includeSeconds
        ? `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
        : `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
      return `${datePart} ${timePart}`;
    };

    window.loadUserProfileSettings = async function() {
      try {
        const res = await fetch('/api/system/profile');
        if (res.ok) {
          const data = await res.json();
          const name = (data.display_name || 'User').trim();
          const tzOffset = (data.tz_offset !== undefined && !isNaN(parseFloat(data.tz_offset))) ? parseFloat(data.tz_offset) : 7.0;
          const tzLabel = (data.tz_label || `GMT${tzOffset >= 0 ? '+' : ''}${tzOffset}`).trim();

          window.nexusOperatorName = name;
          window.nexusUserTzOffset = tzOffset;
          window.nexusUserTzLabel = tzLabel;
          localStorage.setItem('nexusdesk_user_tz_offset', String(tzOffset));
          localStorage.setItem('nexusdesk_user_tz_name', tzLabel);

          const inp = document.getElementById('sys-profile-display-name');
          if (inp) inp.value = name;
          const tzSel = document.getElementById('sys-profile-timezone');
          if (tzSel) {
            for (let i = 0; i < tzSel.options.length; i++) {
              const [val] = tzSel.options[i].value.split('|');
              if (parseFloat(val) === tzOffset) {
                tzSel.selectedIndex = i;
                break;
              }
            }
          }
          if (typeof updateLiveClocks === 'function') updateLiveClocks();
          if (typeof updateUserProfilePreview === 'function') updateUserProfilePreview();
        }
      } catch (_) {}
    };

    window.updateUserProfilePreview = function() {
      const inp = document.getElementById('sys-profile-display-name');
      const tzSel = document.getElementById('sys-profile-timezone');
      const val = (inp ? inp.value.trim() : '') || window.nexusOperatorName || 'User';
      let tzOffset = window.nexusUserTzOffset || 7.0;
      let tzLabel = window.nexusUserTzLabel || 'GMT+7';
      if (tzSel && tzSel.value) {
        const [offStr, lblStr] = tzSel.value.split('|');
        tzOffset = parseFloat(offStr);
        tzLabel = lblStr || tzLabel;
      }
      const bEl = document.getElementById('sys-profile-preview-bubble');
      const mEl = document.getElementById('sys-profile-preview-mention');
      const tEl = document.getElementById('sys-profile-preview-time');
      if (bEl) bEl.innerText = `👤 ${val}`;
      if (mEl) mEl.innerText = `👤 @${val}`;
      if (tEl) {
        const nowSec = Math.floor(Date.now() / 1000);
        const d = new Date((nowSec + tzOffset * 3600) * 1000);
        const pad = (n) => String(n).padStart(2, '0');
        tEl.innerText = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} (${tzLabel})`;
      }
    };

    window.saveUserProfileSettings = async function() {
      const inp = document.getElementById('sys-profile-display-name');
      const tzSel = document.getElementById('sys-profile-timezone');
      const btn = document.getElementById('btn-save-user-profile');
      const name = (inp ? inp.value.trim() : '') || 'User';
      let tzOffset = window.nexusUserTzOffset || 7.0;
      let tzLabel = window.nexusUserTzLabel || 'GMT+7';
      if (tzSel && tzSel.value) {
        const [offStr, lblStr] = tzSel.value.split('|');
        tzOffset = parseFloat(offStr);
        tzLabel = lblStr || `GMT${tzOffset >= 0 ? '+' : ''}${tzOffset}`;
      }
      if (btn) btn.disabled = true;
      try {
        const res = await fetch('/api/system/profile', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ display_name: name, tz_offset: tzOffset, tz_label: tzLabel })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
        window.nexusOperatorName = data.display_name || name;
        window.nexusUserTzOffset = (data.tz_offset !== undefined) ? parseFloat(data.tz_offset) : tzOffset;
        window.nexusUserTzLabel = data.tz_label || tzLabel;
        localStorage.setItem('nexusdesk_user_tz_offset', String(window.nexusUserTzOffset));
        localStorage.setItem('nexusdesk_user_tz_name', window.nexusUserTzLabel);
        updateUserProfilePreview();
        if (typeof updateLiveClocks === 'function') updateLiveClocks();
        if (typeof loadCronsTable === 'function') loadCronsTable();
        if (typeof showToast === 'function') showToast(`Profile saved: ${window.nexusOperatorName} (${window.nexusUserTzLabel})`, 'success');
      } catch (e) {
        if (typeof showToast === 'function') showToast(`Failed to save profile: ${e.message}`, 'error');
      } finally {
        if (btn) btn.disabled = false;
      }
    };

    document.addEventListener('DOMContentLoaded', () => {
      loadUserProfileSettings();
    });

    function scrollToToolsSection(sec) {
      setTimeout(() => {
        let el = null;
        if (sec === 'matrix') el = document.getElementById('tools-section-matrix');
        else if (sec === 'configured') el = document.getElementById('tools-section-configured');
        else if (sec === 'catalog') el = document.getElementById('tools-section-catalog');
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 50);
    }

    function scrollToModelSection(sec) {
      setTimeout(() => {
        let el = null;
        if (sec === 'agents') el = document.getElementById('models-section-agents');
        else if (sec === 'failover') el = document.getElementById('models-section-failover');
        else if (sec === 'reasoning') el = document.getElementById('global-reasoning-select');
        else if (sec === 'memory') el = document.getElementById('model-specs-section');
        else if (sec === 'library') el = document.getElementById('model-library-grid');
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 50);
    }

    // --- Sidebar Collapsible Group Manager with localStorage Persistence ---
    function toggleSidebarGroup(groupId) {
      const itemsEl = document.getElementById(`group-items-${groupId}`);
      const chevronEl = document.getElementById(`chevron-${groupId}`);
      if (!itemsEl) return;

      const isCurrentlyHidden = itemsEl.classList.contains('hidden');
      if (isCurrentlyHidden) {
        itemsEl.classList.remove('hidden');
        if (chevronEl) chevronEl.innerText = '▾';
        localStorage.setItem(`nexusdesk_grp_${groupId}`, 'open');
      } else {
        itemsEl.classList.add('hidden');
        if (chevronEl) chevronEl.innerText = '▸';
        localStorage.setItem(`nexusdesk_grp_${groupId}`, 'collapsed');
      }
    }

    function initSidebarGroups() {
      const groups = ['workspace', 'fleet', 'platform'];
      groups.forEach(g => {
        const saved = localStorage.getItem(`nexusdesk_grp_${g}`);
        if (saved === 'collapsed') {
          const itemsEl = document.getElementById(`group-items-${g}`);
          const chevronEl = document.getElementById(`chevron-${g}`);
          if (itemsEl) itemsEl.classList.add('hidden');
          if (chevronEl) chevronEl.innerText = '▸';
        }
      });
    }

    // =========================================================================
    // SYSTEM DAEMON TELEMETRY & RESTART CONTROLLER (BL-SYS-06)
    // =========================================================================
    async function refreshDaemonTelemetry() {
      try {
        const res = await fetch('/api/system/daemon/status');
        if (!res.ok) return;
        const data = await res.json();
        
        const badge = document.getElementById('daemon-badge-status');
        const pidEl = document.getElementById('daemon-info-pid');
        const memEl = document.getElementById('daemon-info-mem');
        const startEl = document.getElementById('daemon-info-started');
        const dot = document.getElementById('daemon-active-dot');

        // BL-SYS-20: Top Header Quick Daemon Telemetry Pill
        const headerDot = document.getElementById('header-daemon-dot');
        const headerStatus = document.getElementById('header-daemon-status');
        if (headerDot && headerStatus) {
          if (data.active) {
            headerDot.className = 'w-2 h-2 rounded-full bg-emerald-400';
            headerStatus.className = 'font-medium text-slate-400';
            headerStatus.innerText = 'All systems nominal';
          } else {
            headerDot.className = 'w-2 h-2 rounded-full bg-rose-500';
            headerStatus.className = 'font-medium text-rose-400';
            headerStatus.innerText = `Service ${(data.status || 'stopped').toLowerCase()}`;
          }
        }

        if (badge) {
          if (data.active) {
            badge.className = 'px-2.5 py-1 rounded bg-emerald-950/80 border border-emerald-800/80 text-[10px] text-emerald-300 font-mono font-semibold uppercase';
            badge.innerText = `STATUS: ACTIVE (${(data.status || 'running').toUpperCase()})`;
          } else {
            badge.className = 'px-2.5 py-1 rounded bg-rose-950/80 border border-rose-800/80 text-[10px] text-rose-300 font-mono font-semibold uppercase';
            badge.innerText = `STATUS: INACTIVE (${(data.status || 'stopped').toUpperCase()})`;
          }
        }
        if (dot) {
          if (data.active) {
            dot.innerHTML = '<span class="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span> ACTIVE';
            dot.className = 'flex items-center gap-1 text-[10px] text-emerald-400 font-mono';
          } else {
            dot.innerHTML = '<span class="w-2 h-2 rounded-full bg-rose-400"></span> INACTIVE';
            dot.className = 'flex items-center gap-1 text-[10px] text-rose-400 font-mono';
          }
        }
        if (pidEl && data.pid) pidEl.innerText = data.pid;
        if (memEl && data.memory_mb) memEl.innerText = `${data.memory_mb} MB`;
        if (startEl && data.started_at) startEl.innerText = data.started_at;
        const hpEl = document.getElementById('daemon-info-hostport');
        const activeHosts = Array.isArray(data.hosts) && data.hosts.length ? data.hosts : [data.host || '127.0.0.1'];
        if (hpEl && data.port) hpEl.innerText = activeHosts.map(h => `${h}:${data.port}`).join(', ');
        if (!window.__daemonNetDirty) {
          const portIn = document.getElementById('daemon-port-input');
          if (portIn && data.port && document.activeElement !== portIn) portIn.value = data.port;
          const checklist = document.getElementById('daemon-hosts-checklist');
          if (checklist && Array.isArray(data.available_interfaces)) {
            const activeSet = new Set(activeHosts);
            checklist.innerHTML = data.available_interfaces.map(item => {
              const locked = !!item.locked;
              const checked = locked || activeSet.has(item.ip);
              const safeIp = String(item.ip).replace(/"/g, '&quot;');
              const safeLabel = String(item.label || item.iface || '').replace(/</g, '&lt;');
              return `
                <label class="flex items-center gap-3 px-3.5 py-2.5 rounded-xl bg-[#090b0f] border border-white/[0.08] ${locked ? 'opacity-90 cursor-not-allowed' : 'hover:border-white/20 cursor-pointer'} text-xs text-slate-200 transition">
                  <input type="checkbox" class="daemon-host-cb accent-emerald-500 shrink-0" value="${safeIp}" ${checked ? 'checked' : ''} ${locked ? 'disabled' : ''} onchange="window.__daemonNetDirty = true" />
                  <div class="flex flex-col min-w-0">
                    <span class="font-mono text-xs font-medium text-white whitespace-nowrap">${safeIp}</span>
                    <span class="text-[11px] ${locked ? 'text-emerald-400' : 'text-slate-400'} truncate">${safeLabel}</span>
                  </div>
                </label>
              `;
            }).join('');
          }
        }
      } catch (e) {
        console.warn('Failed to fetch daemon telemetry:', e);
      }
    }

    async function refreshDaemonLogs() {
      const logsEl = document.getElementById('daemon-systemd-logs');
      if (!logsEl) return;
      logsEl.innerText = 'Refreshing logs...';
      try {
        const res = await fetch('/api/system/daemon/logs?lines=50');
        const data = await res.json();
        logsEl.innerText = data.logs || 'No recent logs.';
        logsEl.scrollTop = logsEl.scrollHeight;
      } catch (e) {
        logsEl.innerText = 'Failed to load logs: ' + e;
      }
    }

    async function confirmRestartNexusDesk() {
      const btn = document.getElementById('btn-trigger-restart');
      if (btn && btn.dataset.confirmPending !== '1') {
        btn.dataset.confirmPending = '1';
        btn.innerHTML = '<span>Confirm Restart?</span>';
        setTimeout(() => {
          if (btn && btn.dataset.confirmPending === '1') {
            btn.dataset.confirmPending = '';
            btn.innerHTML = '<span>🔄 Restart NexusDesk</span>';
          }
        }, 4000);
        return;
      }
      if (btn) {
        btn.dataset.confirmPending = '';
        btn.disabled = true;
        btn.innerHTML = '<span>⏳ Reloading Daemon...</span>';
        btn.className = 'px-3.5 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5 bg-slate-800 text-slate-400 font-mono cursor-not-allowed';
      }

      try {
        const res = await fetch('/api/system/restart', { method: 'POST' });
        const data = await res.json();
        
        // Render reload banner
        showRestartReconnectingOverlay();
      } catch (e) {
        // Even if fetch aborts because server dies immediately, that's expected on reload!
        showRestartReconnectingOverlay();
      }
    }

    function showRestartReconnectingOverlay() {
      // Create or show modal overlay
      let overlay = document.getElementById('daemon-restart-overlay');
      if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'daemon-restart-overlay';
        overlay.className = 'fixed inset-0 bg-black/90 backdrop-blur-md z-[9999] flex flex-col items-center justify-center p-6 text-center font-mono space-y-4';
        overlay.innerHTML = `
          <div class="w-14 h-14 rounded-2xl bg-rose-950/80 border border-rose-600 flex items-center justify-center text-2xl animate-spin text-rose-400">
            ⚙️
          </div>
          <div class="space-y-1.5 max-w-sm">
            <h3 class="text-sm font-bold text-white font-pixel">RELOADING NEXUSDESK DAEMON</h3>
            <p class="text-xs text-slate-400 leading-relaxed">Service restart in progress (<code>sudo systemctl restart nexusdesk</code>). Waiting for FastAPI healthcheck...</p>
          </div>
          <div id="restart-countdown-box" class="px-3 py-1 rounded-full bg-slate-900 border border-slate-700 text-cyan-300 text-xs font-bold">
            Reconnecting in <span id="restart-timer-val">3</span>s...
          </div>
        `;
        document.body.appendChild(overlay);
      } else {
        overlay.classList.remove('hidden');
      }

      let countdown = 3;
      const timerEl = document.getElementById('restart-timer-val');
      const interval = setInterval(async () => {
        countdown--;
        if (timerEl) timerEl.innerText = countdown > 0 ? countdown : '0';
        if (countdown <= 0) {
          // Poll /api/system until it responds
          try {
            const check = await fetch('/api/system', { cache: 'no-store' });
            if (check.ok) {
              clearInterval(interval);
              if (timerEl) timerEl.innerText = 'Connected!';
              setTimeout(() => {
                window.location.reload();
              }, 400);
            }
          } catch (err) {
            // Wait for next cycle
          }
        }
      }, 1000);
    }

    // Auto-hook telemetry and logs polling when system tabs open
    let lastTabActive = '';
    window.addEventListener('DOMContentLoaded', () => {
      const observer = new MutationObserver(() => {
        const daemonTab = document.getElementById('tab-system-daemon');
        if (daemonTab && !daemonTab.classList.contains('hidden')) {
          refreshDaemonTelemetry();
          if (!window.__proxyTabLoaded) { window.__proxyTabLoaded = true; if (typeof loadSystemProxySettings === 'function') loadSystemProxySettings(); }
        } else { window.__proxyTabLoaded = false; }
        const logsTab = document.getElementById('tab-system-logs');
        if (logsTab && !logsTab.classList.contains('hidden')) {
          refreshDaemonLogs();
        }
        const dispTab = document.getElementById('tab-system-dispatcher');
        if (dispTab && !dispTab.classList.contains('hidden')) {
          // Only fetch settings once upon entering the tab to avoid overwriting user dropdown interactions
          if (lastTabActive !== 'system-dispatcher') {
            lastTabActive = 'system-dispatcher';
            if (typeof loadWarRoomDispatcherSettings === 'function') {
              loadWarRoomDispatcherSettings();
            }
          }
        } else if (lastTabActive === 'system-dispatcher') {
          lastTabActive = '';
        }
        // BL-SYS-01 / BL-SYS-57: load once per entry (same guard pattern as dispatcher)
        const storTab = document.getElementById('tab-system-storage');
        if (storTab && !storTab.classList.contains('hidden')) {
          if (!window.__storageTabLoaded) { window.__storageTabLoaded = true; if (typeof loadSystemStorage === 'function') loadSystemStorage(); }
        } else { window.__storageTabLoaded = false; }
        const gwTab = document.getElementById('tab-system-gateways');
        if (gwTab && !gwTab.classList.contains('hidden')) {
          if (!window.__gatewaysTabLoaded) { window.__gatewaysTabLoaded = true; if (typeof loadGateways === 'function') loadGateways(); }
        } else { window.__gatewaysTabLoaded = false; }
      });
      const mainEl = document.querySelector('main');
      if (mainEl) observer.observe(mainEl, { attributes: true, subtree: true, attributeFilter: ['class'] });

      // Popout fullscreen mode for AgentFloor (/?popout=floor#floor)
      try {
        const params = new URLSearchParams(window.location.search);
        if (params.get('popout') === 'floor') {
          document.body.classList.add('floor-popout-mode');
          const sb = document.getElementById('main-sidebar');
          const hdr = document.querySelector('header');
          const ftr = document.getElementById('main-footer');
          const popBtn = document.getElementById('btn-floor-popout');
          if (sb) sb.classList.add('hidden');
          if (hdr) hdr.classList.add('hidden');
          if (ftr) ftr.classList.add('hidden');
          if (popBtn) popBtn.classList.add('hidden');
          if (typeof switchMainTab === 'function') switchMainTab('floor');
        }
      } catch (e) {}
    });

    async function saveDaemonNetworkSettings() {
      const portEl = document.getElementById('daemon-port-input');
      const msgEl = document.getElementById('daemon-network-msg');
      const btnEl = document.getElementById('btn-save-daemon-network');
      const port = parseInt(portEl ? portEl.value : '9200', 10);
      const checkedHosts = Array.from(document.querySelectorAll('.daemon-host-cb:checked')).map(cb => cb.value);
      if (!checkedHosts.includes('0.0.0.0') && !checkedHosts.includes('127.0.0.1')) {
        checkedHosts.unshift('127.0.0.1');
      }
      if (isNaN(port) || port < 1024 || port > 65535) {
        if (msgEl) { msgEl.innerText = 'Port must be 1024–65535'; msgEl.className = 'text-[11px] font-mono text-rose-400'; }
        return;
      }
      if (btnEl) {
        btnEl.disabled = true;
        btnEl.innerText = 'Saving...';
      }
      try {
        const res = await fetch('/api/system/daemon/network', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ port, hosts: checkedHosts })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || 'Failed to save network settings');
        window.__daemonNetDirty = false;
        if (msgEl) { msgEl.innerText = `Saved (${checkedHosts.join(', ')}:${port}) — restarting...`; msgEl.className = 'text-[11px] font-mono text-emerald-400'; }
        if (btnEl) btnEl.innerText = 'Restarting...';
        try { await fetch('/api/system/restart', { method: 'POST' }); } catch (_) {}
        showRestartReconnectingOverlay();
        setTimeout(() => {
          const nextUrl = `${window.location.protocol}//${window.location.hostname}:${port}/#system-daemon`;
          window.location.href = nextUrl;
        }, 3800);
      } catch (e) {
        if (btnEl) {
          btnEl.disabled = false;
          btnEl.innerText = 'Save & Restart';
        }
        if (msgEl) { msgEl.innerText = e.message || 'Save failed'; msgEl.className = 'text-[11px] font-mono text-rose-400'; }
      }
    }

    window.refreshDaemonTelemetry = refreshDaemonTelemetry;
    window.refreshDaemonLogs = refreshDaemonLogs;
    window.confirmRestartNexusDesk = confirmRestartNexusDesk;
    window.saveDaemonNetworkSettings = saveDaemonNetworkSettings;

    // =========================================================================
    // OBSIDIAN COMMAND PALETTE (⌘K / Ctrl+K)
    // =========================================================================
    const NEXUS_CMDK_ITEMS = [
      { label: 'War Rooms & Chat', group: 'Workspace', run: () => switchMainTab('console') },
      { label: 'AgentFloor', group: 'Workspace', run: () => switchMainTab('floor') },
      { label: 'AI Teammates', group: 'Workspace', run: () => switchMainTab('chat-agents') },
      { label: 'Automations · Workflows (DAG)', group: 'Workspace', run: () => switchMainTab('workflows') },
      { label: 'Automations · Crons & Schedules', group: 'Workspace', run: () => switchMainTab('crons') },
      { label: 'Agents (Roster, Roles & Context)', group: 'Intelligence', run: () => switchMainTab('roster') },
      { label: 'Models & Routing · Failover Chain', group: 'Intelligence', run: () => switchMainTab('models-failover') },
      { label: 'Models & Routing · Reasoning Budgets', group: 'Intelligence', run: () => switchMainTab('models-reasoning') },
      { label: 'Models & Routing · Dispatcher Rules', group: 'Intelligence', run: () => switchMainTab('system-dispatcher') },
      { label: 'Models & Routing · Model Library', group: 'Intelligence', run: () => switchMainTab('models-library') },
      { label: 'Knowledge & Tools · Memory & Skills', group: 'Intelligence', run: () => switchMainTab('memory') },
      { label: 'Knowledge & Tools · Active MCP Servers', group: 'Intelligence', run: () => switchMainTab('tools-configured') },
      { label: 'Knowledge & Tools · MCP Catalog', group: 'Intelligence', run: () => switchMainTab('tools-catalog') },
      { label: 'Knowledge & Tools · Privilege Matrix', group: 'Intelligence', run: () => switchMainTab('tools-matrix') },
      { label: 'Self-Evolving Hub', group: 'System', run: () => switchMainTab('self-evolving') },
      { label: 'Settings · Profile', group: 'System', run: () => switchMainTab('system-profile') },
      { label: 'Settings · Security & Keys', group: 'System', run: () => switchMainTab('security') },
      { label: 'Settings · Channels & Gateways', group: 'System', run: () => switchMainTab('system-gateways') },
      { label: 'Settings · Storage & Retention', group: 'System', run: () => switchMainTab('system-storage') },
      { label: 'Settings · Service & Logs', group: 'System', run: () => switchMainTab('system-daemon') },
      { label: 'Deploy Native Agent', group: 'Action', run: () => { if (typeof openSpawnNativeAgentModal === 'function') openSpawnNativeAgentModal(); } },
      { label: 'Add Custom MCP Server', group: 'Action', run: () => { if (typeof openMcpConfigModal === 'function') openMcpConfigModal(''); } },
      { label: 'Sync Active Fleet', group: 'Action', run: () => { if (typeof syncAllFleetState === 'function') syncAllFleetState(true); } },
      { label: 'Toggle Sidebar Rail', group: 'Action', run: () => toggleSidebarCollapse() },
      { label: 'Help & Playbook', group: 'System', run: () => switchMainTab('guide') },
    ];

    window._nexusCmdkFiltered = NEXUS_CMDK_ITEMS;

    function openNexusCommandPalette() {
      const modal = document.getElementById('nexus-cmdk-modal');
      const inp = document.getElementById('nexus-cmdk-input');
      if (!modal) return;
      modal.classList.remove('hidden');
      if (inp) { inp.value = ''; setTimeout(() => inp.focus(), 20); }
      renderNexusCommandPalette('');
    }

    function closeNexusCommandPalette() {
      const modal = document.getElementById('nexus-cmdk-modal');
      if (modal) modal.classList.add('hidden');
    }

    function runNexusCommandPaletteIndex(idx) {
      const item = (window._nexusCmdkFiltered || [])[idx];
      closeNexusCommandPalette();
      if (item && typeof item.run === 'function') item.run();
    }

    function renderNexusCommandPalette(query) {
      const listEl = document.getElementById('nexus-cmdk-list');
      if (!listEl) return;
      const q = String(query || '').trim().toLowerCase();
      const matches = q
        ? NEXUS_CMDK_ITEMS.filter(it => (it.label + ' ' + it.group).toLowerCase().includes(q))
        : NEXUS_CMDK_ITEMS;
      window._nexusCmdkFiltered = matches;
      if (!matches.length) {
        listEl.innerHTML = '<div class="px-3 py-6 text-center text-xs text-slate-500">No matching destinations</div>';
        return;
      }
      listEl.innerHTML = matches.slice(0, 14).map((it, i) => `
        <button type="button" onclick="runNexusCommandPaletteIndex(${i})" class="w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-left text-[13px] text-slate-200 hover:bg-white/[0.06] transition cursor-pointer">
          <span class="truncate">${it.label}</span>
          <span class="text-[10px] font-mono text-slate-500 shrink-0">${it.group}</span>
        </button>
      `).join('');
    }

    document.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const modal = document.getElementById('nexus-cmdk-modal');
        if (modal && !modal.classList.contains('hidden')) closeNexusCommandPalette();
        else openNexusCommandPalette();
      } else if (e.key === 'Escape') {
        closeNexusCommandPalette();
      } else if (e.key === 'Enter') {
        const modal = document.getElementById('nexus-cmdk-modal');
        if (modal && !modal.classList.contains('hidden') && document.activeElement?.id === 'nexus-cmdk-input') {
          e.preventDefault();
          runNexusCommandPaletteIndex(0);
        }
      }
    });

    window.openNexusCommandPalette = openNexusCommandPalette;
    window.closeNexusCommandPalette = closeNexusCommandPalette;
    window.renderNexusCommandPalette = renderNexusCommandPalette;
    window.runNexusCommandPaletteIndex = runNexusCommandPaletteIndex;


