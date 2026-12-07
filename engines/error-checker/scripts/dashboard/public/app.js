// master-qa-loop Live Visual QA Project Manager — Zero-dependency ESM Frontend

const HTML_ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
const escHtml = (v) => String(v ?? '').replace(/[&<>"'`]/g, (c) => HTML_ESC[c]);
const stripAnsi = (s) => String(s ?? '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
const safeHex = (v) => (typeof v === 'string' && /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v.trim()) ? v.trim() : null);
const $ = (id) => document.getElementById(id);

const PILLAR_LABELS = {
  features: 'Features',
  'real-world': 'Real-World',
  'state-pbt': 'State / PBT',
  'ui-adherence': 'UI Adherence',
};

const PLATFORM_LABELS = {
  macos: 'macOS Desktop',
  windows: 'Windows Desktop',
  ios: 'iOS / iPadOS',
  web: 'Web App',
  backend: 'Backend / API / CLI',
};

const RANK_STYLE = {
  1: { label: 'R1 Critical', cls: 'bg-rose-500/15 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 border-rose-500/30 dark:border-rose-400/30' },
  2: { label: 'R2 High', cls: 'bg-amber-500/15 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 border-amber-500/30 dark:border-amber-400/30' },
  3: { label: 'R3 UI', cls: 'bg-indigo-500/15 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border-indigo-500/30 dark:border-indigo-400/30' },
  4: { label: 'R4 Info', cls: 'bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700' },
};

const PM_STATUS_META = {
  unconfirmed: { label: 'Unconfirmed', cls: 'bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700' },
  open: { label: 'Open', cls: 'bg-rose-500/15 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 border border-rose-500/30' },
  planned: { label: 'Planned', cls: 'bg-cyan-500/15 dark:bg-cyan-500/20 text-cyan-700 dark:text-cyan-300 border border-cyan-500/30' },
  fixing: { label: 'Fixing', cls: 'bg-blue-500/15 dark:bg-blue-500/20 text-blue-700 dark:text-blue-300 border border-blue-500/30' },
  retesting: { label: 'Retesting', cls: 'bg-purple-500/15 dark:bg-purple-500/20 text-purple-700 dark:text-purple-300 border border-purple-500/30' },
  verified_fixed: { label: 'Checked Off ✓', cls: 'bg-emerald-500/15 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30' },
  parked: { label: 'Parked / Needs You', cls: 'bg-amber-500/15 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/30' },
  dismissed: { label: 'Dismissed', cls: 'bg-slate-200/70 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400 border border-slate-300 dark:border-slate-700' },
};

const TAB_ACTIVE_CLS = 'mqa-tab shrink-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs sm:text-[13px] font-semibold bg-indigo-600 text-white shadow-sm transition-colors';
const TAB_IDLE_CLS = 'mqa-tab shrink-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs sm:text-[13px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors';

const PILL_ACTIVE_CLS = 'px-3 py-1.5 rounded-full text-xs font-semibold bg-indigo-600 text-white shadow-sm transition-colors';
const PILL_IDLE_CLS = 'px-3 py-1.5 rounded-full text-xs font-medium bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-300/80 dark:hover:bg-slate-700 transition-colors';

const appState = {
  data: null,
  activeTab: 'checklist',
  filters: { status: 'all', pillar: 'all', rank: 'all', search: '' },
  matrixFilter: 'all',
  ledgerFilter: 'all',
  expandedCauses: new Set(),
  userToggledCauses: new Set(),
  prevStatusByCause: new Map(),
  justCheckedOff: new Set(),
  hasHydrated: false,
  drawerOpen: false,
  drawerContext: null,
};

// Detect when Tailwind Play CDN has compiled utility styles so offline fallback cleanly yields.
function probeTailwind() {
  const probe = $('tw-probe');
  if (!probe) return;
  const check = () => {
    const cs = window.getComputedStyle(probe);
    if (cs.display === 'none' && cs.width === '48px') {
      document.documentElement.classList.add('mqa-tw-ready');
      return true;
    }
    return false;
  };
  if (check()) return;
  let tries = 0;
  const timer = setInterval(() => {
    tries++;
    if (check() || tries > 30) clearInterval(timer);
  }, 100);
}

// Theme toggle (Dark default matching pm_ui.html, with full Light mode toggle)
function initThemeToggle() {
  const sun = $('theme-icon-sun');
  const moon = $('theme-icon-moon');
  const syncIcons = () => {
    const isDark = document.documentElement.classList.contains('dark');
    sun?.classList.toggle('hidden', !isDark);
    moon?.classList.toggle('hidden', isDark);
  };
  syncIcons();
  $('theme-toggle')?.addEventListener('click', () => {
    const nextDark = !document.documentElement.classList.contains('dark');
    document.documentElement.classList.toggle('dark', nextDark);
    try { localStorage.setItem('mqa-theme', nextDark ? 'dark' : 'light'); } catch {}
    syncIcons();
  });
}

// Toast notifications
function showToast(message, tone = 'emerald') {
  const stack = $('toast-stack');
  if (!stack) return;
  const toneCls = tone === 'emerald'
    ? 'bg-emerald-600 text-white border-emerald-400/50 shadow-emerald-950/30'
    : tone === 'blue'
      ? 'bg-indigo-600 text-white border-indigo-400/50 shadow-indigo-950/30'
      : 'bg-slate-900 text-slate-100 border-slate-700';
  const el = document.createElement('div');
  el.className = `pointer-events-auto flex items-center gap-2 px-3.5 py-2.5 rounded-xl border shadow-lg text-xs font-medium transition-opacity duration-300 ${toneCls}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 320);
  }, 4200);
}

// Clipboard helper with fallback
async function copyText(text, label = 'Copied command to clipboard') {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    showToast(label, 'blue');
  } catch {
    showToast('Copy failed — select command text manually', 'neutral');
  }
}

function syncTabBadges() {
  const badges = [
    { tab: 'checklist', el: $('tab-badge-checklist'), idle: 'bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300' },
    { tab: 'matrix', el: $('tab-badge-matrix'), idle: 'bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300' },
    { tab: 'ledger', el: $('tab-badge-ledger'), idle: 'bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300' },
    {
      tab: 'inbox',
      el: $('tab-badge-inbox'),
      idle: (appState.data?.kpis?.owner_inbox_count || 0) > 0
        ? 'bg-amber-500/20 text-amber-800 dark:text-amber-300'
        : 'bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300',
    },
  ];
  for (const b of badges) {
    if (!b.el) continue;
    const on = appState.activeTab === b.tab;
    b.el.className = `px-1.5 py-0.5 text-[11px] font-bold rounded-full tabular-nums ${on ? 'bg-white/20 text-white' : b.idle}`;
  }
}

// Tab switching (Matches pm_ui.html indigo pill tabs)
function setActiveTab(tabName) {
  appState.activeTab = tabName;
  document.querySelectorAll('.mqa-tab').forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
    btn.className = active ? TAB_ACTIVE_CLS : TAB_IDLE_CLS;
  });
  syncTabBadges();
  document.querySelectorAll('.mqa-panel').forEach((panel) => {
    panel.classList.toggle('hidden', panel.id !== `panel-${tabName}`);
  });
}

// Persistent Drawer Controller (single authoritative slide-over state — zero dual-handler desync)
function closeEvidenceDrawer() {
  const el = $('evidence-drawer');
  const backdrop = $('drawer-backdrop');
  appState.drawerOpen = false;
  backdrop?.classList.add('hidden');
  if (el) {
    el.classList.remove('translate-x-0', 'transform-none');
    el.classList.add('translate-x-full');
    el.setAttribute('aria-hidden', 'true');
  }
  const vid = $('mqa-drawer-video');
  if (vid && typeof vid.pause === 'function') {
    try { vid.pause(); } catch {}
  }
}

function initDrawer() {
  $('drawer-close')?.addEventListener('click', closeEvidenceDrawer);
  $('drawer-backdrop')?.addEventListener('click', closeEvidenceDrawer);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && appState.drawerOpen) closeEvidenceDrawer();
  });
}

function openEvidenceDrawer({ key, title, subtitle, items = [], uiDeviations = [] }) {
  const el = $('evidence-drawer');
  const backdrop = $('drawer-backdrop');
  appState.drawerOpen = true;
  appState.drawerContext = { key, title, subtitle, items, uiDeviations, activeIndex: 0 };

  $('drawer-title').textContent = title || 'Evidence Inspector';
  $('drawer-subtitle').textContent = subtitle || '';
  renderDrawerTabsAndBody();

  backdrop?.classList.remove('hidden');
  if (el) {
    el.classList.remove('translate-x-full');
    el.classList.add('translate-x-0');
    el.setAttribute('aria-hidden', 'false');
  }
}

function renderDrawerTabsAndBody() {
  const ctx = appState.drawerContext;
  if (!ctx) return;
  const tabsEl = $('drawer-tabs');
  const bodyEl = $('drawer-body');
  const allTabs = [];
  if (ctx.uiDeviations && ctx.uiDeviations.length > 0) {
    allTabs.push({ type: 'ui-deviations', label: `UI Deviations (${ctx.uiDeviations.length})` });
  }
  for (const item of ctx.items || []) {
    allTabs.push({ type: 'media', label: item.label || item.kind, item });
  }

  if (allTabs.length === 0) {
    tabsEl.innerHTML = '';
    bodyEl.innerHTML = `<div class="p-6 text-center text-slate-500 dark:text-slate-400">No media files attached to this item yet.</div>`;
    return;
  }

  const activeIdx = Math.min(ctx.activeIndex, allTabs.length - 1);
  ctx.activeIndex = activeIdx;

  tabsEl.innerHTML = allTabs.map((t, idx) => {
    const active = idx === activeIdx;
    const cls = active
      ? 'bg-indigo-600 text-white font-semibold shadow-sm'
      : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700';
    return `<button type="button" data-dtab="${idx}" class="px-2.5 py-1 rounded-lg text-[11px] truncate max-w-[200px] transition-colors ${cls}">${escHtml(t.label)}</button>`;
  }).join('');

  tabsEl.querySelectorAll('[data-dtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ctx.activeIndex = Number(btn.dataset.dtab);
      renderDrawerTabsAndBody();
    });
  });

  const currentTab = allTabs[activeIdx];
  if (currentTab.type === 'ui-deviations') {
    bodyEl.innerHTML = renderUiDeviationsInspector(ctx.uiDeviations);
    return;
  }
  renderMediaItemInDrawer(bodyEl, currentTab.item);
}

function renderUiDeviationsInspector(devs) {
  return `<div class="space-y-3">${devs.map((dv) => {
    const expHex = safeHex(dv.expected);
    const actHex = safeHex(dv.actual);
    const isColor = Boolean(expHex || actHex || String(dv.property || '').includes('colour') || String(dv.property || '').includes('color') || dv.property === 'fill');
    const diffNum = Number(dv.difference);
    const tolNum = Number(dv.tolerance);
    const barPct = Number.isFinite(diffNum) && Number.isFinite(tolNum) && tolNum > 0
      ? Math.min(100, Math.round((diffNum / (tolNum * 3)) * 100))
      : 100;

    return `
      <div class="glass-card rounded-2xl p-4 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="font-semibold text-slate-900 dark:text-white">
            <span class="font-mono">${escHtml(dv.element || 'element')}</span>
            <span class="text-slate-400">·</span>
            <span class="text-indigo-600 dark:text-indigo-300 font-mono">${escHtml(dv.property || 'style')}</span>
          </div>
          <span class="px-2 py-0.5 rounded-full text-[11px] font-mono bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700">how: ${escHtml(dv.how || 'style')}</span>
        </div>

        ${isColor ? `
          <div class="grid grid-cols-2 gap-3">
            <div class="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-900/90">
              <div class="h-12 mqa-alpha-grid relative">${expHex ? `<div class="absolute inset-0" style="background-color: ${expHex}"></div>` : ''}</div>
              <div class="p-2.5 text-[11px]">
                <div class="text-slate-400 uppercase tracking-wider font-semibold text-[10px]">Expected</div>
                <div class="font-mono font-bold text-slate-900 dark:text-white">${escHtml(dv.expected)}</div>
                ${dv.expected_token ? `<div class="text-slate-500 dark:text-slate-400 font-mono">${escHtml(dv.expected_token)}</div>` : ''}
              </div>
            </div>
            <div class="rounded-xl border border-rose-500/40 overflow-hidden bg-white dark:bg-slate-900/90">
              <div class="h-12 mqa-alpha-grid relative">${actHex ? `<div class="absolute inset-0" style="background-color: ${actHex}"></div>` : ''}</div>
              <div class="p-2.5 text-[11px]">
                <div class="text-rose-500 dark:text-rose-400 uppercase tracking-wider font-semibold text-[10px]">Measured</div>
                <div class="font-mono font-bold text-slate-900 dark:text-white">${escHtml(dv.actual)}</div>
                ${Number.isFinite(diffNum) ? `<div class="text-rose-600 dark:text-rose-300 font-mono font-semibold">ΔE ${escHtml(diffNum)} (tol ${escHtml(dv.tolerance ?? 0)})</div>` : ''}
              </div>
            </div>
          </div>
        ` : `
          <div class="grid grid-cols-3 gap-2.5 text-center">
            <div class="p-2.5 rounded-xl bg-slate-100/80 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800">
              <div class="text-[10px] uppercase tracking-wider text-slate-400">Expected</div>
              <div class="font-mono font-bold text-emerald-700 dark:text-emerald-300 mt-0.5">${escHtml(dv.expected)}${dv.expected_token ? ` (${escHtml(dv.expected_token)})` : ''}</div>
            </div>
            <div class="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/35">
              <div class="text-[10px] uppercase tracking-wider text-rose-500 dark:text-rose-300">Measured</div>
              <div class="font-mono font-bold text-rose-700 dark:text-rose-300 mt-0.5">${escHtml(dv.actual)}</div>
            </div>
            <div class="p-2.5 rounded-xl bg-slate-100/80 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800">
              <div class="text-[10px] uppercase tracking-wider text-slate-400">Delta / Tol</div>
              <div class="font-mono font-bold text-slate-800 dark:text-slate-200 mt-0.5">${Number.isFinite(diffNum) ? escHtml(diffNum) : 'exact'} / ${escHtml(dv.tolerance ?? '0')}</div>
            </div>
          </div>
        `}

        ${Number.isFinite(diffNum) && Number.isFinite(tolNum) ? `
          <div class="space-y-1">
            <div class="flex justify-between text-[10px] text-slate-500 dark:text-slate-400">
              <span>Deviation magnitude vs tolerance (${escHtml(tolNum)})</span>
              <span class="font-mono font-semibold text-rose-600 dark:text-rose-300">${escHtml(diffNum)}</span>
            </div>
            <div class="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
              <div class="h-full bg-rose-500 rounded-full" style="width: ${barPct}%"></div>
            </div>
          </div>
        ` : ''}
      </div>`;
  }).join('')}</div>`;
}

function renderMediaItemInDrawer(bodyEl, item) {
  const mediaUrl = `/api/media/${encodeURIComponent(item.token)}`;

  if (item.kind === 'video') {
    const anomalies = Array.isArray(item.anomalies) ? item.anomalies : [];
    const tel = item.meta?.telemetry;
    bodyEl.innerHTML = `
      <div class="space-y-3.5">
        <div class="rounded-xl overflow-hidden bg-black border border-slate-700 shadow-lg">
          <video id="mqa-drawer-video" controls preload="metadata" class="w-full max-h-[360px]" src="${mediaUrl}"></video>
        </div>
        ${anomalies.length ? `
          <div class="space-y-2">
            <div class="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Jump to Flagged Glitch Frame</div>
            <div class="flex flex-wrap gap-1.5">
              ${anomalies.map((a) => `
                <button type="button" data-jump-sec="${Number(a.peak_sec || 0)}" class="px-2.5 py-1 rounded-full text-xs font-mono font-semibold bg-rose-500/15 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 border border-rose-500/35 hover:bg-rose-500/30 transition-colors">
                  ▶ ${escHtml(a.type)} @ ${Number(a.peak_sec || 0).toFixed(2)}s
                </button>
              `).join('')}
            </div>
          </div>
        ` : ''}
        ${tel ? `
          <div class="grid grid-cols-2 sm:grid-cols-3 gap-2.5 p-3.5 rounded-xl bg-slate-100/80 dark:bg-slate-900/75 border border-slate-200 dark:border-slate-800 font-mono text-[11px] text-slate-800 dark:text-slate-200">
            <div><span class="text-slate-400">FPS:</span> ${escHtml(item.meta?.audit?.analysis_fps ?? '?')}</div>
            <div><span class="text-slate-400">Duration:</span> ${escHtml(item.meta?.audit?.duration_sec ?? tel.duration_sec ?? '?')}s</div>
            <div><span class="text-slate-400">Zero-Win:</span> ${escHtml(tel.zero_window_ticks ?? 0)}</div>
            <div><span class="text-slate-400">Modals:</span> ${escHtml(tel.unexpected_modal_ticks ?? 0)}</div>
            <div><span class="text-slate-400">Modesets:</span> ${escHtml(tel.display_modeset_count ?? 0)}</div>
            <div><span class="text-slate-400">Drag Miss:</span> ${escHtml(tel.drag_miss_count ?? 0)}</div>
          </div>
        ` : ''}
      </div>`;
    bodyEl.querySelectorAll('[data-jump-sec]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const vid = $('mqa-drawer-video');
        if (!vid) return;
        const sec = Math.max(0, Number(btn.dataset.jumpSec) - 0.35);
        vid.currentTime = sec;
        vid.play?.().catch(() => {});
      });
    });
    return;
  }

  if (item.kind === 'before-after' && item.pair_token) {
    const beforeUrl = `/api/media/${encodeURIComponent(item.pair_token)}`;
    bodyEl.innerHTML = `
      <div class="space-y-3">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-semibold text-slate-700 dark:text-slate-300">Before (Left) vs After (Right)</span>
          <button type="button" id="ba-mode-btn" class="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-slate-200/80 dark:bg-slate-800 hover:bg-slate-300/80 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 transition-colors">Switch to Side-by-Side</button>
        </div>
        <div id="ba-slider-view" class="space-y-2.5">
          <div id="ba-stage" class="mqa-compare-wrap border border-slate-300 dark:border-slate-700" style="--mqa-split: 50%">
            <img src="${mediaUrl}" alt="After capture" />
            <div class="mqa-compare-before">
              <img src="${beforeUrl}" alt="Before capture" />
            </div>
            <div class="mqa-compare-divider"></div>
          </div>
          <input id="ba-range" type="range" min="0" max="100" value="50" class="mqa-compare-range h-1.5 bg-slate-300 dark:bg-slate-700 rounded-lg cursor-pointer" aria-label="Before and after split position" />
        </div>
        <div id="ba-side-view" class="hidden grid grid-cols-2 gap-3">
          <div>
            <div class="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">Before</div>
            <img src="${beforeUrl}" alt="Before capture" class="w-full rounded-xl border border-slate-300 dark:border-slate-700" />
          </div>
          <div>
            <div class="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 mb-1">After</div>
            <img src="${mediaUrl}" alt="After capture" class="w-full rounded-xl border border-emerald-500/40" />
          </div>
        </div>
      </div>`;
    $('ba-range')?.addEventListener('input', (e) => {
      $('ba-stage')?.style.setProperty('--mqa-split', `${e.target.value}%`);
    });
    let sideMode = false;
    $('ba-mode-btn')?.addEventListener('click', (e) => {
      sideMode = !sideMode;
      $('ba-slider-view')?.classList.toggle('hidden', sideMode);
      $('ba-side-view')?.classList.toggle('hidden', !sideMode);
      e.target.textContent = sideMode ? 'Switch to Split Slider' : 'Switch to Side-by-Side';
    });
    return;
  }

  if (item.kind === 'contact-sheet' || item.kind === 'image') {
    bodyEl.innerHTML = `
      <div class="space-y-3">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-medium text-slate-600 dark:text-slate-300">${escHtml(item.label)}</span>
          <button type="button" id="img-pixel-btn" class="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-slate-200/80 dark:bg-slate-800 hover:bg-slate-300/80 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 transition-colors">1:1 Crisp Pixels</button>
        </div>
        <div class="rounded-xl overflow-auto border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900 p-1.5">
          <img id="drawer-img" src="${mediaUrl}" alt="${escHtml(item.label)}" class="w-full h-auto rounded-lg" />
        </div>
      </div>`;
    $('img-pixel-btn')?.addEventListener('click', (e) => {
      const img = $('drawer-img');
      const on = img?.classList.toggle('mqa-pixelated');
      e.target.classList.toggle('bg-indigo-600', Boolean(on));
      e.target.classList.toggle('text-white', Boolean(on));
      e.target.classList.toggle('border-indigo-500', Boolean(on));
    });
    return;
  }

  // Text-based artifacts: trace-jsonl, patch-diff, log, json
  bodyEl.innerHTML = `<div class="p-4 text-slate-400 font-mono">Loading ${escHtml(item.label)}…</div>`;
  fetch(`${mediaUrl}?preview=1`)
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((rawText) => {
      const clean = stripAnsi(rawText);
      if (item.kind === 'trace-jsonl') {
        bodyEl.innerHTML = renderStateTraceTable(clean, item.meta);
      } else if (item.kind === 'patch-diff') {
        bodyEl.innerHTML = renderPatchDiffViewer(clean, item.meta);
      } else {
        bodyEl.innerHTML = `
          <div class="space-y-2.5">
            <div class="flex justify-between items-center">
              <span class="font-semibold text-slate-700 dark:text-slate-300">${escHtml(item.label)}</span>
              <button type="button" id="copy-raw-btn" class="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-slate-200/80 dark:bg-slate-800 hover:bg-slate-300/80 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 transition-colors">Copy</button>
            </div>
            <pre class="p-3.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-200 overflow-x-auto text-[11px] leading-relaxed max-h-[65vh]">${escHtml(clean)}</pre>
          </div>`;
        $('copy-raw-btn')?.addEventListener('click', () => copyText(clean, 'Copied log snippet'));
      }
    })
    .catch((err) => {
      bodyEl.innerHTML = `<div class="p-4 rounded-xl bg-rose-500/10 border border-rose-500/35 text-rose-700 dark:text-rose-300">Could not load evidence: ${escHtml(err.message)}</div>`;
    });
}

function renderStateTraceTable(jsonlText, meta = {}) {
  const steps = [];
  for (const line of jsonlText.split('\n')) {
    if (!line.trim()) continue;
    try { steps.push(JSON.parse(line)); } catch { /* ignore */ }
  }
  if (!steps.length) {
    return `<pre class="p-3.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-200 overflow-x-auto text-[11px]">${escHtml(jsonlText)}</pre>`;
  }
  const keys = [...new Set(steps.flatMap((s) => Object.keys(s.state || {})))];
  let prevState = {};
  const rowsHtml = steps.map((step, idx) => {
    const cur = { ...prevState, ...(step.state || {}) };
    const isLast = idx === steps.length - 1;
    const cells = keys.map((k) => {
      const changed = idx > 0 && JSON.stringify(cur[k]) !== JSON.stringify(prevState[k]);
      const cls = isLast && changed
        ? 'bg-rose-500/15 dark:bg-rose-500/20 text-rose-700 dark:text-rose-200 font-bold'
        : changed
          ? 'bg-amber-500/15 text-amber-800 dark:text-amber-200 font-semibold'
          : '';
      return `<td class="px-2.5 py-1.5 font-mono ${cls}">${escHtml(JSON.stringify(cur[k]))}</td>`;
    }).join('');
    prevState = cur;
    return `
      <tr class="${isLast ? 'bg-rose-500/10' : ''}">
        <td class="px-2.5 py-1.5 font-mono font-bold text-slate-500 dark:text-slate-400">${idx}</td>
        <td class="px-2.5 py-1.5 font-semibold text-indigo-700 dark:text-indigo-300">${escHtml(step.action || (idx === 0 ? 'Init' : 'Step'))}</td>
        ${cells}
      </tr>`;
  }).join('');

  return `
    <div class="space-y-3">
      ${meta?.invariant ? `<div class="p-3 rounded-xl bg-rose-500/10 border border-rose-500/35 text-rose-800 dark:text-rose-200"><strong>Invariant Violated:</strong> <span class="font-mono">${escHtml(meta.invariant)}</span>${meta.seed ? ` · Seed <span class="font-mono">${escHtml(meta.seed)}</span>` : ''}</div>` : ''}
      <div class="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70">
        <table class="w-full text-[11px] text-left text-slate-700 dark:text-slate-200">
          <thead class="bg-slate-100 dark:bg-slate-900 text-slate-500 dark:text-slate-400 uppercase tracking-wider border-b border-slate-200 dark:border-slate-800">
            <tr>
              <th class="px-2.5 py-2">#</th>
              <th class="px-2.5 py-2">Action</th>
              ${keys.map((k) => `<th class="px-2.5 py-2 font-mono">${escHtml(k)}</th>`).join('')}
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-200 dark:divide-slate-800">${rowsHtml}</tbody>
        </table>
      </div>
    </div>`;
}

function renderPatchDiffViewer(diffText, meta = {}) {
  const lines = diffText.split('\n').map((line, i) => {
    const cls = line.startsWith('+') && !line.startsWith('+++')
      ? 'bg-emerald-500/15 text-emerald-300'
      : line.startsWith('-') && !line.startsWith('---')
        ? 'bg-rose-500/15 text-rose-300'
        : line.startsWith('@@')
          ? 'bg-indigo-500/20 text-indigo-300 font-semibold'
          : 'text-slate-200';
    return `<div class="px-2.5 whitespace-pre ${cls}"><span class="inline-block w-8 select-none text-slate-500 text-right me-2">${i + 1}</span>${escHtml(line)}</div>`;
  }).join('');

  return `
    <div class="space-y-3">
      <div class="flex flex-wrap gap-2 text-[11px]">
        ${meta?.diff_summary ? `<span class="px-2.5 py-0.5 rounded-full bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 font-mono">${escHtml(meta.diff_summary)}</span>` : ''}
        ${meta?.audit_script_ok === true ? `<span class="px-2.5 py-0.5 rounded-full bg-emerald-500/15 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 font-semibold">Patch Audit Script: OK ✓</span>` : ''}
        ${meta?.audit_script_ok === false ? `<span class="px-2.5 py-0.5 rounded-full bg-rose-500/15 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 border border-rose-500/35 font-semibold">Patch Audit Script: Rejected</span>` : ''}
        ${meta?.audit_reviewer_verdict ? `<span class="px-2.5 py-0.5 rounded-full bg-indigo-500/15 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 font-semibold">Reviewer: ${escHtml(meta.audit_reviewer_verdict)}</span>` : ''}
      </div>
      ${meta?.rollback_reason ? `<div class="p-3 rounded-xl bg-amber-500/10 border border-amber-500/35 text-amber-900 dark:text-amber-200"><strong>Rolled back:</strong> ${escHtml(meta.rollback_reason)}</div>` : ''}
      <div class="rounded-xl bg-slate-950 border border-slate-800 overflow-x-auto py-2.5 font-mono text-[11px] leading-relaxed max-h-[65vh]">${lines}</div>
    </div>`;
}

// Render Header & Master Progress Bar
function renderHeader(s) {
  $('hdr-app').textContent = s.meta.app;
  $('hdr-platform').textContent = PLATFORM_LABELS[s.meta.platform] || s.meta.platform;
  const buildEl = $('hdr-build');
  buildEl.textContent = `build ${s.meta.build_short}`;
  buildEl.title = s.meta.build_id || s.meta.artifact || '';

  const lockEl = $('hdr-lock');
  if (s.meta.draft) {
    lockEl.textContent = 'DRAFT (does not count)';
    lockEl.className = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/20 text-amber-800 dark:text-amber-200 border border-amber-500/40 mqa-draft-stripes';
  } else if (s.meta.lock_mode === 'commit') {
    lockEl.textContent = `Locked ${s.meta.lock_head || ''}${s.meta.signing_required ? ' · Signed' : ''}`;
    lockEl.className = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-500/15 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 dark:border-indigo-400/30';
  } else {
    lockEl.textContent = 'Snapshot lock';
    lockEl.className = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700';
  }

  $('hdr-round').textContent = `R${s.status.round}/${s.status.max_rounds}`;
  $('hdr-round').title = `Round ${s.status.round} of ${s.status.max_rounds}`;
  const phaseUpper = String(s.status.phase || 'INIT').toUpperCase();
  $('hdr-phase-text').textContent = s.status.active_cause
    ? `PHASE: ${phaseUpper} · ${s.status.active_cause}`
    : `PHASE: ${phaseUpper}`;

  // Overall Verdict / Exit Badge
  const vEl = $('hdr-verdict');
  const displayVerdict = s.status.exit_status !== 'RUNNING' ? s.status.exit_status.replace(/_/g, ' ') : s.status.gate_status;
  vEl.textContent = displayVerdict;
  const vCls = (displayVerdict === 'PASS' || displayVerdict === 'CLEAN')
    ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/40'
    : (displayVerdict === 'FAIL' || displayVerdict === 'OSCILLATION')
      ? 'bg-rose-500/20 text-rose-700 dark:text-rose-200 border border-rose-500/40'
      : 'bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/40';
  vEl.className = `inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold tracking-wide uppercase ${vCls}`;

  // Integrity indicator + banner
  const intBtn = $('hdr-integrity-btn');
  const intBanner = $('integrity-banner');
  if (s.integrity.ok) {
    $('hdr-integrity-text').textContent = `Chain OK · ${s.ledger_feed.length}`;
    intBtn.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 hover:opacity-90 transition-opacity';
    intBanner.classList.add('hidden');
  } else {
    $('hdr-integrity-text').textContent = `TAMPER ALERT (${s.integrity.integrity_lines.length})`;
    intBtn.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-rose-600 text-white border border-rose-400/50 shadow-sm';
    $('integrity-list').innerHTML = s.integrity.integrity_lines.map((l) => `<li>${escHtml(l)}</li>`).join('');
    intBanner.classList.remove('hidden');
  }

  // Segmented Master Progress Bar
  $('hdr-summary').textContent = s.status.honest_summary;
  const k = s.kpis;
  const denom = Math.max(1, k.issues_total - k.issues_dismissed);
  const openPure = Math.max(0, denom - k.issues_checked_off - k.issues_in_progress - k.issues_parked);
  $('bar-checked').style.width = `${(k.issues_checked_off / denom) * 100}%`;
  $('bar-progress').style.width = `${(k.issues_in_progress / denom) * 100}%`;
  $('bar-parked').style.width = `${(k.issues_parked / denom) * 100}%`;
  $('bar-open').style.width = `${(openPure / denom) * 100}%`;
  $('hdr-progress-label').textContent = `${k.issues_checked_off} / ${k.issues_total - k.issues_dismissed} verified & checked off (${k.completion_pct}%)${k.issues_parked ? ` · ${k.issues_parked} parked` : ''}`;

  // Live non-gate activity ticker
  const ticker = $('live-ticker');
  if (s.live_activity && !s.live_activity.stale) {
    ticker.classList.remove('hidden');
    $('live-ticker-agent').textContent = s.live_activity.agent;
    $('live-ticker-msg').textContent = s.live_activity.message;
    $('live-ticker-pct').textContent = s.live_activity.progress_pct !== null ? `${s.live_activity.progress_pct}%` : 'live';
  } else {
    ticker.classList.add('hidden');
  }
}

// Render 4 Executive KPI Cards
function renderKpis(s) {
  const k = s.kpis;
  const openSum = k.issues_open_by_rank.r1 + k.issues_open_by_rank.r2 + k.issues_open_by_rank.r3 + k.issues_open_by_rank.r4;
  $('kpi-open-total').textContent = String(openSum);
  $('kpi-parked-sub').textContent = k.issues_parked ? `+ ${k.issues_parked} parked` : '';
  $('kpi-r1').textContent = String(k.issues_open_by_rank.r1);
  $('kpi-r2').textContent = String(k.issues_open_by_rank.r2);
  $('kpi-r3').textContent = String(k.issues_open_by_rank.r3);
  $('kpi-r4').textContent = String(k.issues_open_by_rank.r4);

  $('kpi-checked-off').textContent = String(k.issues_checked_off);
  $('kpi-in-progress').textContent = `${k.issues_in_progress} in progress`;
  $('kpi-rollbacks').textContent = `${k.rollbacks_total} rollback${k.rollbacks_total === 1 ? '' : 's'} caught`;
  $('kpi-checker-short').textContent = s.status.verifier
    ? `Checker: ${s.status.verifier.verdict}`
    : 'Checker: pending';

  $('kpi-prot-intact').textContent = String(k.protected_intact);
  $('kpi-prot-total').textContent = `/ ${k.protected_total}`;
  const bBadge = $('kpi-baseline-badge');
  const bBroken = $('kpi-prot-broken');
  if (!s.baseline_matrix.has_baseline) {
    bBadge.textContent = 'No baseline';
    bBadge.className = 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-300 dark:border-slate-700';
    bBroken.textContent = 'Run baseline first';
    bBroken.className = 'font-medium text-slate-500 dark:text-slate-400 tabular-nums';
  } else if (k.protected_broken > 0 || k.protected_missing > 0) {
    bBadge.textContent = 'REGRESSION';
    bBadge.className = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-600 text-white border border-rose-400/50';
    bBroken.textContent = `${k.protected_broken} newly broken`;
    bBroken.className = 'font-bold text-rose-600 dark:text-rose-400 tabular-nums';
  } else {
    bBadge.textContent = `Base ${s.baseline_matrix.baseline_build_short?.slice(0, 7) || ''}`;
    bBadge.className = 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30';
    bBroken.textContent = '0 newly broken';
    bBroken.className = 'font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums';
  }
  $('kpi-prot-extra').textContent = k.protected_not_reshown ? `${k.protected_not_reshown} not shown` : '';

  // 4-Pillar Mini Bars (Matches pm_ui.html stacked thin progress bars)
  const p = s.pillars;
  const rows = [
    { key: 'features', name: 'Features', pass: p.features.working, total: p.features.total, color: 'bg-indigo-500' },
    { key: 'real-world', name: 'Real-World', pass: p.real_world.passed, total: p.real_world.total, color: 'bg-cyan-400' },
    { key: 'state-pbt', name: 'State / PBT', pass: p.state_pbt.passed, total: p.state_pbt.total, color: 'bg-purple-400' },
    {
      key: 'ui-adherence', name: 'UI Rules',
      pass: p.ui_adherence ? p.ui_adherence.rules.conforming : 0,
      total: p.ui_adherence ? p.ui_adherence.rules.total : 0,
      color: 'bg-emerald-400',
    },
  ];
  $('kpi-pillars').innerHTML = rows.map((r) => {
    const pct = r.total ? Math.round((r.pass / r.total) * 100) : 0;
    return `
      <button type="button" data-pillar-jump="${r.key}" class="w-full text-left group">
        <div class="flex items-center justify-between text-[11px]">
          <span class="font-medium text-slate-700 dark:text-slate-300 group-hover:text-indigo-600 dark:group-hover:text-indigo-300 transition-colors">${escHtml(r.name)}</span>
          <span class="font-mono font-semibold tabular-nums text-slate-500 dark:text-slate-400">${r.total ? `${r.pass}/${r.total}` : '—'}</span>
        </div>
        <div class="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden mt-1">
          <div class="h-full rounded-full ${r.color} transition-all duration-300" style="width: ${pct}%"></div>
        </div>
      </button>`;
  }).join('');

  $('kpi-pillars').querySelectorAll('[data-pillar-jump]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.filters.pillar = btn.dataset.pillarJump;
      $('filter-pillar').value = appState.filters.pillar;
      setActiveTab('checklist');
      renderChecklist(appState.data);
    });
  });

  // Tab Badges
  $('tab-badge-checklist').textContent = String(k.issues_total);
  $('tab-badge-matrix').textContent = String(s.baseline_matrix.rows.length);
  $('tab-badge-ledger').textContent = String(s.ledger_feed.length);
  $('tab-badge-inbox').textContent = String(k.owner_inbox_count);
  syncTabBadges();
}

// Visual status checkbox glyph (read-only)
function statusGlyphHtml(pmStatus) {
  const tip = 'Managed by QA Gate — checks off automatically once Gate + Independent Checker verify the fix.';
  if (pmStatus === 'verified_fixed') {
    return `
      <span title="${tip}" aria-label="Verified and checked off" class="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-emerald-500 text-white shrink-0 shadow-sm shadow-emerald-500/30">
        <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="3" viewBox="0 0 24 24"><path class="mqa-check-path" stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>
      </span>`;
  }
  if (pmStatus === 'fixing' || pmStatus === 'retesting') {
    return `
      <span title="${tip}" aria-label="Actively fixing or retesting" class="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-indigo-500/15 dark:bg-indigo-500/20 border border-indigo-400/50 text-indigo-600 dark:text-indigo-300 shrink-0">
        <svg class="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3"/><path class="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z"/></svg>
      </span>`;
  }
  if (pmStatus === 'parked') {
    return `
      <span title="Parked — needs owner decision" aria-label="Parked" class="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-amber-500/20 border border-amber-400/50 text-amber-700 dark:text-amber-300 font-bold text-xs shrink-0">!</span>`;
  }
  if (pmStatus === 'dismissed') {
    return `
      <span title="Dismissed" aria-label="Dismissed" class="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-slate-200 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-400 text-xs shrink-0">—</span>`;
  }
  return `
    <span title="${tip}" aria-label="Open issue" class="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-white dark:bg-slate-900 border-2 ${pmStatus === 'planned' ? 'border-cyan-400' : pmStatus === 'unconfirmed' ? 'border-dashed border-slate-400 dark:border-slate-500' : 'border-rose-400 dark:border-rose-500'} shrink-0"></span>`;
}

// Inline evidence preview strip on each Issue Card (Matches pm_ui.html dark nested slate-900/75 boxes)
function issueInlinePreviewHtml(iss) {
  const f = iss.findings[0];
  if (!f) return '';
  if (f.kind === 'ui' && Array.isArray(f.ui_deviations) && f.ui_deviations.length) {
    const dv = f.ui_deviations[0];
    const expHex = safeHex(dv.expected);
    const actHex = safeHex(dv.actual);
    return `
      <div class="mt-2.5 flex flex-wrap items-center gap-2 text-xs px-3 py-2 rounded-xl bg-slate-100/80 dark:bg-slate-900/75 border border-slate-200 dark:border-slate-800">
        <span class="font-mono text-indigo-700 dark:text-indigo-300 font-semibold">${escHtml(dv.element)}.${escHtml(dv.property)}</span>
        ${expHex ? `<span class="inline-flex items-center gap-1.5 font-mono text-slate-800 dark:text-slate-200"><span class="w-3.5 h-3.5 rounded border border-slate-300 dark:border-slate-600 inline-block" style="background-color:${expHex}"></span>${escHtml(dv.expected)}</span>` : `<span class="font-mono text-emerald-700 dark:text-emerald-300">expected ${escHtml(dv.expected)}</span>`}
        <span class="text-slate-400">→</span>
        ${actHex ? `<span class="inline-flex items-center gap-1.5 font-mono font-semibold text-rose-600 dark:text-rose-300"><span class="w-3.5 h-3.5 rounded border border-rose-400 inline-block" style="background-color:${actHex}"></span>${escHtml(dv.actual)}</span>` : `<span class="font-mono font-semibold text-rose-600 dark:text-rose-300">got ${escHtml(dv.actual)}</span>`}
        ${Number.isFinite(Number(dv.difference)) ? `<span class="px-2 py-0.5 rounded-full bg-indigo-500/15 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 font-mono text-[11px]">Δ ${escHtml(dv.difference)}</span>` : ''}
        <span class="text-[11px] text-slate-500 dark:text-slate-400 font-mono">(${escHtml(dv.how || 'style')})</span>
      </div>`;
  }
  if (f.expected !== null && f.actual !== null) {
    return `
      <div class="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs px-3 py-2 rounded-xl bg-slate-100/80 dark:bg-slate-900/75 border border-slate-200 dark:border-slate-800 font-mono">
        <span class="text-slate-500 dark:text-slate-400">Expected</span>
        <span class="text-emerald-700 dark:text-emerald-300 font-semibold">${escHtml(f.expected)}</span>
        <span class="text-slate-400">→ Got</span>
        <span class="text-rose-600 dark:text-rose-300 font-semibold">${escHtml(f.actual)}</span>
      </div>`;
  }
  // Real-world / glitch / signal summary + optional contact sheet thumbnail
  const cs = iss.evidence_items.find((e) => e.kind === 'contact-sheet' || e.kind === 'image');
  return `
    <div class="mt-2.5 flex items-center justify-between gap-3 text-xs px-3 py-2 rounded-xl bg-slate-100/80 dark:bg-slate-900/75 border border-slate-200 dark:border-slate-800">
      <span class="font-mono text-slate-700 dark:text-slate-300 truncate">${escHtml(f.summary)}</span>
      ${cs ? `<img src="/api/media/${encodeURIComponent(cs.token)}" alt="Evidence thumbnail" class="h-8 w-auto rounded-lg border border-slate-300 dark:border-slate-700 shrink-0" />` : ''}
    </div>`;
}

// Render expandable Fix Plan + Impact Scope + Attempt/Rollback Timeline
function issueDetailsBodyHtml(iss) {
  const parts = [];
  if (iss.fix_plan) {
    const fp = iss.fix_plan;
    parts.push(`
      <div class="rounded-xl bg-slate-100/75 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-3.5 space-y-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="text-[11px] font-semibold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">What Needs To Be Done (Fix Plan)</div>
          <span class="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-300 dark:border-slate-700">Reversibility: ${escHtml(fp.reversibility)}</span>
        </div>
        ${fp.suspected_root_cause ? `<p class="text-xs text-slate-700 dark:text-slate-300 leading-relaxed"><strong class="text-slate-900 dark:text-white">Root cause:</strong> ${escHtml(fp.suspected_root_cause)}</p>` : ''}
        ${fp.steps.length ? `
          <ul class="space-y-1.5">
            ${fp.steps.map((st) => `
              <li class="flex items-start gap-2 text-xs ${st.done ? 'text-slate-400 dark:text-slate-500 line-through' : 'text-slate-800 dark:text-slate-200'}">
                <span class="mt-0.5 inline-flex items-center justify-center w-4 h-4 rounded text-[10px] font-bold shrink-0 ${st.done ? 'bg-emerald-500 text-white' : 'border border-slate-400 dark:border-slate-600'}">${st.done ? '✓' : ''}</span>
                <span><span class="font-mono text-[11px] text-slate-400 me-1.5">${escHtml(st.id)}</span>${escHtml(st.text)}</span>
              </li>
            `).join('')}
          </ul>
        ` : ''}
        ${fp.files.length ? `
          <div class="flex flex-wrap items-center gap-1.5 text-[11px] pt-1">
            <span class="text-slate-500 dark:text-slate-400 font-semibold">Files:</span>
            ${fp.files.map((fn) => `<code class="px-2 py-0.5 rounded-md bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300/70 dark:border-slate-700/70">${escHtml(fn)}</code>`).join('')}
          </div>
        ` : ''}
        ${fp.around_checks.length ? `
          <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span class="text-slate-500 dark:text-slate-400 font-semibold">Protected Around-Checks:</span>
            ${fp.around_checks.map((ac) => `<span class="px-2 py-0.5 rounded-full bg-cyan-500/15 dark:bg-cyan-500/20 text-cyan-700 dark:text-cyan-300 border border-cyan-500/30 font-mono">${escHtml(ac)}</span>`).join('')}
          </div>
        ` : ''}
      </div>`);
  }

  if (iss.attempts.length) {
    parts.push(`
      <div class="space-y-2">
        <div class="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Fix Attempts &amp; Regression Rollbacks (${iss.attempts.length})</div>
        <div class="space-y-2">
          ${iss.attempts.map((a) => {
            const isRb = a.status === 'rolled_back' || Boolean(a.rollback_reason);
            const badgeCls = isRb
              ? 'bg-amber-500/20 text-amber-800 dark:text-amber-200 border border-amber-500/35'
              : a.status === 'passed_local' || a.status === 'queued_for_sweep'
                ? 'bg-emerald-500/15 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
                : 'bg-blue-500/15 dark:bg-blue-500/20 text-blue-700 dark:text-blue-300 border border-blue-500/30';
            return `
              <div class="p-3 rounded-xl border ${isRb ? 'border-amber-500/40 bg-amber-500/10' : 'border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-900/60'} text-xs space-y-1">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span class="font-mono font-bold text-slate-900 dark:text-white">R${escHtml(a.round)} · Attempt ${escHtml(a.attempt)}/${escHtml(a.max_attempts || 6)}</span>
                    ${a.fresh_start ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-purple-500/20 text-purple-700 dark:text-purple-300 border border-purple-500/30">Fresh Start</span>` : ''}
                    <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase ${badgeCls}">${escHtml(a.status.replace(/_/g, ' '))}</span>
                    ${a.diff_summary ? `<span class="font-mono text-[11px] text-slate-500 dark:text-slate-400">${escHtml(a.diff_summary)}</span>` : ''}
                  </div>
                  <div class="flex items-center gap-2 text-[11px]">
                    ${a.audit_script_ok === true ? `<span class="text-emerald-600 dark:text-emerald-300 font-semibold">Audit ✓</span>` : a.audit_script_ok === false ? `<span class="text-rose-600 dark:text-rose-400 font-bold">Audit ✗</span>` : ''}
                    ${a.audit_reviewer_verdict ? `<span class="text-indigo-600 dark:text-indigo-300 font-semibold">Rev: ${escHtml(a.audit_reviewer_verdict)}</span>` : ''}
                  </div>
                </div>
                ${a.rollback_reason ? `<div class="text-amber-900 dark:text-amber-200"><strong>↺ Rolled back:</strong> ${escHtml(a.rollback_reason)}</div>` : ''}
                ${a.cross_platform_note ? `<div class="text-amber-800 dark:text-amber-300 text-[11px]">⚠ ${escHtml(a.cross_platform_note)}</div>` : ''}
              </div>`;
          }).join('')}
        </div>
      </div>`);
  }

  if (iss.parked) {
    parts.push(`
      <div class="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/40 text-xs space-y-1">
        <div class="font-bold text-amber-900 dark:text-amber-200">Parked (${escHtml(iss.parked.reason_code)}): ${escHtml(iss.parked.summary)}</div>
        <div class="text-amber-800 dark:text-amber-300"><strong>Decision needed:</strong> ${escHtml(iss.parked.decision_needed)}</div>
      </div>`);
  }

  if (iss.dismissed) {
    parts.push(`
      <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-300">
        <strong>Dismissed (${escHtml(iss.dismissed.fault)}):</strong> ${escHtml(iss.dismissed.reason)}
      </div>`);
  }

  if (parts.length === 0) {
    parts.push(`<div class="text-xs text-slate-500 dark:text-slate-400">Queued for fix planning. ${iss.reproduced ? 'Reproduced in multiple contexts.' : 'Awaiting fresh-context reproduction.'}</div>`);
  }
  return parts.join('');
}

function buildIssueCardHtml(iss, expanded) {
  const rank = RANK_STYLE[iss.rank] || RANK_STYLE[4];
  const pm = PM_STATUS_META[iss.pm_status] || PM_STATUS_META.open;
  const isVerified = iss.pm_status === 'verified_fixed';
  const latestAtt = iss.attempts.at(-1);
  const checkerBadge = (isVerified && iss.checker_state === 'agreed')
    ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">Checker Verified ✓</span>`
    : iss.checker_state === 'disagreed'
      ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-600 text-white">Checker Disagreed</span>`
      : iss.pm_status === 'retesting'
        ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-purple-500/15 dark:bg-purple-500/20 text-purple-700 dark:text-purple-300 border border-purple-500/30">Awaiting Checker</span>`
        : `<span class="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-300 dark:border-slate-700/80">Checker pending</span>`;

  const uiDevs = iss.findings.flatMap((f) => f.ui_deviations || []);
  const evCount = iss.evidence_items.length + (uiDevs.length ? 1 : 0);

  return `
    <div class="p-4 sm:p-5">
      <div class="flex items-start gap-3">
        <div class="pt-0.5">${statusGlyphHtml(iss.pm_status)}</div>
        <div class="min-w-0 flex-1">
          <!-- Header row -->
          <div class="flex flex-wrap items-start justify-between gap-2.5">
            <div class="min-w-0 space-y-1.5">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="px-2 py-0.5 rounded-full text-[11px] font-semibold border ${rank.cls}">${escHtml(rank.label)}</span>
                <span class="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700/70">${escHtml(PILLAR_LABELS[iss.pillar] || iss.pillar)}</span>
                ${iss.is_regression ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-600 text-white">REGRESSION</span>` : ''}
                ${iss.has_f2p_proof ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-cyan-500/15 dark:bg-cyan-500/20 text-cyan-700 dark:text-cyan-300 border border-cyan-500/30">F2P Proven</span>` : ''}
                <span class="font-mono text-[11px] text-slate-400">${escHtml(iss.cause)}</span>
              </div>
              <h3 class="text-sm sm:text-[15px] font-bold leading-snug ${isVerified ? 'line-through text-slate-500 dark:text-slate-400' : 'text-slate-900 dark:text-white'} break-words">
                ${escHtml(iss.title)}
              </h3>
            </div>

            <div class="flex flex-wrap items-center gap-1.5 shrink-0">
              <span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${pm.cls}">
                ${escHtml(pm.label)}${isVerified && iss.verified_round !== null ? ` · R${escHtml(iss.verified_round)}` : latestAtt && !isVerified ? ` · #${escHtml(latestAtt.attempt)}/${escHtml(latestAtt.max_attempts || 6)}` : ''}
              </span>
              ${iss.rollback_count > 0 ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/30">↺ ${iss.rollback_count} rollback${iss.rollback_count === 1 ? '' : 's'}</span>` : ''}
              ${checkerBadge}
            </div>
          </div>

          <!-- Always-visible Evidence Summary Strip -->
          ${issueInlinePreviewHtml(iss)}

          <!-- Action Strip -->
          <div class="mt-3 pt-2.5 border-t border-slate-200/70 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-xs">
            <button type="button" data-toggle-cause="${escHtml(iss.cause)}" class="inline-flex items-center gap-1.5 text-indigo-600 dark:text-indigo-300 hover:text-indigo-500 dark:hover:text-indigo-200 font-semibold transition-colors">
              <span>${expanded ? '▾ Hide Fix Plan &amp; Attempts' : '▸ Fix Plan, Scope &amp; Attempts'}</span>
              ${iss.fix_plan ? `<span class="text-slate-400 font-mono text-[11px] font-normal">(${iss.fix_plan.steps.filter((x) => x.done).length}/${iss.fix_plan.steps.length} steps)</span>` : ''}
            </button>
            <div class="flex items-center gap-2">
              ${iss.parked ? `<button type="button" data-copy-cmd="${escHtml(iss.parked.recommended_command)}" class="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-amber-500/20 text-amber-900 dark:text-amber-200 border border-amber-500/35 hover:bg-amber-500/30 transition-colors">Copy decide cmd</button>` : ''}
              <button type="button" data-inspect-cause="${escHtml(iss.cause)}" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 text-white shadow-sm shadow-indigo-500/20 transition-all">
                <span>Inspect Evidence${evCount ? ` (${evCount})` : ''}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- Collapsible Fix Plan & Attempt Body -->
      <div class="${expanded ? 'mt-4 pt-3.5 border-t border-slate-200/80 dark:border-slate-800/80 space-y-3' : 'hidden'}">
        ${issueDetailsBodyHtml(iss)}
      </div>
    </div>`;
}

// Keyed DOM patcher for a list of issue cards (never destroys untouched cards or scroll positions!)
function patchIssueContainer(container, issues) {
  const existingMap = new Map();
  for (const child of container.children) {
    if (child.dataset.cause) existingMap.set(child.dataset.cause, child);
  }
  const keep = new Set(issues.map((i) => i.cause));
  for (const [cause, node] of existingMap) {
    if (!keep.has(cause)) node.remove();
  }

  let cursor = container.firstElementChild;
  for (const iss of issues) {
    // Auto-expand active fixing issue on first sighting unless user toggled it
    if (!appState.userToggledCauses.has(iss.cause) && (iss.pm_status === 'fixing' || iss.pm_status === 'retesting')) {
      appState.expandedCauses.add(iss.cause);
    }
    const expanded = appState.expandedCauses.has(iss.cause);
    const justChecked = appState.justCheckedOff.has(iss.cause);
    const sig = JSON.stringify({ iss, expanded, justChecked });

    let node = existingMap.get(iss.cause);
    if (!node) {
      node = document.createElement('article');
      node.dataset.cause = iss.cause;
      node.setAttribute('data-card', '');
    }
    const baseCls = iss.pm_status === 'verified_fixed'
      ? 'glass-card rounded-2xl border-l-4 border-l-emerald-400 transition-all'
      : iss.is_regression
        ? 'glass-card rounded-2xl ring-2 ring-rose-500/60 border-l-4 border-l-rose-500 transition-all'
        : (iss.pm_status === 'fixing' || iss.pm_status === 'retesting')
          ? 'glass-card rounded-2xl ring-1 ring-indigo-500/60 border-l-4 border-l-indigo-400 transition-all'
          : 'glass-card rounded-2xl transition-all';
    node.className = justChecked ? `${baseCls} mqa-just-checked-off` : baseCls;

    if (node.dataset.sig !== sig) {
      node.dataset.sig = sig;
      node.innerHTML = buildIssueCardHtml(iss, expanded);
      wireCardActions(node, iss);
    }
    if (node !== cursor) {
      container.insertBefore(node, cursor);
    } else {
      cursor = cursor.nextElementSibling;
    }
  }
}

function wireCardActions(node, iss) {
  node.querySelector('[data-toggle-cause]')?.addEventListener('click', () => {
    appState.userToggledCauses.add(iss.cause);
    if (appState.expandedCauses.has(iss.cause)) appState.expandedCauses.delete(iss.cause);
    else appState.expandedCauses.add(iss.cause);
    renderChecklist(appState.data);
  });
  node.querySelector('[data-inspect-cause]')?.addEventListener('click', () => {
    openEvidenceDrawer({
      key: iss.cause,
      title: iss.title,
      subtitle: `${iss.cause} · ${PILLAR_LABELS[iss.pillar] || iss.pillar} · Rank ${iss.rank}`,
      items: iss.evidence_items,
      uiDeviations: iss.findings.flatMap((f) => f.ui_deviations || []),
    });
  });
  node.querySelector('[data-copy-cmd]')?.addEventListener('click', (e) => {
    copyText(e.currentTarget.dataset.copyCmd, 'Copied /master-qa-loop decide command');
  });
}

// Render Tab 1: QA Checklist & Fix Queue
function renderChecklist(s) {
  if (!s) return;
  const { status, pillar, rank, search } = appState.filters;
  const q = search.trim().toLowerCase();

  const matches = (iss) => {
    if (pillar !== 'all' && iss.pillar !== pillar) return false;
    if (rank !== 'all' && String(iss.rank) !== String(rank)) return false;
    if (status === 'active' && !['unconfirmed', 'open', 'planned', 'fixing', 'retesting'].includes(iss.pm_status)) return false;
    if (status === 'verified_fixed' && iss.pm_status !== 'verified_fixed') return false;
    if (status === 'parked' && iss.pm_status !== 'parked') return false;
    if (status === 'dismissed' && iss.pm_status !== 'dismissed') return false;
    if (q) {
      const hay = [
        iss.cause, iss.title, iss.pillar,
        ...iss.findings.map((f) => `${f.ref} ${f.summary} ${f.expected || ''} ${f.actual || ''}`),
        ...(iss.fix_plan?.files || []),
      ].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  };

  const filtered = s.issues.filter(matches);
  const activeList = filtered.filter((i) => i.pm_status !== 'verified_fixed' && i.pm_status !== 'dismissed');
  const verifiedList = filtered.filter((i) => i.pm_status === 'verified_fixed');
  const dismissedList = filtered.filter((i) => i.pm_status === 'dismissed');

  patchIssueContainer($('checklist-active'), activeList);

  const vSec = $('checklist-verified-section');
  vSec.classList.toggle('hidden', verifiedList.length === 0);
  $('verified-section-count').textContent = String(verifiedList.length);
  patchIssueContainer($('checklist-verified'), verifiedList);

  const dSec = $('checklist-dismissed-section');
  dSec.classList.toggle('hidden', dismissedList.length === 0);
  $('dismissed-section-count').textContent = String(dismissedList.length);
  patchIssueContainer($('checklist-dismissed'), dismissedList);

  const emptyEl = $('checklist-empty');
  emptyEl.classList.toggle('hidden', filtered.length > 0);
  if (filtered.length === 0) {
    if (s.issues.length === 0) {
      $('checklist-empty-title').textContent = 'Nothing open that these checks can find.';
      $('checklist-empty-sub').textContent = 'Review Baseline Matrix and Detector Calibration to confirm coverage.';
    } else {
      $('checklist-empty-title').textContent = 'No issues match the current filter.';
      $('checklist-empty-sub').textContent = 'Reset filters to view all tracked QA items.';
    }
  }
}

// Render Tab 2: Baseline & Regression Guard Matrix
function renderMatrix(s) {
  const m = s.baseline_matrix;
  $('matrix-meta').innerHTML = m.has_baseline
    ? `Baseline build <code class="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 font-mono font-semibold text-slate-900 dark:text-slate-100">${escHtml(m.baseline_build_short)}</code> · entry <code class="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 font-mono">${escHtml(m.baseline_entry_hash)}</code> · <strong class="text-slate-900 dark:text-white">${s.kpis.protected_total}</strong> protected checks`
    : 'No baseline recorded yet. Run <code class="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 font-mono">mqa baseline</code> after Round 0 verification to lock the protected list.';

  const rows = m.rows.filter((r) => appState.matrixFilter === 'all' || r.delta === appState.matrixFilter);

  $('matrix-thead').innerHTML = `
    <tr>
      <th class="px-4 py-3 sticky left-0 bg-slate-100/95 dark:bg-slate-900/95">Check &amp; Area</th>
      <th class="px-4 py-3">Pillar</th>
      ${m.round_labels.map((lbl) => `<th class="px-4 py-3 text-center">${escHtml(lbl)}</th>`).join('')}
      <th class="px-4 py-3 text-right">Delta</th>
    </tr>`;

  const cellPill = (val) => {
    if (val === 'ok') return `<span class="inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">✓ OK</span>`;
    if (val === 'fail') return `<span class="inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-500/15 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 border border-rose-500/35">✗ Fail</span>`;
    if (val === 'spot-check') return `<span class="inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-300 dark:border-slate-700">Spot-check</span>`;
    if (val === 'missing') return `<span class="inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-slate-200/60 dark:bg-slate-800/70 text-slate-400">—</span>`;
    return `<span class="inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-amber-500/15 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/30">Not shown</span>`;
  };

  const deltaPill = (d) => {
    switch (d) {
      case 'newly_broken': return `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-600 text-white">NEWLY BROKEN</span>`;
      case 'fixed': return `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-600 text-white">FIXED ✓</span>`;
      case 'newly_visible': return `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/35">Newly Visible</span>`;
      case 'not_reshown': return `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30">Not Re-shown</span>`;
      case 'missing': return `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-500/20 text-rose-700 dark:text-rose-300 border border-rose-500/35">Removed</span>`;
      case 'unchanged_broken': return `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-300 dark:border-slate-700">Still Failing</span>`;
      default: return `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">Intact</span>`;
    }
  };

  const tbody = $('matrix-tbody');
  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="${m.round_labels.length + 3}" class="px-4 py-8 text-center text-slate-400">No checks match this baseline filter.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows.map((r, idx) => `
    <tr data-matrix-idx="${idx}" class="hover:bg-slate-100/70 dark:hover:bg-slate-800/50 cursor-pointer transition-colors ${r.delta === 'newly_broken' ? 'bg-rose-500/10' : ''}">
      <td class="px-4 py-3 sticky left-0 bg-white/95 dark:bg-slate-900/95">
        <div class="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
          ${r.protected ? `<span title="Protected at baseline" class="text-emerald-600 dark:text-emerald-400">🛡</span>` : ''}
          <span>${escHtml(r.label)}</span>
        </div>
        <div class="text-[11px] text-slate-500 dark:text-slate-400">${escHtml(r.area)}</div>
      </td>
      <td class="px-4 py-3 text-[11px] text-slate-500 dark:text-slate-400">${escHtml(PILLAR_LABELS[r.pillar] || r.pillar)}</td>
      ${r.history.map((h) => `<td class="px-4 py-3 text-center">${cellPill(h)}</td>`).join('')}
      <td class="px-4 py-3 text-right">${deltaPill(r.delta)}</td>
    </tr>`).join('');

  tbody.querySelectorAll('[data-matrix-idx]').forEach((tr) => {
    tr.addEventListener('click', () => {
      const r = rows[Number(tr.dataset.matrixIdx)];
      if (!r) return;
      openEvidenceDrawer({
        key: `matrix-${r.id}`,
        title: r.label,
        subtitle: `${r.area} · ${r.protected ? 'Protected Check' : 'Check'} · Delta: ${r.delta}`,
        items: r.evidence_items || [],
      });
    });
  });
}

// Render Tab 3: Live Ledger & Agent Activity Feed
function renderLedger(s) {
  const seal = $('ledger-seal');
  const latestHash = s.ledger_feed[0]?.hash_short || 'none';
  seal.innerHTML = `
    <div class="flex flex-wrap items-center gap-2">
      <span class="px-2.5 py-0.5 rounded-full font-semibold ${s.integrity.chain_ok ? 'bg-emerald-500/15 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30' : 'bg-rose-600 text-white'}">
        ${s.integrity.chain_ok ? 'SHA-256 Hash Chain Valid ✓' : 'Hash Chain Broken'}
      </span>
      <span class="font-mono text-slate-500 dark:text-slate-400">Head: <code class="text-slate-800 dark:text-slate-200">${escHtml(latestHash)}</code></span>
      <span class="text-slate-400">·</span>
      <span class="text-slate-600 dark:text-slate-300 tabular-nums">${s.ledger_feed.length} entries shown</span>
    </div>
    <div class="text-slate-500 dark:text-slate-400">
      Checker: <strong class="text-slate-800 dark:text-slate-200">${s.status.verifier ? escHtml(`${s.status.verifier.verdict.toUpperCase()} (${s.status.verifier.model} via ${s.status.verifier.tool})`) : 'none recorded after last result'}</strong>
    </div>`;

  const matchFilter = (e) => {
    if (appState.ledgerFilter === 'all') return true;
    if (appState.ledgerFilter === 'fixes') return ['phase', 'fix-plan', 'fix-attempt', 'fix-parked', 'f2p-proof', 'loop-exit'].includes(e.type);
    if (appState.ledgerFilter === 'checks') return ['feature', 'reading', 'run', 'run-reading', 'ui', 'ui-measurement', 'ui-lint', 'ui-note', 'state-check'].includes(e.type);
    if (appState.ledgerFilter === 'verifier') return ['verifier', 'baseline', 'triage', 'dispute', 'init', 'fixture-check'].includes(e.type);
    return true;
  };

  const entries = s.ledger_feed.filter(matchFilter);
  const tl = $('ledger-timeline');
  if (!entries.length) {
    tl.innerHTML = `<li class="ms-4 text-xs text-slate-400">No ledger entries match this filter.</li>`;
    return;
  }

  const typeColor = (t) => {
    if (t === 'verifier' || t === 'baseline' || t === 'loop-exit') return 'bg-emerald-500/15 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30';
    if (t === 'fix-attempt' || t === 'fix-plan' || t === 'phase') return 'bg-indigo-500/15 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30';
    if (t === 'fix-parked' || t === 'dispute') return 'bg-amber-500/15 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/30';
    return 'bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700';
  };

  const dotColor = (t) => {
    if (t === 'verifier' || t === 'baseline' || t === 'loop-exit') return 'bg-emerald-400';
    if (t === 'fix-parked' || t === 'dispute') return 'bg-amber-400';
    return 'bg-indigo-500';
  };

  tl.innerHTML = entries.map((e) => `
    <li class="ms-4">
      <span class="absolute flex items-center justify-center w-2.5 h-2.5 rounded-full -start-[5.5px] mt-1.5 ${dotColor(e.type)} ring-4 ring-white dark:ring-slate-900"></span>
      <div class="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="font-mono font-bold text-slate-400">R${escHtml(e.round)} #${escHtml(e.seq)}</span>
          <span class="px-2 py-0.5 rounded-full font-mono font-semibold ${typeColor(e.type)}">${escHtml(e.type)}</span>
          ${e.context ? `<span class="px-2 py-0.5 rounded-full bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-mono">${escHtml(e.context)}</span>` : ''}
        </div>
        <div class="font-mono text-slate-400">
          <span>${escHtml(e.ts?.replace('T', ' ').slice(0, 19) || '')}</span>
          <span class="ms-2 text-[10px]">${escHtml(e.hash_short)}</span>
        </div>
      </div>
      <p class="mt-1 text-xs text-slate-800 dark:text-slate-200 leading-relaxed">${escHtml(e.summary)}</p>
      <details class="mt-1">
        <summary class="text-[11px] text-slate-400 cursor-pointer hover:text-indigo-500 dark:hover:text-indigo-300 select-none">Raw payload</summary>
        <pre class="mt-1.5 p-3 rounded-xl bg-slate-950 border border-slate-800 text-slate-200 text-[10px] overflow-x-auto max-h-48">${escHtml(JSON.stringify(e.raw, null, 2))}</pre>
      </details>
    </li>`).join('');
}

// Render Tab 4: Owner Decisions & Spot-Check Inbox
function renderInbox(s) {
  const ib = s.owner_inbox;
  const container = $('inbox-content');
  const sections = [];

  if (ib.parked_issues.length) {
    sections.push(`
      <div class="space-y-3">
        <h3 class="text-xs font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300">Parked Issues Needing Your Decision (${ib.parked_issues.length})</h3>
        ${ib.parked_issues.map((p) => `
          <div data-card class="glass-card rounded-2xl p-4 sm:p-5 border-amber-500/40 space-y-2.5 text-xs">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="font-bold text-sm text-slate-900 dark:text-white">${escHtml(p.title)} <span class="font-mono text-xs font-normal text-slate-400">(${escHtml(p.cause)})</span></div>
              <span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/20 text-amber-900 dark:text-amber-200 border border-amber-500/35">${escHtml(p.reason_code)}</span>
            </div>
            <p class="text-slate-600 dark:text-slate-300 leading-relaxed">${escHtml(p.summary)}</p>
            <p class="text-slate-800 dark:text-slate-200"><strong>Decision needed:</strong> ${escHtml(p.decision_needed)}</p>
            <div class="flex flex-wrap items-center gap-2 pt-1">
              <code class="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 font-mono text-[11px] text-slate-800 dark:text-slate-200 truncate">${escHtml(p.copy_cmd)}</code>
              <button type="button" data-inbox-copy="${escHtml(p.copy_cmd)}" class="px-3 py-1.5 rounded-lg font-semibold bg-indigo-600 hover:bg-indigo-500 text-white shrink-0 transition-colors">Copy Command</button>
            </div>
          </div>`).join('')}
      </div>`);
  }

  if (ib.unconfirmed_rows.length || ib.inferred_ui_rules.length) {
    sections.push(`
      <div class="space-y-3">
        <h3 class="text-xs font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">Unconfirmed Features &amp; Inferred UI Rules (${ib.unconfirmed_rows.length + ib.inferred_ui_rules.length})</h3>
        ${ib.unconfirmed_rows.map((r) => `
          <div data-card class="glass-card rounded-2xl p-4 sm:p-5 space-y-2.5 text-xs">
            <div class="flex items-center justify-between gap-2">
              <span class="font-bold text-sm text-slate-900 dark:text-white"><span class="font-mono text-cyan-700 dark:text-cyan-300">${escHtml(r.id)}</span> · ${escHtml(r.trigger)}</span>
              <span class="px-2 py-0.5 rounded-full text-[11px] bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-400">${escHtml(r.area)}</span>
            </div>
            <p class="text-slate-600 dark:text-slate-300"><strong>Current app behaviour:</strong> ${escHtml(r.expected)}</p>
            <p class="text-indigo-700 dark:text-indigo-300 font-semibold">${escHtml(r.question)}</p>
            <div class="flex flex-wrap gap-2 pt-1">
              <button type="button" data-inbox-copy="${escHtml(r.copy_confirm)}" class="px-3 py-1.5 rounded-lg font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition-colors">Copy Confirm</button>
              <button type="button" data-inbox-copy="${escHtml(r.copy_spot)}" class="px-3 py-1.5 rounded-lg font-medium bg-slate-200/80 dark:bg-slate-800 hover:bg-slate-300/80 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 transition-colors">Copy Spot-Check</button>
            </div>
          </div>`).join('')}
        ${ib.inferred_ui_rules.map((u) => `
          <div data-card class="glass-card rounded-2xl p-4 sm:p-5 border-indigo-500/35 space-y-2.5 text-xs">
            <div class="flex items-center justify-between gap-2">
              <span class="font-bold text-sm text-slate-900 dark:text-white font-mono">${escHtml(u.id)} <span class="text-slate-400 font-normal">(${escHtml(u.property)})</span></span>
              ${u.deviating ? `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/35">Has Deviations</span>` : ''}
            </div>
            <p class="text-indigo-700 dark:text-indigo-300 font-semibold">${escHtml(u.question)}</p>
            <div class="flex flex-wrap gap-2 pt-1">
              <button type="button" data-inbox-copy="${escHtml(u.copy_confirm)}" class="px-3 py-1.5 rounded-lg font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition-colors">Copy Confirm Rule</button>
              <button type="button" data-inbox-copy="${escHtml(u.copy_spot)}" class="px-3 py-1.5 rounded-lg font-medium bg-slate-200/80 dark:bg-slate-800 hover:bg-slate-300/80 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 transition-colors">Copy Spot-Check</button>
            </div>
          </div>`).join('')}
      </div>`);
  }

  if (ib.disputes.length) {
    sections.push(`
      <div class="space-y-3">
        <h3 class="text-xs font-bold uppercase tracking-wider text-rose-700 dark:text-rose-300">Disputed Video / Glitch Detections (${ib.disputes.length})</h3>
        ${ib.disputes.map((d) => `
          <div data-card class="glass-card rounded-2xl p-4 sm:p-5 border-rose-500/40 space-y-2.5 text-xs">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="font-mono font-bold text-sm text-slate-900 dark:text-white">Run #${escHtml(d.run_seq)} · ${escHtml(d.anomaly)} (${escHtml(d.type)})</span>
              <button type="button" data-inbox-copy="${escHtml(d.copy_waive)}" class="px-3 py-1.5 rounded-lg font-semibold bg-amber-600 hover:bg-amber-500 text-white transition-colors">Copy Waive Cmd</button>
            </div>
            <p class="text-slate-600 dark:text-slate-300"><strong>Agent dispute reason:</strong> ${escHtml(d.reason)}</p>
            ${d.contact_sheet_token ? `<img src="/api/media/${encodeURIComponent(d.contact_sheet_token)}" alt="Disputed anomaly contact sheet" class="max-h-40 rounded-xl border border-slate-300 dark:border-slate-700" />` : ''}
          </div>`).join('')}
      </div>`);
  }

  if (ib.spot_checks.length || ib.reader_notes.length) {
    sections.push(`
      <div class="space-y-3">
        <h3 class="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">Look At These Yourself (${ib.spot_checks.length + ib.reader_notes.length})</h3>
        <div class="glass-card rounded-2xl divide-y divide-slate-200/80 dark:divide-slate-800/80 text-xs overflow-hidden">
          ${ib.spot_checks.map((sc) => `
            <div class="p-4 flex items-start justify-between gap-3">
              <div class="text-slate-900 dark:text-white"><strong class="font-mono text-indigo-600 dark:text-indigo-300">${escHtml(sc.id)}</strong> ${escHtml(sc.label)}</div>
              <span class="text-slate-500 dark:text-slate-400">${escHtml(sc.reason)}</span>
            </div>`).join('')}
          ${ib.reader_notes.map((n) => `
            <div class="p-4 space-y-1">
              <div class="font-semibold text-slate-900 dark:text-slate-100">${escHtml(n.screen)} / ${escHtml(n.variant)}${n.element ? ` · ${escHtml(n.element)}` : ''} <span class="text-slate-400 font-normal">(${escHtml(n.context)})</span></div>
              <p class="text-slate-600 dark:text-slate-300 leading-relaxed">${escHtml(n.note)}</p>
            </div>`).join('')}
        </div>
      </div>`);
  }

  container.innerHTML = sections.length
    ? sections.join('')
    : `<div class="glass-card rounded-2xl p-8 text-center text-xs text-slate-500 dark:text-slate-400">No pending owner rulings, disputes, or spot-checks right now.</div>`;

  container.querySelectorAll('[data-inbox-copy]').forEach((btn) => {
    btn.addEventListener('click', () => copyText(btn.dataset.inboxCopy, 'Copied decision command'));
  });
}

// Render Tab 5: Detector Calibration & UI Source Lint
function renderCalibration(s) {
  const dh = s.detector_health;
  const container = $('calibration-content');

  const fixturesHtml = dh.fixtures.length
    ? `<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        ${dh.fixtures.map((f) => {
          const statusBadge = f.ok === true
            ? `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">Calibrated ✓</span>`
            : f.ok === false
              ? `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-600 text-white">Calibration Failed</span>`
              : `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-300 dark:border-slate-700">Pending check</span>`;
          return `
            <div data-card class="glass-card rounded-2xl p-4 text-xs space-y-2">
              <div class="flex items-center justify-between gap-2">
                <span class="font-mono font-bold text-slate-900 dark:text-white">${escHtml(f.id)}</span>
                ${statusBadge}
              </div>
              <div class="text-slate-500 dark:text-slate-400">Fixture kind: <strong class="text-slate-800 dark:text-slate-200">${f.kind === 'bad' ? 'Known Bad (must flag)' : 'Known Good (must pass)'}</strong></div>
              ${f.expect_types.length ? `<div class="font-mono text-[11px] text-slate-500 dark:text-slate-400">Expect: ${escHtml(f.expect_types.join(', '))}</div>` : ''}
              ${f.types.length ? `<div class="font-mono text-[11px] text-cyan-700 dark:text-cyan-300">Flagged: ${escHtml(f.types.join(', '))}</div>` : ''}
              ${f.error ? `<div class="text-rose-600 dark:text-rose-300">${escHtml(f.error)}</div>` : ''}
            </div>`;
        }).join('')}
      </div>`
    : `<div class="glass-card rounded-2xl p-5 text-xs text-slate-500 dark:text-slate-400">No detector calibration fixtures configured in <code class="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 font-mono">real-world.json</code>.</div>`;

  const lint = dh.source_lint;
  const lintHtml = lint
    ? `
      <div class="glass-card rounded-2xl p-5 space-y-4 text-xs">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 class="text-sm font-bold text-slate-900 dark:text-white">UI Source Lint Leads (${escHtml(lint.files)} files scanned)</h4>
            <p class="text-slate-500 dark:text-slate-400 mt-0.5">Hard-coded values in source are leads for fixing, never automatic failures.</p>
          </div>
          <div class="flex flex-wrap gap-1.5 font-mono text-[11px]">
            <span class="px-2.5 py-0.5 rounded-full bg-emerald-500/15 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">Token exists: ${escHtml(lint.counts.token_exists)}</span>
            <span class="px-2.5 py-0.5 rounded-full bg-amber-500/15 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/30">Near token: ${escHtml(lint.counts.near_token)}</span>
            <span class="px-2.5 py-0.5 rounded-full bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700">Unmatched: ${escHtml(lint.counts.no_token)}</span>
          </div>
        </div>
        ${lint.unused_tokens.length ? `<div class="text-[11px] text-amber-800 dark:text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-xl px-3 py-2">Unused tokens in source: <code class="font-mono">${escHtml(lint.unused_tokens.join(', '))}</code></div>` : ''}
        ${lint.leads.length ? `
          <div class="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table class="w-full text-[11px] text-left text-slate-700 dark:text-slate-300">
              <thead class="bg-slate-100/90 dark:bg-slate-900/90 text-slate-500 dark:text-slate-400 uppercase tracking-wider border-b border-slate-200 dark:border-slate-800">
                <tr><th class="px-3 py-2.5">Location</th><th class="px-3 py-2.5">Kind</th><th class="px-3 py-2.5">Value</th><th class="px-3 py-2.5">Advice</th></tr>
              </thead>
              <tbody class="divide-y divide-slate-200/80 dark:divide-slate-800/80">
                ${lint.leads.slice(0, 40).map((l) => `
                  <tr class="hover:bg-slate-100/60 dark:hover:bg-slate-800/40">
                    <td class="px-3 py-2 font-mono text-slate-800 dark:text-slate-200">${escHtml(l.file)}:${escHtml(l.line)}</td>
                    <td class="px-3 py-2">${escHtml(l.what)}</td>
                    <td class="px-3 py-2 font-mono font-semibold text-indigo-700 dark:text-indigo-300">${escHtml(l.value)}</td>
                    <td class="px-3 py-2 font-mono text-slate-600 dark:text-slate-300">${l.token ? `${l.class === 'near-token' ? 'near ' : 'use '}${escHtml(l.token)}` : 'no matching token'}</td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>` : ''}
      </div>`
    : `<div class="glass-card rounded-2xl p-5 text-xs text-slate-500 dark:text-slate-400">No <code class="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 font-mono">ui-lint</code> scan recorded in this run.</div>`;

  container.innerHTML = `
    <div class="space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">Detector Calibration (Known-Bad &amp; Known-Good Fixtures)</h3>
        ${dh.checked_at ? `<span class="text-[11px] font-mono text-slate-400">Checked ${escHtml(dh.checked_at.replace('T', ' ').slice(0, 19))}</span>` : ''}
      </div>
      ${fixturesHtml}
    </div>
    <div class="space-y-3">
      <h3 class="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">Source Lint</h3>
      ${lintHtml}
    </div>`;
}

// Apply incoming DashboardState snapshot with live check-off detection
function applyState(nextState) {
  if (!nextState) return;
  const newlyChecked = [];
  for (const iss of nextState.issues || []) {
    const prev = appState.prevStatusByCause.get(iss.cause);
    if (appState.hasHydrated && prev && prev !== 'verified_fixed' && iss.pm_status === 'verified_fixed') {
      newlyChecked.push(iss);
      appState.justCheckedOff.add(iss.cause);
      setTimeout(() => appState.justCheckedOff.delete(iss.cause), 2400);
    }
    appState.prevStatusByCause.set(iss.cause, iss.pm_status);
  }

  appState.data = nextState;
  appState.hasHydrated = true;

  renderHeader(nextState);
  renderKpis(nextState);
  renderChecklist(nextState);
  renderMatrix(nextState);
  renderLedger(nextState);
  renderInbox(nextState);
  renderCalibration(nextState);

  for (const iss of newlyChecked) {
    showToast(`✓ Checked off: ${iss.title} (Independent Checker Verified)`, 'emerald');
  }
}

// SSE connection with status indicator (Matches pm_ui.html Live emerald pill)
function connectSse() {
  const pill = $('hdr-sse');
  const dot = $('hdr-sse-dot');
  const txt = $('hdr-sse-text');
  const setStatus = (mode) => {
    if (mode === 'live') {
      if (pill) pill.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30';
      dot.className = 'w-2 h-2 rounded-full bg-emerald-400 mqa-live-dot';
      txt.textContent = 'Live';
    } else if (mode === 'reconnecting') {
      if (pill) pill.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-full bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30';
      dot.className = 'w-2 h-2 rounded-full bg-amber-400';
      txt.textContent = 'Reconnecting…';
    } else {
      if (pill) pill.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-full bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30';
      dot.className = 'w-2 h-2 rounded-full bg-rose-500';
      txt.textContent = 'Offline';
    }
  };

  // Immediate initial state load
  fetch('/api/state')
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => { if (data) applyState(data); })
    .catch(() => {});

  if (typeof EventSource === 'undefined') {
    setStatus('offline');
    return;
  }

  const es = new EventSource('/api/events');
  es.addEventListener('open', () => setStatus('live'));
  es.addEventListener('state', (ev) => {
    setStatus('live');
    try { applyState(JSON.parse(ev.data)); } catch {}
  });
  es.addEventListener('error', () => {
    setStatus(es.readyState === EventSource.CLOSED ? 'offline' : 'reconnecting');
  });
}

// Wire static toolbar controls
function wireControls() {
  document.querySelectorAll('.mqa-tab').forEach((btn) => {
    btn.addEventListener('click', () => setActiveTab(btn.dataset.tab));
  });

  $('hdr-integrity-btn')?.addEventListener('click', () => setActiveTab('ledger'));
  $('kpi-baseline-card')?.addEventListener('click', () => setActiveTab('matrix'));

  document.querySelectorAll('[data-rank-shortcut]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.filters.rank = btn.dataset.rankShortcut;
      $('filter-rank').value = appState.filters.rank;
      setActiveTab('checklist');
      renderChecklist(appState.data);
    });
  });

  document.querySelectorAll('[data-filter-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.filters.status = btn.dataset.filterStatus;
      document.querySelectorAll('[data-filter-status]').forEach((b) => {
        b.className = `mqa-pill ${b === btn ? PILL_ACTIVE_CLS : PILL_IDLE_CLS}`;
      });
      renderChecklist(appState.data);
    });
  });

  $('filter-pillar')?.addEventListener('change', (e) => {
    appState.filters.pillar = e.target.value;
    renderChecklist(appState.data);
  });
  $('filter-rank')?.addEventListener('change', (e) => {
    appState.filters.rank = e.target.value;
    renderChecklist(appState.data);
  });
  $('filter-search')?.addEventListener('input', (e) => {
    appState.filters.search = e.target.value;
    renderChecklist(appState.data);
  });

  document.querySelectorAll('[data-matrix-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.matrixFilter = btn.dataset.matrixFilter;
      document.querySelectorAll('[data-matrix-filter]').forEach((b) => {
        b.className = `mqa-mpill ${b === btn ? PILL_ACTIVE_CLS : PILL_IDLE_CLS}`;
      });
      if (appState.data) renderMatrix(appState.data);
    });
  });

  document.querySelectorAll('[data-ledger-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.ledgerFilter = btn.dataset.ledgerFilter;
      document.querySelectorAll('[data-ledger-filter]').forEach((b) => {
        b.className = `mqa-lpill ${b === btn ? PILL_ACTIVE_CLS : PILL_IDLE_CLS}`;
      });
      if (appState.data) renderLedger(appState.data);
    });
  });

  $('copy-escape-btn')?.addEventListener('click', () => {
    copyText('/master-qa-loop escape', 'Copied /master-qa-loop escape command');
  });
}

document.addEventListener('DOMContentLoaded', () => {
  probeTailwind();
  initThemeToggle();
  initDrawer();
  wireControls();
  connectSse();
});
