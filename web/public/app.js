/* ==========================================================================
   Mail Cases — Standalone Liquid Glass Frontend (Zero Build / Zero CDN)
   ========================================================================== */

(function () {
  'use strict';

  // ---------- Constants & Labels ----------
  const STATUS_LABEL = {
    todo: '未开始',
    doing: '处理中',
    waiting: '等待客户',
    done: '已完成',
    muted: '已转交',
  };
  const SOURCE_LABEL = {
    email: '邮箱',
    wechat: '微信',
    qq: 'QQ',
    other: '其他',
  };
  const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
  const MAX_TOTAL_UPLOAD_BYTES = 18 * 1024 * 1024;
  const THEME_KEY = 'mc_theme';
  const LITE_KEY = 'mc_lite_mode';
  const LEFT_COLLAPSED_KEY = 'mc_left_collapsed';
  const RIGHT_COLLAPSED_KEY = 'mc_right_collapsed';

  // ---------- Inline Icons ----------
  const ICON_SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.93 4.93l1.42 1.42M17.65 17.65l1.42 1.42M2.5 12h2M19.5 12h2M4.93 19.07l1.42-1.42M17.65 6.35l1.42-1.42"/></svg>';
  const ICON_MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5a8.5 8.5 0 1 0 10.7 10.7Z"/></svg>';
  const ICON_PIN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 1 1 0 0 0 1-1V4H7v1a1 1 0 0 0 1 1 1 1 0 0 1 1 1v3.76Z"/></svg>';
  const ICON_CLIP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>';

  // ---------- App State ----------
  const state = {
    theme: 'light',
    user: null,
    statusTab: 'active',
    search: '',
    searchScope: 'all',
    sort: 'activity',
    from: '',
    to: '',
    viewMode: 'bilingual',
    cases: [],
    casesFp: '',
    detailFp: '',
    selectedId: null,
    selectedCase: null,
    selectedMessages: [],
    selectedRecords: [],
    summary: null,
    accountEmail: '',
    leftCollapsed: false,
    rightCollapsed: false,
    mobileLeftOpen: false,
    drawerRightOpen: false,
    aiHistoryByCase: new Map(),
    aiSendingCases: new Set(),
    aiClearGenByCase: new Map(),
    llmModel: '',
    llmReasoningEffort: '',
    llmModels: [],
    llmModelCaps: new Map(),
    aiModelInlineTarget: '',
    llmHasApiKey: false,
    segControls: {},
    statusSplitCtrl: null,
    pollTimer: null,
    pollInFlight: false,
    searchTimer: null,
    casesReqSeq: 0,
    casesAbort: null,
    detailReqSeq: 0,
    detailAbort: null,
    composerMode: 'create',
    composerSource: 'wechat',
    composerFiles: [],
    pendingFileReads: 0,
    pasteSeq: 0,
    confirmResolver: null,
  };

  // ---------- Helpers ----------
  function $ (id) {
    return document.getElementById(id);
  }

  function escapeHtml (value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  const ALLOWED_STATUS_SET = new Set(['todo', 'doing', 'waiting', 'done', 'muted']);
  const ALLOWED_SOURCE_SET = new Set(['email', 'wechat', 'qq', 'other']);

  function formatCompactTime (iso, sep = '-') {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    const yearPrefix = d.getFullYear() !== new Date().getFullYear() ? d.getFullYear() + sep : '';
    return yearPrefix + pad(d.getMonth() + 1) + sep + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function formatShortTime (iso) { return formatCompactTime(iso, '/'); }
  function formatBubbleTime (iso) { return formatCompactTime(iso, '-'); }

  function formatBytes (bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function isImageMime (mime, name) {
    const m = String(mime || '').toLowerCase().split(';')[0].trim();
    if (m === 'image/svg+xml') return false;
    if (m && /^image\/(png|jpeg|jpg|gif|webp|bmp)$/.test(m)) return true;
    return /\.(png|jpe?g|gif|webp|bmp)$/i.test(String(name || ''));
  }

  async function api (url, options = {}) {
    const opts = {
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(options.headers || {}) },
      method: options.method || 'GET',
      signal: options.signal,
    };
    if (options.body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(options.body);
    }
    const res = await fetch(url, opts);
    let data = null;
    const text = await res.text();
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { ok: false, error: text || ('HTTP ' + res.status) };
    }
    if (res.status === 401 && !url.startsWith('/api/auth/')) {
      showLogin('登录已过期，请重新登录', { preserveDraft: true });
      throw new Error('登录已过期，请重新登录');
    }
    return { status: res.status, ok: res.ok, data };
  }

  async function downloadWithAuth (url, fallbackName) {
    try {
      const res = await fetch(url, { credentials: 'same-origin' });
      if (res.status === 401) {
        showLogin('登录已过期，请重新登录', { preserveDraft: true });
        return;
      }
      if (!res.ok) {
        toast('导出失败（HTTP ' + res.status + '）', 'error');
        return;
      }
      const blob = await res.blob();
      const cd = res.headers.get('content-disposition') || '';
      const m = /filename\*=UTF-8''([^;]+)/i.exec(cd);
      const name = m ? decodeURIComponent(m[1]) : fallbackName;
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(objUrl), 2000);
    } catch {
      toast('导出失败，请检查网络连接', 'error');
    }
  }

  // ---------- Toast ----------
  function toast (message, kind = 'info', duration = 3000) {
    const stack = $('toast-stack');
    const el = document.createElement('div');
    el.className = 'toast ' + kind;
    el.innerHTML = '<span class="toast-dot"></span><span>' + escapeHtml(message) + '</span>';
    stack.appendChild(el);
    window.setTimeout(() => {
      el.classList.add('out');
      window.setTimeout(() => el.remove(), 220);
    }, duration);
  }
  window.__mcToast = toast;

  // ---------- Confirm Modal ----------
  function confirmDialog (title, message, okLabel = '确认') {
    return new Promise((resolve) => {
      state.confirmResolver = resolve;
      $('confirm-title').textContent = title;
      $('confirm-message').textContent = message;
      $('confirm-ok').textContent = okLabel;
      openModal('modal-confirm');
    });
  }

  function closeConfirm (result) {
    closeModal('modal-confirm');
    if (state.confirmResolver) {
      const fn = state.confirmResolver;
      state.confirmResolver = null;
      fn(result);
    }
  }

  // ---------- Theme ----------
  function applyTheme (theme) {
    state.theme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', state.theme);
    try {
      localStorage.setItem(THEME_KEY, state.theme);
    } catch {}
    const icon = state.theme === 'dark' ? ICON_SUN : ICON_MOON;
    document.querySelectorAll('.theme-icon-slot').forEach((slot) => {
      slot.innerHTML = icon;
    });
    document.querySelectorAll('[data-set-theme]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-set-theme') === state.theme);
    });
    // Force WebGL2 glass engine to re-sample new theme palette immediately
    if (!state.liteMode && window.BilalGlass && typeof window.BilalGlass.getEngine === 'function') {
      requestAnimationFrame(() => {
        try {
          const eng = window.BilalGlass.getEngine();
          if (eng && typeof eng.invalidateAll === 'function') eng.invalidateAll();
        } catch {}
      });
    }
  }

  function toggleTheme () {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark');
  }

  // ---------- Lightweight / Performance Mode (Smooth Transition + Isolated Reload) ----------
  let modeSwitchPending = false;
  function applyLiteMode (enabled, notify = false) {
    const isLite = !!enabled;
    state.liteMode = isLite;
    const root = document.documentElement;

    try {
      localStorage.setItem(LITE_KEY, isLite ? '1' : '0');
    } catch {}

    // When toggled by the user, let the iPhone switch finish sliding, fade in a soft veil,
    // and reload cleanly so Normal Mode and Lite Mode stay 100% isolated (and reopen Settings Account tab).
    if (notify) {
      if (modeSwitchPending) return;
      modeSwitchPending = true;
      const settingsToggle = $('settings-lite-toggle');
      if (settingsToggle) settingsToggle.checked = isLite;
      const settingsModal = $('modal-settings');
      try {
        if (settingsModal && !settingsModal.classList.contains('hidden')) {
          sessionStorage.setItem('mc_reopen_settings_tab', 'account');
        }
        sessionStorage.setItem('mc_mode_switching', isLite ? 'lite' : 'glass');
      } catch {}

      window.setTimeout(() => {
        let veil = document.querySelector('.mode-switch-veil');
        if (!veil) {
          veil = document.createElement('div');
          veil.className = 'mode-switch-veil';
          document.body.appendChild(veil);
        }
        void veil.offsetWidth;
        veil.classList.add('visible');
        window.setTimeout(() => {
          window.location.reload();
        }, 230);
      }, 240);
      return;
    }

    if (isLite) {
      root.setAttribute('data-lite', 'true');
      root.classList.remove('has-smooth-corners');
    } else {
      root.removeAttribute('data-lite');
    }

    const titleText = isLite
      ? '当前：轻量化模式（点击恢复液态玻璃）'
      : '轻量化模式（关闭 WebGL2 与毛玻璃特效）';
    ['btn-lite-toggle', 'login-lite-toggle'].forEach((id) => {
      const btn = $(id);
      if (!btn) return;
      btn.classList.toggle('is-active', isLite);
      btn.setAttribute('aria-pressed', String(isLite));
      btn.setAttribute('title', titleText);
    });
    const settingsToggle = $('settings-lite-toggle');
    if (settingsToggle) settingsToggle.checked = isLite;
  }

  function toggleLiteMode () {
    applyLiteMode(!state.liteMode, true);
  }

  // ---------- Modals ----------
  function openModal (id, triggerEl) {
    const el = $(id);
    if (!el) return;
    let trigger = triggerEl || null;
    if (!trigger) {
      if (id === 'modal-settings') trigger = $('btn-open-settings');
      else if (id === 'modal-composer') trigger = state.composerMode === 'append' ? $('btn-detail-more') : $('btn-new-case');
    }
    const from = id === 'modal-settings' ? 'bottom' : 'top';
    if (window.LiquidUI && typeof window.LiquidUI.openGooeyModal === 'function' && trigger) {
      window.LiquidUI.openGooeyModal(el, trigger, { from });
    } else {
      el.classList.remove('is-closing', 'hidden');
      if (window.LiquidUI && typeof window.LiquidUI.eagerInitGooeyTriggers === 'function') {
        requestAnimationFrame(() => window.LiquidUI.eagerInitGooeyTriggers(el));
      }
    }
  }

  function closeModal (id) {
    const el = $(id);
    if (!el) return;
    if (window.hideLiquidOverlay) window.hideLiquidOverlay(el, true);
    else el.classList.add('hidden');
  }

  function hidePopoverSmooth (el) {
    if (!el || el.classList.contains('hidden')) return;
    if (window.hideLiquidOverlay) window.hideLiquidOverlay(el, false);
    else el.classList.add('hidden');
  }

  function initialsOf (name) {
    const raw = String(name || '').trim();
    if (!raw) return '?';
    const parts = raw.split(/\s+/).filter(Boolean);
    if (parts.length >= 2 && /^[A-Za-z]/.test(parts[0]) && /^[A-Za-z]/.test(parts[1])) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return raw.slice(0, 2).toUpperCase();
  }

  function isOutgoingMessage (m) {
    if (!m) return false;
    if (m.direction === 'out') return true;
    const mb = String(m.mailbox || '').trim();
    if (mb && mb !== 'INBOX' && mb !== 'manual') return true;
    const myEmail = String(state.accountEmail || '').trim().toLowerCase();
    const fromAddr = String(m.fromAddr || '').trim().toLowerCase();
    return !!(myEmail && fromAddr && fromAddr === myEmail);
  }

  let sidebarResizeTimer = 0;
  function applySidebarCollapse (skipFlip = false) {
    const root = document.documentElement;
    const left = $('left-sidebar');
    const right = $('right-sidebar');

    if (!skipFlip) {
      root.setAttribute('data-sidebar-resizing', 'true');
      if (sidebarResizeTimer) {
        clearTimeout(sidebarResizeTimer);
        sidebarResizeTimer = 0;
      }
    }

    root.classList.toggle('pref-left-collapsed', !!state.leftCollapsed);
    root.classList.toggle('pref-right-collapsed', !!state.rightCollapsed);
    if (left) left.classList.toggle('is-collapsed', !!state.leftCollapsed);
    if (right) right.classList.toggle('is-collapsed', !!state.rightCollapsed);

    if (!skipFlip) {
      sidebarResizeTimer = window.setTimeout(() => {
        sidebarResizeTimer = 0;
        root.removeAttribute('data-sidebar-resizing');
        if (window.LiquidUI) {
          if (typeof window.LiquidUI.syncAllSegmented === 'function') window.LiquidUI.syncAllSegmented();
          if (typeof window.LiquidUI.mountAllGlassButtons === 'function' && $('workbench-view')) {
            window.LiquidUI.mountAllGlassButtons($('workbench-view'));
          }
        }
        if (!state.liteMode && window.BilalGlass && typeof window.BilalGlass.getEngine === 'function') {
          try {
            const eng = window.BilalGlass.getEngine();
            if (eng && typeof eng.invalidateAll === 'function') eng.invalidateAll();
          } catch {}
        }
      }, 170);
    }
  }

  function isMobileViewport () {
    return (window.innerWidth || document.documentElement.clientWidth || 1280) < 768;
  }

  function isTabletOrMobileViewport () {
    return (window.innerWidth || document.documentElement.clientWidth || 1280) < 1280;
  }

  let drawerBackdropTimer = 0;
  function syncDrawerBackdrop () {
    const bd = $('drawer-backdrop');
    if (!bd) return;
    const anyOpen = !!(state.mobileLeftOpen || state.drawerRightOpen);
    if (drawerBackdropTimer) {
      clearTimeout(drawerBackdropTimer);
      drawerBackdropTimer = 0;
    }
    if (anyOpen) {
      bd.classList.remove('hidden');
      requestAnimationFrame(() => {
        if (state.mobileLeftOpen || state.drawerRightOpen) bd.classList.add('is-open');
      });
    } else {
      bd.classList.remove('is-open');
      if (state.liteMode) {
        bd.classList.add('hidden');
      } else {
        drawerBackdropTimer = window.setTimeout(() => {
          drawerBackdropTimer = 0;
          if (!state.mobileLeftOpen && !state.drawerRightOpen) bd.classList.add('hidden');
        }, 220);
      }
    }
  }

  function openLeftDrawer () {
    if (!isMobileViewport()) return;
    state.drawerRightOpen = false;
    state.mobileLeftOpen = true;
    const left = $('left-sidebar');
    const right = $('right-sidebar');
    if (right) right.classList.remove('is-drawer-open');
    if (left) left.classList.add('is-drawer-open');
    syncDrawerBackdrop();
    if (window.LiquidUI) {
      requestAnimationFrame(() => {
        if (typeof window.LiquidUI.syncAllSegmented === 'function') window.LiquidUI.syncAllSegmented();
        if (typeof window.LiquidUI.mountAllGlassButtons === 'function' && left) {
          window.LiquidUI.mountAllGlassButtons(left);
        }
      });
    }
  }

  function openRightDrawer () {
    if (!isTabletOrMobileViewport()) return;
    state.mobileLeftOpen = false;
    state.drawerRightOpen = true;
    const left = $('left-sidebar');
    const right = $('right-sidebar');
    if (left) left.classList.remove('is-drawer-open');
    if (right) right.classList.add('is-drawer-open');
    syncDrawerBackdrop();
    if (window.LiquidUI && typeof window.LiquidUI.mountAllGlassButtons === 'function' && right) {
      requestAnimationFrame(() => window.LiquidUI.mountAllGlassButtons(right));
    }
  }

  function closeDrawers () {
    if (!state.mobileLeftOpen && !state.drawerRightOpen) return;
    state.mobileLeftOpen = false;
    state.drawerRightOpen = false;
    const left = $('left-sidebar');
    const right = $('right-sidebar');
    if (left) left.classList.remove('is-drawer-open');
    if (right) right.classList.remove('is-drawer-open');
    syncDrawerBackdrop();
  }

  function openSettingsTab (tab = 'mail', triggerEl = null) {
    if (isMobileViewport()) closeDrawers();
    loadSettings();
    const settingsBody = $('modal-settings') && $('modal-settings').querySelector('.modal-body-scroll');
    if (settingsBody) settingsBody.scrollTop = 0;
    openModal('modal-settings', triggerEl || $('btn-open-settings'));
    if (tab && tab in SETTINGS_TAB_ORDER) {
      switchSettingsTab(tab, false);
      if (state.segControls && state.segControls.settings) {
        state.segControls.settings.sync(tab, { instant: true });
      }
    }
    if (window.LiquidUI && typeof window.LiquidUI.syncAllSegmented === 'function') {
      requestAnimationFrame(() => window.LiquidUI.syncAllSegmented());
    }
  }

  function closeTopModal () {
    // 严格按真实视觉 Z 轴顺序每次只关闭最顶层一个浮层，避免按 Esc 同时击穿两层
    if (window.MailCasesGuide && typeof window.MailCasesGuide.isTourActive === 'function' && window.MailCasesGuide.isTourActive()) {
      window.MailCasesGuide.stopTour(true);
      return true;
    }
    if (window.LiquidUI && typeof window.LiquidUI.closeTopDropdown === 'function') {
      if (window.LiquidUI.closeTopDropdown()) return true;
    }
    const aiEffortMenu = $('ai-effort-menu');
    if (aiEffortMenu && !aiEffortMenu.classList.contains('hidden') && !aiEffortMenu.classList.contains('is-closing')) {
      closeAiEffortMenu();
      return true;
    }
    const aiModelMenu = $('ai-model-menu');
    if (aiModelMenu && !aiModelMenu.classList.contains('hidden') && !aiModelMenu.classList.contains('is-closing')) {
      if (state.aiModelInlineTarget) {
        state.aiModelInlineTarget = '';
        renderLlmModelUI();
        return true;
      }
      closeAiEffortMenu();
      hidePopoverSmooth(aiModelMenu);
      return true;
    }
    const openIds = ['modal-confirm', 'modal-image', 'modal-guide', 'modal-composer', 'modal-settings'];
    for (const id of openIds) {
      const el = $(id);
      if (el && !el.classList.contains('hidden') && !el.classList.contains('is-closing')) {
        if (id === 'modal-confirm') closeConfirm(false);
        else if (id === 'modal-guide' && window.MailCasesGuide) window.MailCasesGuide.closeModal(true);
        else {
          closeModal(id);
          if (id === 'modal-image' && $('lightbox-img')) $('lightbox-img').removeAttribute('src');
        }
        return true;
      }
    }
    if (state.mobileLeftOpen || state.drawerRightOpen) {
      closeDrawers();
      return true;
    }
    const recPanel = $('record-float-panel');
    if (recPanel && recPanel.classList.contains('open')) {
      closeRecordPanel();
      return true;
    }
    const aiPanel = $('ai-assistant-panel');
    if (aiPanel && aiPanel.classList.contains('open')) {
      closeAiPanel();
      return true;
    }
    return false;
  }

  function openRecordPanel (record = null) {
    if (!state.selectedId) return;
    closeAiPanel();
    const panel = $('record-float-panel');
    if (!panel) return;
    const isEdit = !!(record && record.id);
    $('record-panel-title').textContent = isEdit ? '编辑跟进记录' : '添加跟进记录';
    $('rec-edit-id').value = isEdit ? String(record.id) : '';
    $('rec-action').value = isEdit ? (record.action || '') : '';
    $('rec-detail').value = isEdit ? (record.detail || '') : '';
    $('rec-next').value = isEdit ? (record.nextStep || '') : '';
    const initStatus = isEdit ? (record.status || '') : '';
    $('rec-status').value = initStatus;
    if (state.statusSplitCtrl) {
      const opt = state.statusSplitCtrl.setValue(initStatus);
      $('rec-status-label').textContent = opt ? opt.textContent.trim() : '不改状态';
    } else {
      $('rec-status-label').textContent = initStatus ? (STATUS_LABEL[initStatus] || initStatus) : '不改状态';
    }
    panel.inert = false;
    if (window.LiquidUI && typeof window.LiquidUI.openGooeySurface === 'function') {
      window.LiquidUI.openGooeySurface(panel, $('btn-open-record-panel'), { from: 'bottom' });
    } else {
      panel.classList.add('open');
    }
    window.setTimeout(() => $('rec-action').focus(), 60);
  }

  function closeRecordPanel () {
    const panel = $('record-float-panel');
    if (state.statusSplitCtrl) state.statusSplitCtrl.close();
    if (!panel) return;
    panel.inert = true;
    if (!panel.classList.contains('open')) return;
    if (window.LiquidUI && typeof window.LiquidUI.closeGooeySurface === 'function') {
      window.LiquidUI.closeGooeySurface(panel, () => panel.classList.remove('open'));
    } else {
      panel.classList.remove('open');
    }
  }

  function openAiPanel () {
    if (!state.selectedId) return;
    closeRecordPanel();
    const panel = $('ai-assistant-panel');
    if (!panel) return;
    const c = state.selectedCase;
    $('ai-case-context').textContent = c
      ? '关联：' + (c.customer || '客户') + ' · ' + (c.title || '当前事项')
      : '关联当前事项上下文';
    renderAiMessages();
    renderLlmModelUI();
    if (!state.llmModels.length && state.summary && state.summary.llmConfigured) {
      fetchLlmModels({ silent: true });
    }
    panel.inert = false;
    if (window.LiquidUI && typeof window.LiquidUI.openGooeySurface === 'function') {
      window.LiquidUI.openGooeySurface(panel, $('btn-open-ai-panel'), { from: 'bottom' });
    } else {
      panel.classList.add('open');
    }
    window.setTimeout(() => $('ai-chat-input').focus(), 100);
  }

  function closeAiPanel () {
    state.aiModelInlineTarget = '';
    closeAiEffortMenu();
    hidePopoverSmooth($('ai-model-menu'));
    const panel = $('ai-assistant-panel');
    if (!panel) return;
    panel.inert = true;
    if (!panel.classList.contains('open')) return;
    if (window.LiquidUI && typeof window.LiquidUI.closeGooeySurface === 'function') {
      window.LiquidUI.closeGooeySurface(panel, () => panel.classList.remove('open'));
    } else {
      panel.classList.remove('open');
    }
  }

  function getAiHistory (caseId) {
    if (!state.aiHistoryByCase.has(caseId)) state.aiHistoryByCase.set(caseId, []);
    return state.aiHistoryByCase.get(caseId);
  }

  function renderAiMessages () {
    const el = $('ai-messages');
    if (!el) return;
    const curId = Number(state.selectedId) || 0;
    const history = curId ? getAiHistory(curId) : [];
    const sending = curId > 0 && state.aiSendingCases.has(curId);
    if ($('ai-chat-send')) $('ai-chat-send').disabled = sending;
    if (!history.length && !sending) {
      el.innerHTML =
        '<div class="ai-welcome">' +
        '<div class="ai-welcome-title">✦ 基于当前事项的专属助手</div>' +
        '<div class="ai-welcome-desc">已自动关联当前 Case 的往来邮件、AI 摘要、客户需求与内部跟进。可直接提问，或点击下方快捷指令。</div>' +
        '</div>';
      return;
    }
    let html = history.map((m) =>
      '<div class="ai-msg ai-msg-' + (m.role === 'user' ? 'user' : 'assistant') + '">' +
      '<div class="ai-msg-bubble">' + escapeHtml(m.content || '') + '</div>' +
      '</div>'
    ).join('');
    if (sending) {
      html += '<div class="ai-msg ai-msg-assistant"><div class="ai-msg-bubble is-thinking">正在思考中…</div></div>';
    }
    el.innerHTML = html;
    el.scrollTop = el.scrollHeight;
  }

  async function sendAiPrompt (text) {
    const caseId = Number(state.selectedId) || 0;
    if (!caseId || state.aiSendingCases.has(caseId)) return;
    const prompt = String(text || '').trim();
    if (!prompt) return;
    const history = getAiHistory(caseId);
    const clearGen = state.aiClearGenByCase.get(caseId) || 0;
    history.push({ role: 'user', content: prompt });
    $('ai-chat-input').value = '';
    state.aiSendingCases.add(caseId);
    renderAiMessages();
    try {
      const payload = { caseId, messages: history.slice() };
      if (state.llmModel) payload.model = state.llmModel;
      payload.reasoningEffort = modelSupportsReasoning(state.llmModel) ? normalizeEffort(state.llmReasoningEffort) : '';
      const { ok, data } = await api('/mail/chat', { method: 'POST', body: payload });
      // 若等待期间用户清空了当前会话记录，则丢弃旧回复避免串台
      if ((state.aiClearGenByCase.get(caseId) || 0) !== clearGen) return;
      if (ok && data && data.ok) {
        history.push({ role: 'assistant', content: data.reply || '（无回复内容）' });
      } else {
        history.push({ role: 'assistant', content: '⚠️ ' + ((data && data.error) || 'AI 请求失败') });
      }
    } catch (err) {
      if ((state.aiClearGenByCase.get(caseId) || 0) === clearGen) {
        history.push({ role: 'assistant', content: '⚠️ 网络或服务错误：' + (err.message || err) });
      }
    } finally {
      state.aiSendingCases.delete(caseId);
      if (Number(state.selectedId) === caseId) renderAiMessages();
    }
  }

  // ---------- Auth Views & Session Wipe ----------
  function closeAllOverlays () {
    if (window.MailCasesGuide && typeof window.MailCasesGuide.stopTour === 'function') {
      window.MailCasesGuide.stopTour(false);
    }
    ['modal-confirm', 'modal-image', 'modal-guide', 'modal-composer', 'modal-settings'].forEach((id) => {
      const el = $(id);
      if (el && !el.classList.contains('hidden')) {
        el.classList.remove('is-closing', 'is-gooey-modal');
        el.classList.add('hidden');
      }
    });
    if ($('lightbox-img')) $('lightbox-img').removeAttribute('src');
    if (window.LiquidUI && typeof window.LiquidUI.closeAllDropdowns === 'function') {
      window.LiquidUI.closeAllDropdowns();
    } else if (window.LiquidUI && typeof window.LiquidUI.closeTopDropdown === 'function') {
      for (let i = 0; i < 6 && window.LiquidUI.closeTopDropdown(); i++) {}
    }
    closeRecordPanel();
    closeAiPanel();
    closeDrawers();
  }

  function revokeComposerPreviews () {
    for (const f of state.composerFiles) {
      if (f.previewUrl && f.previewUrl.startsWith('blob:')) {
        try { URL.revokeObjectURL(f.previewUrl); } catch {}
      }
    }
  }

  function wipeClientSessionState () {
    window.clearTimeout(state.searchTimer);
    if (state.casesAbort) { try { state.casesAbort.abort(); } catch {} state.casesAbort = null; }
    if (state.detailAbort) { try { state.detailAbort.abort(); } catch {} state.detailAbort = null; }
    state.cases = [];
    state.casesFp = '';
    state.detailFp = '';
    state.selectedId = null;
    state.selectedCase = null;
    state.selectedMessages = [];
    state.selectedRecords = [];
    state.aiHistoryByCase.clear();
    state.aiSendingCases.clear();
    state.aiClearGenByCase.clear();
    revokeComposerPreviews();
    state.composerFiles = [];
    if ($('case-list')) $('case-list').innerHTML = '';
    if ($('messages-list')) $('messages-list').innerHTML = '';
  }

  function showLogin (errorMsg = '', { preserveDraft = false } = {}) {
    stopPolling();
    closeAllOverlays();
    if (!preserveDraft) wipeClientSessionState();
    state.user = null;
    if ($('login-password')) $('login-password').value = '';
    $('app-splash').classList.add('hidden');
    $('workbench-view').classList.add('hidden');
    $('login-view').classList.remove('hidden');
    const errEl = $('login-error');
    if (errorMsg) {
      errEl.textContent = errorMsg;
      errEl.classList.remove('hidden');
    } else {
      errEl.classList.add('hidden');
    }
    if (window.LiquidUI && typeof window.LiquidUI.mountAllGlassButtons === 'function') {
      requestAnimationFrame(() => window.LiquidUI.mountAllGlassButtons($('login-view')));
    }
    try {
      const m = sessionStorage.getItem('mc_mode_switching');
      if (m) {
        sessionStorage.removeItem('mc_mode_switching');
        sessionStorage.removeItem('mc_reopen_settings_tab');
        toast(m === 'lite' ? '已切换至轻量化模式' : '已恢复液态玻璃模式', 'info', 2200);
      }
    } catch {}
  }

  let skipGuideAutoOnce = false;
  function showWorkbench (user) {
    state.user = user || { username: 'admin' };
    const name = state.user.username || 'admin';
    $('user-name').textContent = name;
    $('user-avatar').textContent = name.charAt(0).toUpperCase();
    $('app-splash').classList.add('hidden');
    $('login-view').classList.add('hidden');
    $('workbench-view').classList.remove('hidden');
    if (window.LiquidUI) {
      requestAnimationFrame(() => {
        if (typeof window.LiquidUI.syncAllSegmented === 'function') window.LiquidUI.syncAllSegmented();
        if (typeof window.LiquidUI.mountAllGlassButtons === 'function') {
          window.LiquidUI.mountAllGlassButtons($('workbench-view'));
        }
      });
    }
    refreshAll(true);

    // Smoothly restore Settings -> Account tab after a Lite Mode switch reload
    let switchedMode = '';
    let reopenTab = '';
    try {
      switchedMode = sessionStorage.getItem('mc_mode_switching') || '';
      reopenTab = sessionStorage.getItem('mc_reopen_settings_tab') || '';
      sessionStorage.removeItem('mc_mode_switching');
      sessionStorage.removeItem('mc_reopen_settings_tab');
    } catch {}
    skipGuideAutoOnce = reopenTab === 'account';
    if (reopenTab === 'account') {
      requestAnimationFrame(() => {
        loadSettings();
        const modal = $('modal-settings');
        if (modal) {
          modal.classList.remove('is-closing', 'hidden');
          switchSettingsTab('account', false);
          if (state.segControls && state.segControls.settings) {
            state.segControls.settings.sync('account', { instant: true });
          }
          if (window.LiquidUI && typeof window.LiquidUI.mountAllGlassButtons === 'function') {
            requestAnimationFrame(() => window.LiquidUI.mountAllGlassButtons(modal));
          }
        }
      });
    }
    if (switchedMode) {
      toast(switchedMode === 'lite' ? '已切换至轻量化模式' : '已恢复液态玻璃模式', 'info', 2200);
    }
  }

  const SETTINGS_TAB_ORDER = { mail: 0, llm: 1, account: 2 };
  let currentSettingsTab = 'mail';
  let settingsResizeTimer = 0;
  let settingsResizeHandler = null;

  function switchSettingsTab (val, animate = true) {
    if (!val || !(val in SETTINGS_TAB_ORDER)) return;
    const modal = $('modal-settings');
    if (!modal) return;
    const body = modal.querySelector('.modal-body');
    const card = modal.querySelector('.modal-card');
    const prevTab = currentSettingsTab;
    const panels = Array.from(modal.querySelectorAll('.stab-panel'));
    const nextPanel = panels.find((p) => p.getAttribute('data-panel') === val);

    document.querySelectorAll('#settings-tabs .lg-seg-option, #settings-tabs .seg-tab').forEach((t) => {
      const k = t.getAttribute('data-stab') || t.getAttribute('data-val');
      t.classList.toggle('active', k === val);
    });

    if (prevTab === val && nextPanel && !nextPanel.classList.contains('hidden')) {
      return;
    }

    currentSettingsTab = val;
    const isReduced = document.documentElement.getAttribute('data-lite') === 'true'
      || !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const shouldAnimate = animate && !isReduced && !modal.classList.contains('hidden') && !!body;

    // Cancel any in-flight height transition cleanly (rapid tab switching)
    if (settingsResizeTimer) {
      clearTimeout(settingsResizeTimer);
      settingsResizeTimer = 0;
    }
    if (body && settingsResizeHandler) {
      body.removeEventListener('transitionend', settingsResizeHandler);
      settingsResizeHandler = null;
    }

    const fromHeight = shouldAnimate ? body.getBoundingClientRect().height : 0;

    panels.forEach((p) => {
      p.classList.remove('stab-enter-right', 'stab-enter-left');
      p.classList.toggle('hidden', p !== nextPanel);
    });

    const mountModalButtons = () => {
      if (window.LiquidUI && typeof window.LiquidUI.eagerInitGooeyTriggers === 'function') {
        requestAnimationFrame(() => window.LiquidUI.eagerInitGooeyTriggers(modal));
      }
    };

    if (shouldAnimate) {
      body.classList.remove('is-resizing');
      body.style.height = '';
      body.scrollTop = 0;
      const toHeight = body.getBoundingClientRect().height;

      let deferMount = false;
      if (Math.abs(toHeight - fromHeight) >= 1) {
        deferMount = true;
        body.style.height = fromHeight.toFixed(1) + 'px';
        void body.offsetHeight;
        body.classList.add('is-resizing');
        body.style.height = toHeight.toFixed(1) + 'px';

        const finishResize = () => {
          if (settingsResizeTimer) {
            clearTimeout(settingsResizeTimer);
            settingsResizeTimer = 0;
          }
          if (settingsResizeHandler) {
            body.removeEventListener('transitionend', settingsResizeHandler);
            settingsResizeHandler = null;
          }
          body.classList.remove('is-resizing');
          body.style.height = '';
          mountModalButtons();
        };
        settingsResizeHandler = (e) => {
          if (e.target === body && e.propertyName === 'height') finishResize();
        };
        body.addEventListener('transitionend', settingsResizeHandler);
        settingsResizeTimer = window.setTimeout(finishResize, 300);
      } else {
        body.style.height = '';
      }

      if (nextPanel) {
        const dirClass = SETTINGS_TAB_ORDER[val] >= SETTINGS_TAB_ORDER[prevTab]
          ? 'stab-enter-right'
          : 'stab-enter-left';
        void nextPanel.offsetWidth;
        nextPanel.classList.add(dirClass);
        const onAnimEnd = (e) => {
          if (e.target !== nextPanel) return;
          nextPanel.classList.remove('stab-enter-right', 'stab-enter-left');
          nextPanel.removeEventListener('animationend', onAnimEnd);
        };
        nextPanel.addEventListener('animationend', onAnimEnd);
      }

      if (!deferMount) mountModalButtons();
    } else if (body) {
      body.classList.remove('is-resizing');
      body.style.height = '';
      body.scrollTop = 0;
      mountModalButtons();
    } else {
      mountModalButtons();
    }
    if (val === 'llm' && state.llmHasApiKey && !state.llmModels.length) {
      fetchLlmModels({ silent: true });
    }
  }

  async function checkAuth () {
    try {
      const { ok, data } = await api('/api/auth/me');
      if (ok && data && data.ok !== false && data.user) {
        showWorkbench(data.user);
      } else {
        showLogin();
      }
    } catch {
      showLogin();
    }
  }

  // ---------- Summary & Polling ----------
  function renderSummary (summary) {
    if (!summary) return;
    state.summary = summary;
    if (window.MailCasesGuide) {
      if (skipGuideAutoOnce) {
        if (typeof window.MailCasesGuide.syncStatus === 'function') window.MailCasesGuide.syncStatus(summary);
      } else if (typeof window.MailCasesGuide.maybeAutoOpen === 'function') {
        window.MailCasesGuide.maybeAutoOpen(summary);
      }
    }
    if (summary.accountEmail || summary.email) {
      state.accountEmail = summary.accountEmail || summary.email || '';
    }
    if (typeof summary.llmReasoningEffort === 'string') {
      state.llmReasoningEffort = normalizeEffort(summary.llmReasoningEffort);
    }
    if (typeof summary.llmModel === 'string' && summary.llmModel) {
      state.llmModel = summary.llmModel;
      renderLlmModelUI();
    }
    const pill = $('sync-status-pill');
    const textEl = $('sync-text');
    const btnRun = $('btn-run-sync');
    if (!pill || !textEl) return;
    pill.classList.remove('is-ok', 'is-error', 'is-running');

    if (summary.running) {
      pill.classList.add('is-running');
      const run = summary.run || {};
      const phase = run.phase || '正在整理…';
      textEl.textContent = run.steps ? phase + ' (' + (run.done || 0) + '/' + run.steps + ')' : phase;
      if (btnRun) btnRun.disabled = true;
      startPolling();
    } else {
      if (btnRun) btnRun.disabled = false;
      stopPolling();
      if (summary.lastError) {
        pill.classList.add('is-error');
        textEl.textContent = '同步失败';
        pill.title = summary.lastError;
      } else if (summary.lastRunAt) {
        pill.classList.add('is-ok');
        textEl.textContent = '邮箱已同步';
        pill.title = '上次整理：' + formatShortTime(summary.lastRunAt) + (summary.lastResult ? ' · ' + summary.lastResult : '');
      } else {
        textEl.textContent = summary.configured ? '待同步邮件' : '未配置邮箱';
        pill.title = summary.configured ? '点击立即同步' : '请先在系统设置中配置邮箱';
      }
    }
  }

  function computeCasesFp (list) {
    return (Array.isArray(list) ? list : []).map((c) =>
      `${c.id}:${c.status}:${c.pinned ? 1 : 0}:${c.updatedAt || ''}:${c.lastActivityAt || ''}:${c.messageCount || 0}:${c.pendingCount || 0}:${c.title || ''}`
    ).join('|');
  }

  function computeDetailFp (c, msgs, recs) {
    if (!c) return '';
    return [
      `${c.id}:${c.status}:${c.updatedAt || ''}:${c.summary || ''}:${c.title || ''}:${c.deletedAt || ''}:${c.archivedAt || ''}`,
      (msgs || []).map((m) => `${m.id}:${m.analysisState || ''}:${(m.bodyZh || '').length}:${(m.attachNames || []).length}`).join(','),
      (recs || []).map((r) => `${r.id}:${r.at || ''}:${r.status || ''}:${r.action || ''}`).join(','),
    ].join('#');
  }

  function startPolling () {
    if (state.pollTimer) return;
    const schedule = () => {
      state.pollTimer = window.setTimeout(async () => {
        if (!state.pollTimer) return;
        if (!state.pollInFlight) {
          state.pollInFlight = true;
          try {
            const prevRunning = !!(state.summary && state.summary.running);
            const tasks = [loadSummary(), loadCases(true)];
            if (state.selectedId) tasks.push(loadCaseDetail(state.selectedId, true));
            await Promise.all(tasks);
            if (prevRunning && state.summary && !state.summary.running) {
              stopPolling();
              toast(state.summary.lastError ? '整理失败：' + state.summary.lastError : '邮件整理完成', state.summary.lastError ? 'error' : 'ok');
              return;
            }
          } catch {} finally {
            state.pollInFlight = false;
          }
        }
        if (state.pollTimer) schedule();
      }, 1800);
    };
    schedule();
  }

  function stopPolling () {
    if (state.pollTimer) {
      window.clearTimeout(state.pollTimer);
      state.pollTimer = null;
    }
    state.pollInFlight = false;
  }

  async function loadSummary () {
    const { ok, data } = await api('/mail/summary');
    if (ok && data && data.ok) {
      renderSummary(data);
    }
  }

  // ---------- Cases List ----------
  async function loadCases (silent = false) {
    if (state.casesAbort) {
      try { state.casesAbort.abort(); } catch {}
    }
    const controller = new AbortController();
    state.casesAbort = controller;
    const reqSeq = ++state.casesReqSeq;

    const params = new URLSearchParams();
    params.set('status', state.statusTab);
    if (state.search) params.set('q', state.search);
    if (state.from) params.set('from', state.from);
    if (state.to) params.set('to', state.to);
    if (state.sort) params.set('sort', state.sort);

    let res;
    try {
      res = await api('/mail/cases?' + params.toString(), { signal: controller.signal });
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      throw err;
    }
    if (reqSeq !== state.casesReqSeq) return;
    if (res.ok && res.data && res.data.ok) {
      const next = Array.isArray(res.data.cases) ? res.data.cases : [];
      const fp = computeCasesFp(next) + '::' + state.searchScope + '::' + state.search + '::' + state.statusTab;
      state.cases = next;
      if (!silent || fp !== state.casesFp) {
        state.casesFp = fp;
        renderCaseList();
      }
    }
  }

  function filterCasesByScope (list) {
    const scope = state.searchScope || 'all';
    const q = String(state.search || '').trim().toLowerCase();
    if (scope === 'all') return list;
    return list.filter((c) => {
      const src = c.source || 'email';
      if (scope === 'src_email') return src === 'email';
      if (scope === 'src_chat') return src !== 'email';
      if (!q) return true;
      if (scope === 'customer') return String(c.customer || '').toLowerCase().includes(q);
      if (scope === 'title') return String(c.title || '').toLowerCase().includes(q);
      if (scope === 'summary') return String(c.summary || '').toLowerCase().includes(q);
      if (scope === 'email_addr') return String(c.fromAddrs || '').toLowerCase().includes(q);
      return true;
    });
  }

  function renderCaseList () {
    const container = $('case-list');
    const visibleCases = filterCasesByScope(state.cases);
    const countLabel = $('case-count-label');
    if (countLabel) countLabel.textContent = visibleCases.length + ' 项';

    if (!visibleCases.length) {
      const msg = (state.search || state.searchScope !== 'all')
        ? '没有匹配的事项'
        : state.statusTab === 'deleted'
          ? '回收站是空的'
          : state.statusTab === 'done'
            ? '暂无已完成的事项'
            : '当前分类暂无事项';
      container.innerHTML = '<div class="sidebar-empty">' + escapeHtml(msg) + '</div>';
      return;
    }

    // Sort pinned items first while keeping relative order
    const ordered = visibleCases.slice().sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));

    container.innerHTML = ordered.map((c) => {
      const cid = Number(c.id) || 0;
      const pendingNum = Number(c.pendingCount) || 0;
      const isActive = cid === Number(state.selectedId);
      const st = ALLOWED_STATUS_SET.has(c.status) ? c.status : 'todo';
      const customer = c.customer || c.fromAddrs || '未知客户';
      const title = (c.title || '（无标题）').trim();
      const companyOrSub = c.fromAddrs || (SOURCE_LABEL[c.source] || '其他');
      const init = initialsOf(customer);

      return (
        '<article class="case-card' + (isActive ? ' active' : '') + '" data-case-id="' + cid + '" tabindex="0" role="button" aria-pressed="' + String(isActive) + '" title="' + escapeHtml(customer + ' · ' + title) + '">' +
        '<div class="case-avatar-wrap">' +
        '<span class="case-avatar">' + escapeHtml(init) + '</span>' +
        '<span class="case-status-dot dot-' + st + '" title="' + escapeHtml(STATUS_LABEL[st] || st) + '"></span>' +
        '</div>' +
        '<div class="case-card-body">' +
        '<div class="case-card-top">' +
        '<span class="case-card-name">' + escapeHtml(customer) + '</span>' +
        '<button type="button" class="pin-btn' + (c.pinned ? ' pinned' : '') + '" data-pin-id="' + cid + '" data-pinned="' + (c.pinned ? '1' : '0') + '" title="' + (c.pinned ? '取消置顶' : '置顶') + '">' + ICON_PIN + '</button>' +
        '</div>' +
        '<div class="case-card-title">' + escapeHtml(title) + '</div>' +
        '<div class="case-card-sub">' +
        '<span class="case-card-company">' + escapeHtml(companyOrSub) + '</span>' +
        (pendingNum > 0 ? '<span class="pending-dot" title="有 ' + pendingNum + ' 封待整理"></span>' : '') +
        '</div>' +
        '</div>' +
        '</article>'
      );
    }).join('');
  }

  // ---------- Case Detail（增量高亮 + 切换关闭跟进面板 + AbortController 防乱序串改）----------
  async function selectCase (id) {
    const nextId = Number(id);
    if (!nextId) return;
    if (nextId !== Number(state.selectedId)) {
      closeRecordPanel();
      if ($('rec-edit-id')) $('rec-edit-id').value = '';
    }
    const prevId = Number(state.selectedId);
    state.selectedId = nextId;
    const prevCard = prevId ? document.querySelector(`.case-card[data-case-id="${prevId}"]`) : null;
    if (prevCard) { prevCard.classList.remove('active'); prevCard.setAttribute('aria-pressed', 'false'); }
    const nextCard = document.querySelector(`.case-card[data-case-id="${nextId}"]`);
    if (nextCard) { nextCard.classList.add('active'); nextCard.setAttribute('aria-pressed', 'true'); }
    await loadCaseDetail(nextId);
  }

  async function loadCaseDetail (id, silent = false) {
    const targetId = Number(id);
    if (!targetId) return;
    if (state.detailAbort) {
      try { state.detailAbort.abort(); } catch {}
    }
    const controller = new AbortController();
    state.detailAbort = controller;
    const reqSeq = ++state.detailReqSeq;

    let res;
    try {
      res = await api('/mail/case?id=' + encodeURIComponent(targetId), { signal: controller.signal });
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      throw err;
    }
    if (reqSeq !== state.detailReqSeq || targetId !== Number(state.selectedId)) return;
    if (!res.ok || !res.data || !res.data.ok) {
      if (!silent) toast((res.data && res.data.error) || '加载事项详情失败', 'error');
      return;
    }
    const nextCase = res.data.case;
    const nextMsgs = Array.isArray(res.data.messages) ? res.data.messages : [];
    const nextRecs = Array.isArray(res.data.records) ? res.data.records : [];
    const fp = computeDetailFp(nextCase, nextMsgs, nextRecs);
    state.selectedCase = nextCase;
    state.selectedMessages = nextMsgs;
    state.selectedRecords = nextRecs;
    if (!silent || fp !== state.detailFp) {
      state.detailFp = fp;
      renderDetail();
      renderRightPane();
    }
  }

  function renderDetail () {
    const c = state.selectedCase;
    if (!c) {
      if ($('detail-empty')) $('detail-empty').classList.remove('hidden');
      if ($('detail-content')) $('detail-content').classList.add('hidden');
      closeRecordPanel();
      closeAiPanel();
      return;
    }
    if ($('detail-empty')) $('detail-empty').classList.add('hidden');
    if ($('detail-content')) $('detail-content').classList.remove('hidden');
    requestAnimationFrame(() => {
      if (window.LiquidUI && typeof window.LiquidUI.mountAllGlassButtons === 'function' && $('detail-content')) {
        window.LiquidUI.mountAllGlassButtons($('detail-content'));
      }
    });

    const src = ALLOWED_SOURCE_SET.has(c.source) ? c.source : 'other';
    const srcBadge = $('detail-source-badge');
    if (srcBadge) {
      srcBadge.className = 'source-badge ' + src;
      srcBadge.textContent = SOURCE_LABEL[src] || '其他';
    }

    // Read-only status pill (dot + label)
    const st = ALLOWED_STATUS_SET.has(c.status) ? c.status : 'todo';
    const stPill = $('detail-status-pill');
    if (stPill) {
      stPill.className = 'header-status-pill status-' + st;
      stPill.innerHTML = '<span class="dot dot-' + st + '"></span><span class="status-text">' + escapeHtml(STATUS_LABEL[st] || st) + '</span>';
    }

    const pendingCount = state.selectedMessages.filter((m) => m.analysisState !== 'done').length;
    const pendingEl = $('detail-pending-badge');
    if (pendingEl) {
      if (pendingCount > 0) {
        pendingEl.textContent = pendingCount + ' 封待整理';
        pendingEl.classList.remove('hidden');
      } else {
        pendingEl.classList.add('hidden');
      }
    }

    if ($('detail-title')) $('detail-title').textContent = c.title || '（无标题）';
    if ($('detail-customer')) $('detail-customer').textContent = c.customer || '未知客户';
    const emailBtn = $('detail-email');
    if (emailBtn) {
      if (c.fromAddrs) {
        emailBtn.textContent = c.fromAddrs;
        emailBtn.setAttribute('data-copy-email', c.fromAddrs);
        emailBtn.classList.remove('hidden');
      } else {
        emailBtn.textContent = '';
        emailBtn.removeAttribute('data-copy-email');
        emailBtn.classList.add('hidden');
      }
    }

    // More dropdown menu (preserves append, complete/reopen, restore, soft/hard delete)
    const isDeleted = !!c.deletedAt;
    const isMuted = c.status === 'muted';
    const isDone = (!!c.archivedAt || c.status === 'done') && !isMuted;
    const moreMenu = $('detail-more-menu');
    if (moreMenu) {
      // 保留 .dd-glide-pill 与 WebGL2 popup 画布节点，避免每次渲染销毁悬浮滑块与毛玻璃表面
      Array.from(moreMenu.children).forEach((child) => {
        if (
          child.classList.contains('dd-glide-pill') ||
          child.classList.contains('bilal-popup-surface-canvas') ||
          child.hasAttribute('data-glass-hold') ||
          child.hasAttribute('data-glass-card-shadow')
        ) return;
        child.remove();
      });
      let menuHtml = '';
      if (isDeleted) {
        menuHtml =
          '<button type="button" class="dropdown-item" data-case-action="restore">恢复事项</button>' +
          '<button type="button" class="dropdown-item danger" data-case-action="hard-delete">彻底删除</button>';
      } else if (isMuted) {
        menuHtml =
          '<button type="button" class="dropdown-item" data-case-action="append">追加消息 / 截图</button>' +
          '<button type="button" class="dropdown-item" data-case-action="reopen">恢复追踪</button>' +
          '<div class="dropdown-divider"></div>' +
          '<button type="button" class="dropdown-item danger" data-case-action="soft-delete">移入回收站</button>';
      } else {
        menuHtml =
          '<button type="button" class="dropdown-item" data-case-action="append">追加消息 / 截图</button>' +
          '<button type="button" class="dropdown-item" data-case-action="' + (isDone ? 'reopen' : 'complete') + '">' +
          (isDone ? '重新打开' : '标记完成') + '</button>' +
          (!isDone ? '<button type="button" class="dropdown-item" data-case-action="mute">停止追踪 / 已转交</button>' : '') +
          '<div class="dropdown-divider"></div>' +
          '<button type="button" class="dropdown-item danger" data-case-action="soft-delete">移入回收站</button>';
      }
      moreMenu.insertAdjacentHTML('beforeend', menuHtml);
    }

    // Dock meta text
    const dockMeta = $('dock-meta-text');
    if (dockMeta) {
      const msgCount = state.selectedMessages.length;
      const lastIso = c.lastActivityAt || (state.selectedMessages.length ? state.selectedMessages[state.selectedMessages.length - 1].receivedAt : '');
      dockMeta.textContent = msgCount + ' 条往来' + (lastIso ? ' · 最近更新 ' + formatBubbleTime(lastIso) : '');
    }

    // Sync AI assistant context subtitle if open
    const aiSub = $('ai-case-context');
    if (aiSub) aiSub.textContent = '关联：' + (c.customer || '客户') + ' · ' + (c.title || '当前事项');

    renderMessages();
    if (state.segControls.lang) state.segControls.lang.sync(state.viewMode, { instant: true });
    if ($('ai-assistant-panel') && $('ai-assistant-panel').classList.contains('open')) {
      renderAiMessages();
    }
  }

  function renderMessages () {
    const msgs = state.selectedMessages;
    const recs = state.selectedRecords;
    const canSplit = msgs.length > 1;
    const mode = state.viewMode;

    const listEl = $('messages-list');
    if (!listEl) return;
    listEl.dataset.viewMode = mode || 'bilingual';

    // Merge messages + internal records chronologically (oldest -> newest)
    const items = [];
    msgs.forEach((m, idx) => items.push({ type: 'msg', time: new Date(m.receivedAt || 0).getTime() || 0, seq: idx, data: m }));
    recs.forEach((r, idx) => items.push({ type: 'rec', time: new Date(r.at || 0).getTime() || 0, seq: msgs.length + idx, data: r }));
    items.sort((a, b) => a.time - b.time || a.seq - b.seq);

    if (!items.length) {
      listEl.innerHTML = '<div class="stream-empty-pill">暂无往来消息或跟进记录</div>';
      return;
    }

    const custName = state.selectedCase ? (state.selectedCase.customer || '客户') : '客户';
    const custInitial = initialsOf(custName);

    listEl.innerHTML = items.map((item) => {
      if (item.type === 'rec') {
        const r = item.data;
        const rid = Number(r.id) || 0;
        const kindLabel = r.kind === 'status' ? '状态变更' : '内部跟进';
        return (
          '<div class="flow-row flow-center">' +
          '<div class="lg-log-card">' +
          '<div class="log-card-head">' +
          '<div class="log-card-meta">' +
          '<span class="log-badge">' + escapeHtml(kindLabel) + '</span>' +
          '<span class="log-time tabular">' + escapeHtml(formatBubbleTime(r.at)) + '</span>' +
          '</div>' +
          '<div class="log-card-actions">' +
          (r.kind !== 'status' ? '<button type="button" class="log-action-btn" data-edit-record="' + rid + '">编辑</button>' : '') +
          '<button type="button" class="log-action-btn danger" data-del-record="' + rid + '" title="删除此记录">×</button>' +
          '</div>' +
          '</div>' +
          '<div class="log-action-text">' + escapeHtml(r.action || '') + '</div>' +
          (r.detail ? '<div class="log-detail-text">' + escapeHtml(r.detail) + '</div>' : '') +
          (r.nextStep ? '<div class="log-next-text">→ 下一步：' + escapeHtml(r.nextStep) + '</div>' : '') +
          '</div>' +
          '</div>'
        );
      }

      const m = item.data;
      const mid = Number(m.id) || 0;
      const out = isOutgoingMessage(m);
      const hasZh = !!(m.bodyZh && m.bodyZh.trim());
      const hasOrig = !!(m.bodyText && m.bodyText.trim());

      let bodyHtml = '';
      if (out) {
        bodyHtml = '<p class="bubble-text">' + escapeHtml(hasOrig ? m.bodyText : (m.bodyZh || '（无正文）')) + '</p>';
      } else if (hasOrig && hasZh) {
        // 同时渲染双层并用 CSS [data-view-mode] 零 DOM 重建瞬时切换对照/中文/原文
        bodyHtml =
          '<p class="bubble-text bubble-orig">' + escapeHtml(m.bodyText) + '</p>' +
          '<div class="bubble-divider"></div>' +
          '<p class="bubble-text bubble-text-zh bubble-zh">' + escapeHtml(m.bodyZh) + '</p>';
      } else {
        bodyHtml = '<p class="bubble-text">' + escapeHtml(hasOrig ? m.bodyText : (m.bodyZh || '（无正文）')) + '</p>';
      }

      const storedAtts = Array.isArray(m.attachments) ? m.attachments : [];
      const mailNames = Array.isArray(m.attachNames) ? m.attachNames : [];
      let attHtml = '';
      if (storedAtts.length) {
        attHtml = '<div class="bubble-att-row">' + storedAtts.map((a) => {
          const url = '/mail/file?id=' + encodeURIComponent(a.id);
          if (isImageMime(a.mime, a.name)) {
            return '<button type="button" class="attach-chip" data-preview-url="' + escapeHtml(url) + '" data-preview-name="' + escapeHtml(a.name || '图片') + '">' +
              ICON_CLIP + '<span>' + escapeHtml(a.name || '图片') + '</span></button>';
          }
          return '<a class="attach-chip" href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer" download>' +
            ICON_CLIP + '<span>' + escapeHtml(a.name || '附件') + '</span></a>';
        }).join('') + '</div>';
      } else if (mailNames.length) {
        const visibleCount = 3;
        const hasExtra = mailNames.length > visibleCount;
        const chipsHtml = mailNames.map((n, idx) =>
          '<span class="attach-chip attach-chip-static' + (idx >= visibleCount ? ' attach-extra hidden' : '') + '">' + ICON_CLIP + '<span>' + escapeHtml(n) + '</span></span>'
        ).join('');
        const toggleHtml = hasExtra
          ? '<button type="button" class="attach-chip attach-toggle-btn" data-toggle-atts="' + (mailNames.length - visibleCount) + '">+其余 ' + (mailNames.length - visibleCount) + ' 个附件</button>'
          : '';
        attHtml = '<div class="bubble-att-row">' + chipsHtml + toggleHtml + '</div>';
      }

      const warnHtml = m.analysisState === 'failed'
        ? '<div class="bubble-warn">AI 整理失败：' + escapeHtml(m.analysisError || '未知错误') + '</div>'
        : '';

      const actionsHtml =
        '<div class="bubble-hover-actions">' +
        (canSplit ? '<button type="button" class="bubble-mini-btn" data-split-msg="' + mid + '" title="拆出为独立 Case">拆出</button>' : '') +
        '<button type="button" class="bubble-mini-btn danger" data-delete-msg="' + mid + '" title="删除此消息">删除</button>' +
        '</div>';

      const timePill = '<span class="lg-time-pill tabular">' + escapeHtml(formatBubbleTime(m.receivedAt)) + '</span>';

      if (out) {
        return (
          '<div class="flow-row flow-out">' +
          '<div class="bubble-side">' + actionsHtml + timePill + '</div>' +
          '<article class="lg-bubble-out">' + bodyHtml + attHtml + warnHtml + '</article>' +
          '<span class="flow-avatar flow-avatar-me" title="我方回复">我</span>' +
          '</div>'
        );
      }

      const msgInit = initialsOf(m.fromName || m.fromAddr || custInitial);
      return (
        '<div class="flow-row flow-in">' +
        '<span class="flow-avatar" title="' + escapeHtml([m.fromName, m.fromAddr].filter(Boolean).join(' ')) + '">' + escapeHtml(msgInit) + '</span>' +
        '<article class="lg-bubble-in">' + warnHtml + bodyHtml + attHtml + '</article>' +
        '<div class="bubble-side">' + actionsHtml + timePill + '</div>' +
        '</div>'
      );
    }).join('');
  }

  // ---------- Right Sidebar (Pure Read-Only Intelligence Reference) ----------
  function renderRightPane () {
    const c = state.selectedCase;
    if (!c) {
      if ($('right-empty')) $('right-empty').classList.remove('hidden');
      if ($('right-content')) $('right-content').classList.add('hidden');
      return;
    }
    if ($('right-empty')) $('right-empty').classList.add('hidden');
    if ($('right-content')) $('right-content').classList.remove('hidden');
    requestAnimationFrame(() => {
      if (window.LiquidUI && typeof window.LiquidUI.mountAllGlassButtons === 'function' && $('right-content')) {
        window.LiquidUI.mountAllGlassButtons($('right-content'));
      }
    });

    const pendingCount = state.selectedMessages.filter((m) => m.analysisState !== 'done').length;
    const summaryEl = $('detail-summary');
    if (summaryEl) {
      summaryEl.textContent = c.summary || (pendingCount > 0 ? '尚未完成 AI 整理，点击「重新提炼」生成摘要与需求。' : '暂无摘要内容。');
    }

    // Pure read-only asks reference cards (no checkboxes, no deadlines, no owner tags)
    const asks = Array.isArray(c.asks) ? c.asks : [];
    const asksEl = $('detail-asks');
    if (asksEl) {
      if (!asks.length) {
        asksEl.innerHTML = '<li class="intel-empty">暂无提取到的客户需求</li>';
      } else {
        asksEl.innerHTML = asks.map((a) =>
          '<li class="intel-ask-card">' +
          '<span class="intel-dot" aria-hidden="true"></span>' +
          '<span class="intel-card-text">' + escapeHtml(typeof a === 'string' ? a : (a.text || '')) + '</span>' +
          '</li>'
        ).join('');
      }
    }

    // Pure read-only numbered suggestion cards
    const sugs = Array.isArray(c.suggestions) ? c.suggestions : [];
    const sugsEl = $('detail-suggestions');
    if (sugsEl) {
      if (!sugs.length) {
        sugsEl.innerHTML = '<li class="intel-empty">暂无处理建议</li>';
      } else {
        sugsEl.innerHTML = sugs.map((s, idx) =>
          '<li class="intel-sug-card">' +
          '<span class="intel-num tabular">' + (idx + 1) + '</span>' +
          '<span class="intel-card-text">' + escapeHtml(typeof s === 'string' ? s : (s.text || '')) + '</span>' +
          '</li>'
        ).join('');
      }
    }
  }

  async function refreshAll (keepSelection = true) {
    await Promise.all([loadSummary(), loadCases(true)]);
    if (keepSelection && state.selectedId) {
      await loadCaseDetail(state.selectedId, true);
    } else if (state.cases.length) {
      await selectCase(state.cases[0].id);
    } else {
      state.selectedId = null;
      state.selectedCase = null;
      state.selectedMessages = [];
      state.selectedRecords = [];
      renderDetail();
      renderRightPane();
    }
  }

  // ---------- Composer (Create / Append — URL.createObjectURL 零拷贝预览 + 读取计数锁) ----------
  function openComposer (mode, triggerEl) {
    state.composerMode = mode;
    revokeComposerPreviews();
    state.composerFiles = [];
    state.pendingFileReads = 0;
    state.composerSource = 'wechat';
    $('composer-title').textContent = mode === 'append' ? '追加消息' : '新建事项（微信 / QQ / 其他）';
    const prevSubmitText = $('composer-submit').textContent;
    const nextSubmitText = mode === 'append' ? '追加到当前事项' : '保存事项';
    $('composer-submit').textContent = nextSubmitText;
    $('composer-title-wrap').classList.toggle('hidden', mode === 'append');
    $('composer-customer').value = mode === 'append' && state.selectedCase ? (state.selectedCase.customer || '') : '';
    $('composer-input-title').value = '';
    $('composer-text').value = '';
    $('composer-files').value = '';
    renderComposerFiles();
    document.querySelectorAll('#composer-source-pills .pill-choice').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-source') === state.composerSource);
    });
    openModal('modal-composer', triggerEl);
    if (prevSubmitText !== nextSubmitText) {
      window.setTimeout(() => {
        const sub = $('composer-submit');
        if (sub && sub._lgGooey && typeof sub._lgGooey.refresh === 'function') {
          sub._lgGooey.refresh();
        }
      }, 220);
    }
  }

  function uniqueUploadName (file) {
    const raw = String((file && file.name) || '').trim();
    if (raw && raw.toLowerCase() !== 'image.png') return raw;
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    state.pasteSeq += 1;
    return `截图-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${state.pasteSeq}.png`;
  }

  function addFilesToComposer (fileList) {
    const files = Array.from(fileList || []);
    let runningTotal = state.composerFiles.reduce((acc, f) => acc + (Number(f.size) || 0), 0);
    for (const file of files) {
      if (file.size > MAX_UPLOAD_BYTES) {
        toast('单个文件不能超过 12MB：' + (file.name || ''), 'warn');
        continue;
      }
      if (runningTotal + file.size > MAX_TOTAL_UPLOAD_BYTES) {
        toast('总附件大小超过 18MB 上限，请分批添加', 'warn');
        continue;
      }
      runningTotal += file.size;
      const previewUrl = isImageMime(file.type, file.name) ? URL.createObjectURL(file) : '';
      const fileName = uniqueUploadName(file);
      state.pendingFileReads += 1;
      const reader = new FileReader();
      reader.onload = () => {
        state.pendingFileReads = Math.max(0, state.pendingFileReads - 1);
        const result = String(reader.result || '');
        const commaIdx = result.indexOf(',');
        const base64 = commaIdx >= 0 ? result.slice(commaIdx + 1) : result;
        state.composerFiles.push({
          name: fileName,
          mime: file.type || 'application/octet-stream',
          size: file.size,
          data: base64,
          previewUrl,
        });
        renderComposerFiles();
      };
      reader.onerror = () => {
        state.pendingFileReads = Math.max(0, state.pendingFileReads - 1);
        if (previewUrl) { try { URL.revokeObjectURL(previewUrl); } catch {} }
        toast('读取附件失败：' + fileName, 'error');
      };
      reader.readAsDataURL(file);
    }
  }

  function renderComposerFiles () {
    const el = $('composer-file-list');
    el.innerHTML = state.composerFiles.map((f, idx) =>
      '<span class="pending-file-chip">' +
      (f.previewUrl ? '<img class="pending-file-thumb" src="' + escapeHtml(f.previewUrl) + '" alt="">' : ICON_CLIP) +
      '<span>' + escapeHtml(f.name) + ' (' + formatBytes(f.size) + ')</span>' +
      '<button type="button" class="pending-file-remove" data-rm-file="' + idx + '" title="移除">×</button>' +
      '</span>'
    ).join('');
  }

  // ---------- Settings ----------
  async function loadSettings () {
    $('mail-test-result').classList.add('hidden');
    $('llm-test-result').classList.add('hidden');
    try {
      const { ok, data } = await api('/mail/settings');
      if (ok && data && data.ok) {
        $('set-imap-host').value = data.imapHost || 'imap.qiye.163.com';
        $('set-imap-port').value = data.imapPort || 993;
        $('set-email').value = data.email || '';
        $('set-auth-code').value = '';
        $('set-auth-code').placeholder = data.hasAuthCode
          ? ('已保存：' + (data.authCodeMasked || '****') + '（留空保持不变）')
          : '请输入客户端授权码';
        $('set-sync-days').value = data.syncDays || 14;
        $('set-schedule-time').value = data.scheduleTime || '08:30';
        if ($('set-internal-domains')) $('set-internal-domains').value = data.internalDomains || '';
        if (data.llm) applyLlmFields(data.llm);
      }
    } catch {}
  }

  const EFFORT_LABELS = {
    '': '默认',
    low: '低',
    medium: '中',
    high: '高',
  };
  const EFFORT_OPTIONS = [
    { value: '', label: '默认', desc: '使用模型默认强度' },
    { value: 'low', label: '低', desc: '快速响应 · 轻量推理' },
    { value: 'medium', label: '中', desc: '速度与深度均衡' },
    { value: 'high', label: '高', desc: '深度思考 · 复杂分析' },
  ];
  const REASONING_MODEL_PATTERNS = [
    /\bo[134](?:-|$)/i,
    /\bgpt-5/i,
    /\bdeepseek-(?:r1|reasoner|v4|pro)/i,
    /deepseek.*(?:r1|reasoner|pro|think)/i,
    /\bgemini-(?:2\.5|3)/i,
    /thinking/i,
    /\bclaude-(?:3[.-]7|4|sonnet-4|opus-4)/i,
    /\bqwq\b/i,
    /\bqwen3/i,
    /\bgrok-3-mini/i,
  ];
  let aiEffortTargetModel = '';
  let aiEffortCloseTimer = 0;

  function normalizeEffort (value) {
    const v = String(value ?? '').trim().toLowerCase();
    return (v === 'low' || v === 'medium' || v === 'high') ? v : '';
  }

  function modelSupportsReasoning (modelName) {
    const id = String(modelName || '').trim();
    if (!id) return false;
    if (state.llmModelCaps && state.llmModelCaps.has(id)) {
      return !!state.llmModelCaps.get(id);
    }
    return REASONING_MODEL_PATTERNS.some((re) => re.test(id));
  }

  function isAiMenuVisible (el) {
    return !!(el && !el.classList.contains('hidden') && !el.classList.contains('is-closing'));
  }

  function closeAiEffortMenu () {
    const sub = $('ai-effort-menu');
    aiEffortTargetModel = '';
    const menuEl = $('ai-model-menu');
    if (menuEl) {
      menuEl.querySelectorAll('.dropdown-item.is-sub-active').forEach((item) => item.classList.remove('is-sub-active'));
    }
    if (!sub || sub.classList.contains('hidden')) return;
    if (aiEffortCloseTimer) {
      clearTimeout(aiEffortCloseTimer);
      aiEffortCloseTimer = 0;
    }
    if (document.documentElement.getAttribute('data-lite') === 'true') {
      sub.classList.remove('is-closing');
      sub.classList.add('hidden');
      return;
    }
    if (sub.classList.contains('is-closing')) return;
    sub.classList.add('is-closing');
    aiEffortCloseTimer = window.setTimeout(() => {
      aiEffortCloseTimer = 0;
      sub.classList.remove('is-closing');
      sub.classList.add('hidden');
    }, 155);
  }

  function openAiEffortMenu (modelName, anchorItem) {
    const menuEl = $('ai-model-menu');
    const sub = $('ai-effort-menu');
    const wrap = menuEl ? menuEl.closest('.ai-model-dd-wrap') : null;
    if (!menuEl || !sub || !wrap || !anchorItem) return;

    if (aiEffortCloseTimer) {
      clearTimeout(aiEffortCloseTimer);
      aiEffortCloseTimer = 0;
    }

    aiEffortTargetModel = modelName;
    const isCurrentModel = modelName === state.llmModel;
    const activeEffort = isCurrentModel ? normalizeEffort(state.llmReasoningEffort) : '';

    menuEl.querySelectorAll('.dropdown-item.is-sub-active').forEach((item) => item.classList.remove('is-sub-active'));
    anchorItem.classList.add('is-sub-active');

    Array.from(sub.children).forEach((child) => {
      if (
        child.classList.contains('dd-glide-pill') ||
        child.classList.contains('bilal-popup-surface-canvas') ||
        child.hasAttribute('data-glass-hold') ||
        child.hasAttribute('data-glass-card-shadow')
      ) return;
      child.remove();
    });
    const optsHtml = EFFORT_OPTIONS.map((opt) => {
      const selected = opt.value === activeEffort && isCurrentModel;
      return (
        '<button type="button" class="dropdown-item ai-effort-option' + (selected ? ' is-selected' : '') + '" data-ai-effort="' + escapeHtml(opt.value) + '">' +
        '<span class="ai-effort-text">' +
        '<span class="ai-effort-label">' + escapeHtml(opt.label) + '</span>' +
        '<span class="ai-effort-desc">' + escapeHtml(opt.desc) + '</span>' +
        '</span>' +
        (selected ? '<span class="model-check">✓</span>' : '') +
        '</button>'
      );
    }).join('');
    sub.insertAdjacentHTML(
      'beforeend',
      '<div class="ai-effort-head">思考强度</div>' + optsHtml
    );

    if (window.LiquidUI && typeof window.LiquidUI.attachMenuHoverGlide === 'function') {
      window.LiquidUI.attachMenuHoverGlide(sub, '.dropdown-item');
    }

    // Measure & position (prefer right, auto-flip left if viewport space is insufficient)
    sub.classList.remove('is-closing', 'hidden');
    sub.style.visibility = 'hidden';
    sub.style.left = '0px';
    sub.style.top = '0px';

    const menuRect = menuEl.getBoundingClientRect();
    const itemRect = anchorItem.getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    const subRect = sub.getBoundingClientRect();
    const subW = Math.max(162, subRect.width || 162);
    const subH = Math.max(120, subRect.height || 180);
    const gap = 8;
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    const vh = window.innerHeight || document.documentElement.clientHeight || 720;

    const hostPanel = $('ai-assistant-panel') || $('center-pane');
    const hostRect = hostPanel ? hostPanel.getBoundingClientRect() : null;
    const boundLeft = Math.max(12, hostRect ? hostRect.left + 10 : 12);
    const boundRight = Math.min(vw - 12, hostRect ? hostRect.right - 10 : vw - 12);
    const boundTop = Math.max(12, hostRect ? hostRect.top + 10 : 12);
    const boundBottom = Math.min(vh - 12, hostRect ? hostRect.bottom - 10 : vh - 12);

    const spaceRight = boundRight - menuRect.right;
    const spaceLeft = menuRect.left - boundLeft;

    // On mobile or narrow viewports where neither side fits a floating sub-popover,
    // switch to inline thinking-effort options directly inside #ai-model-menu.
    if (isMobileViewport() || (spaceRight < subW + gap && spaceLeft < subW + gap)) {
      closeAiEffortMenu();
      state.aiModelInlineTarget = modelName;
      renderLlmModelUI();
      if (window.LiquidUI && typeof window.LiquidUI.clampPopoverToViewport === 'function') {
        requestAnimationFrame(() => window.LiquidUI.clampPopoverToViewport(menuEl));
      }
      return;
    }

    const side = spaceRight >= subW + gap ? 'right' : 'left';
    const rawLeft = side === 'right'
      ? (menuRect.right - wrapRect.left + gap)
      : (menuRect.left - wrapRect.left - subW - gap);
    const minLeft = boundLeft - wrapRect.left;
    const maxLeft = Math.max(minLeft, boundRight - subW - wrapRect.left);
    const clampedLeft = Math.max(minLeft, Math.min(maxLeft, rawLeft));
    const clampedTopViewport = Math.max(boundTop, Math.min(boundBottom - subH, itemRect.top));
    const topPos = clampedTopViewport - wrapRect.top;

    sub.setAttribute('data-side', side);
    sub.style.left = Math.round(clampedLeft) + 'px';
    sub.style.top = Math.round(topPos) + 'px';
    sub.style.visibility = '';
  }

  function renderLlmModelUI () {
    const current = state.llmModel || ($('set-llm-model') ? $('set-llm-model').value.trim() : '');
    const effort = normalizeEffort(state.llmReasoningEffort);
    const currentSupports = modelSupportsReasoning(current);
    const labelEl = $('ai-model-label');
    if (labelEl) {
      labelEl.textContent = current || '选择模型';
    }
    const badgeEl = $('ai-effort-badge');
    if (badgeEl) {
      if (current && currentSupports && effort) {
        badgeEl.textContent = EFFORT_LABELS[effort] || '';
        badgeEl.classList.remove('hidden');
      } else {
        badgeEl.textContent = '';
        badgeEl.classList.add('hidden');
      }
    }
    const chipsEl = $('llm-model-chips');
    if (chipsEl) {
      if (!state.llmModels.length) {
        chipsEl.innerHTML = '';
        chipsEl.classList.add('hidden');
      } else {
        const inputVal = $('set-llm-model') ? $('set-llm-model').value.trim() : current;
        chipsEl.innerHTML = state.llmModels.map((m) =>
          '<button type="button" class="llm-model-chip' + (m === inputVal ? ' active' : '') + '" data-pick-model="' + escapeHtml(m) + '">' + escapeHtml(m) + '</button>'
        ).join('');
        chipsEl.classList.remove('hidden');
      }
    }
    const menuEl = $('ai-model-menu');
    if (menuEl) {
      const items = state.llmModels.map((m) => {
        const isCurrent = m === current;
        const hasReasoning = modelSupportsReasoning(m);
        const isSubActive = aiEffortTargetModel === m && isAiMenuVisible($('ai-effort-menu'));
        const rightParts = [];
        if (isCurrent && hasReasoning && effort) {
          rightParts.push('<span class="model-effort-pill">' + escapeHtml(EFFORT_LABELS[effort]) + '</span>');
        }
        if (isCurrent) {
          rightParts.push('<span class="model-check">✓</span>');
        }
        if (hasReasoning) {
          rightParts.push('<span class="model-sub-arrow" aria-hidden="true">›</span>');
        }
        return (
          '<button type="button" class="dropdown-item' +
          (isCurrent ? ' is-selected' : '') +
          (isSubActive ? ' is-sub-active' : '') +
          '" data-ai-select-model="' + escapeHtml(m) + '"' +
          (hasReasoning ? ' data-has-reasoning="1" aria-haspopup="menu"' : '') +
          '>' +
          '<span class="model-item-name">' + escapeHtml(m) + '</span>' +
          '<span class="model-item-right">' + rightParts.join('') + '</span>' +
          '</button>'
        );
      }).join('');
      const emptyHint = !state.llmModels.length
        ? '<div class="dropdown-item" style="pointer-events:none;opacity:0.65;">暂未获取到模型列表</div>'
        : '';
      Array.from(menuEl.children).forEach((child) => {
        if (
          child.classList.contains('bilal-popup-surface-canvas') ||
          child.classList.contains('dd-glide-pill') ||
          child.hasAttribute('data-glass-hold') ||
          child.hasAttribute('data-glass-card-shadow')
        ) {
          return;
        }
        child.remove();
      });
      if (state.aiModelInlineTarget) {
        const target = state.aiModelInlineTarget;
        const isCurrentTarget = target === current;
        const activeEffort = isCurrentTarget ? effort : '';
        const effortHtml = EFFORT_OPTIONS.map((opt) => {
          const selected = opt.value === activeEffort && isCurrentTarget;
          return (
            '<button type="button" class="dropdown-item ai-effort-option' + (selected ? ' is-selected' : '') + '" data-ai-inline-effort="' + escapeHtml(opt.value) + '">' +
            '<span class="ai-effort-text">' +
            '<span class="ai-effort-label">' + escapeHtml(opt.label) + '</span>' +
            '<span class="ai-effort-desc">' + escapeHtml(opt.desc) + '</span>' +
            '</span>' +
            (selected ? '<span class="model-check">✓</span>' : '') +
            '</button>'
          );
        }).join('');
        menuEl.insertAdjacentHTML(
          'beforeend',
          '<button type="button" class="dropdown-item ai-effort-back-btn" data-ai-effort-back="1">' +
          '<span class="ai-effort-back-arrow" aria-hidden="true">‹</span>' +
          '<span>返回模型列表</span>' +
          '</button>' +
          '<div class="ai-effort-model-tag">' + escapeHtml(target) + ' · 思考强度</div>' +
          effortHtml
        );
      } else {
        menuEl.insertAdjacentHTML(
          'beforeend',
          items + emptyHint +
          '<div class="dropdown-divider"></div>' +
          '<button type="button" class="dropdown-item" data-ai-refresh-models="1">刷新模型列表</button>'
        );
      }
      if (!menuEl.classList.contains('hidden')) {
        if (window.LiquidUI && typeof window.LiquidUI.clampPopoverToViewport === 'function') {
          window.LiquidUI.clampPopoverToViewport(menuEl);
        }
        const btn = $('btn-ai-model');
        if (btn && btn._lgGooey && typeof btn._lgGooey.refresh === 'function') {
          btn._lgGooey.refresh();
        }
      }
    }
  }

  let fetchingModels = false;
  async function fetchLlmModels (opts = {}) {
    if (fetchingModels) return;
    const baseUrl = opts.baseUrl !== undefined ? String(opts.baseUrl).trim() : ($('set-llm-base') ? $('set-llm-base').value.trim() : '');
    const apiKey = opts.apiKey !== undefined ? String(opts.apiKey).trim() : ($('set-llm-key') ? $('set-llm-key').value.trim() : '');
    const silent = !!opts.silent;
    const btn = $('btn-fetch-models');
    if (btn) btn.disabled = true;
    fetchingModels = true;
    try {
      const body = {};
      if (baseUrl) body.baseUrl = baseUrl;
      if (apiKey) body.apiKey = apiKey;
      const { ok, data } = await api('/mail/llm/models', { method: 'POST', body });
      if (ok && data && data.ok && Array.isArray(data.models) && data.models.length) {
        state.llmModels = data.models;
        if (Array.isArray(data.modelMeta)) {
          data.modelMeta.forEach((meta) => {
            if (meta && meta.id) state.llmModelCaps.set(meta.id, !!meta.supportsReasoning);
          });
        }
        const modelInput = $('set-llm-model');
        if (modelInput && !modelInput.value.trim()) {
          modelInput.value = data.models[0];
        }
        if (!state.llmModel) {
          state.llmModel = data.models[0];
        }
        renderLlmModelUI();
        if (!silent) {
          toast('已获取 ' + data.models.length + ' 个可用模型', 'ok');
          if ($('llm-test-result')) {
            showTestResult('llm-test-result', true, '已获取 ' + data.models.length + ' 个可用模型，请在上方点选后保存。');
          }
        }
      } else if (!silent) {
        const msg = (data && data.error) || '未获取到模型列表';
        toast(msg, 'warn');
        if ($('llm-test-result')) showTestResult('llm-test-result', false, msg);
      }
    } catch (err) {
      if (!silent) {
        toast('获取模型列表失败：' + (err.message || err), 'error');
      }
    } finally {
      fetchingModels = false;
      if (btn) btn.disabled = false;
    }
  }

  async function selectAiModel (modelName, reasoningEffort) {
    const next = String(modelName || '').trim();
    if (!next) return;
    const effort = modelSupportsReasoning(next) ? normalizeEffort(reasoningEffort) : '';
    state.llmModel = next;
    state.llmReasoningEffort = effort;
    if ($('set-llm-model')) $('set-llm-model').value = next;
    renderLlmModelUI();
    try {
      const { ok, data } = await api('/mail/settings', {
        method: 'POST',
        body: { llm: { model: next, reasoningEffort: effort } },
      });
      if (ok && data && data.ok !== false) {
        const suffix = modelSupportsReasoning(next)
          ? ('（思考强度：' + (EFFORT_LABELS[effort] || '默认') + '）')
          : '';
        toast('已切换模型：' + next + suffix, 'ok');
      } else {
        toast((data && data.error) || '保存模型切换失败', 'error');
      }
    } catch (err) {
      toast('保存模型切换失败：' + (err.message || err), 'error');
    }
  }

  function applyLlmFields (llm) {
    if (!llm) return;
    $('set-llm-base').value = llm.baseUrl || llm.apiBase || '';
    $('set-llm-key').value = '';
    const hasKey = !!(llm.hasApiKey || llm.hasKey);
    state.llmHasApiKey = hasKey;
    $('set-llm-key').placeholder = hasKey
      ? ('已保存：' + (llm.apiKeyMasked || '****') + '（留空保持不变）')
      : 'sk-…';
    $('set-llm-model').value = llm.model || '';
    if (llm.model) state.llmModel = llm.model;
    if (typeof llm.reasoningEffort === 'string') {
      state.llmReasoningEffort = normalizeEffort(llm.reasoningEffort);
    }
    renderLlmModelUI();
  }

  function showTestResult (id, ok, text) {
    const el = $(id);
    el.className = 'test-result ' + (ok ? 'ok' : 'err');
    el.textContent = text;
    el.classList.remove('hidden');
  }

  // ---------- Event Bindings ----------
  function bindEvents () {
    // Theme toggles
    $('login-theme-toggle').addEventListener('click', toggleTheme);
    $('btn-theme-toggle').addEventListener('click', toggleTheme);
    document.querySelectorAll('[data-set-theme]').forEach((btn) => {
      btn.addEventListener('click', () => applyTheme(btn.getAttribute('data-set-theme')));
    });

    // Lightweight mode toggles
    const btnLite = $('btn-lite-toggle');
    if (btnLite) btnLite.addEventListener('click', toggleLiteMode);
    const loginLite = $('login-lite-toggle');
    if (loginLite) loginLite.addEventListener('click', toggleLiteMode);
    const settingsLite = $('settings-lite-toggle');
    if (settingsLite) {
      settingsLite.addEventListener('change', () => applyLiteMode(settingsLite.checked, true));
    }

    // Eye toggle
    $('login-eye-toggle').addEventListener('click', () => {
      const input = $('login-password');
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      $('eye-open-icon').classList.toggle('hidden', show);
      $('eye-closed-icon').classList.toggle('hidden', !show);
    });

    // Login form
    $('login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = $('login-error');
      errEl.classList.add('hidden');
      const username = $('login-username').value.trim();
      const password = $('login-password').value;
      const remember = $('login-remember').checked;
      if (!username || !password) {
        errEl.textContent = '请输入账号和密码';
        errEl.classList.remove('hidden');
        return;
      }
      const btn = $('login-submit');
      btn.disabled = true;
      try {
        const { status, ok, data } = await api('/api/auth/login', {
          method: 'POST',
          body: { username, password, remember },
        });
        if (ok && data && data.ok !== false) {
          $('login-password').value = '';
          toast('欢迎回来，' + username, 'ok');
          showWorkbench(data.user || { username });
        } else if (status === 429) {
          errEl.textContent = (data && data.error) || '尝试过于频繁，请稍后再试';
          errEl.classList.remove('hidden');
        } else {
          errEl.textContent = (data && data.error) || '账号或密码不正确';
          errEl.classList.remove('hidden');
        }
      } catch (err) {
        errEl.textContent = '登录请求失败，请检查网络连接';
        errEl.classList.remove('hidden');
      } finally {
        btn.disabled = false;
      }
    });

    // Logout
    $('btn-logout').addEventListener('click', async () => {
      try {
        await api('/api/auth/logout', { method: 'POST' });
      } catch {}
      showLogin();
      toast('已安全退出', 'info');
    });

    // Topbar stats quick jumps
    document.querySelectorAll('[data-quick-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.getAttribute('data-quick-tab');
        setStatusTab(tab);
      });
    });

    // Run sync (button or footer sync pill)
    const triggerRunSync = async () => {
      const btn = $('btn-run-sync');
      if (btn) btn.disabled = true;
      try {
        toast('正在连接邮箱并整理…', 'info');
        const { ok, data } = await api('/mail/run', { method: 'POST', body: {} });
        await loadSummary();
        await loadCases(true);
        if (ok && data && data.ok) {
          toast('整理完成', 'ok');
        } else {
          toast((data && data.error) || '整理失败', 'error', 4200);
        }
      } catch (err) {
        toast(err.message || '整理请求失败', 'error');
      } finally {
        if (btn) btn.disabled = false;
      }
    };
    if ($('btn-run-sync')) $('btn-run-sync').addEventListener('click', triggerRunSync);
    if ($('sync-status-pill')) $('sync-status-pill').addEventListener('click', triggerRunSync);

    // Collapsible Left / Right Sidebars & Responsive Mobile/Tablet Drawers
    if ($('btn-mobile-drawer')) {
      $('btn-mobile-drawer').addEventListener('click', openLeftDrawer);
    }
    if ($('btn-empty-open-list')) {
      $('btn-empty-open-list').addEventListener('click', openLeftDrawer);
    }
    if ($('btn-close-right-drawer')) {
      $('btn-close-right-drawer').addEventListener('click', closeDrawers);
    }
    if ($('drawer-backdrop')) {
      $('drawer-backdrop').addEventListener('click', closeDrawers);
    }
    if ($('btn-toggle-left')) {
      $('btn-toggle-left').addEventListener('click', () => {
        if (isMobileViewport()) {
          if (state.mobileLeftOpen) closeDrawers();
          else openLeftDrawer();
          return;
        }
        state.leftCollapsed = !state.leftCollapsed;
        try { localStorage.setItem(LEFT_COLLAPSED_KEY, state.leftCollapsed ? '1' : '0'); } catch {}
        applySidebarCollapse();
      });
    }
    if ($('btn-toggle-right')) {
      $('btn-toggle-right').addEventListener('click', () => {
        if (isTabletOrMobileViewport()) {
          if (state.drawerRightOpen) closeDrawers();
          else openRightDrawer();
          return;
        }
        state.rightCollapsed = !state.rightCollapsed;
        try { localStorage.setItem(RIGHT_COLLAPSED_KEY, state.rightCollapsed ? '1' : '0'); } catch {}
        applySidebarCollapse();
      });
    }
    // Resize (rAF throttled) + matchMedia breakpoints
    let resizeRaf = 0;
    window.addEventListener('resize', () => {
      if (resizeRaf) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        if (!isTabletOrMobileViewport()) {
          if (state.mobileLeftOpen || state.drawerRightOpen) closeDrawers();
        } else if (!isMobileViewport() && state.mobileLeftOpen) {
          state.mobileLeftOpen = false;
          const left = $('left-sidebar');
          if (left) left.classList.remove('is-drawer-open');
          syncDrawerBackdrop();
        }
        if (state.aiModelInlineTarget && !isMobileViewport()) {
          state.aiModelInlineTarget = '';
          renderLlmModelUI();
        }
      });
    }, { passive: true });

    // Click-to-copy customer email in floating header
    if ($('detail-email')) {
      $('detail-email').addEventListener('click', async () => {
        const email = $('detail-email').getAttribute('data-copy-email');
        if (!email) return;
        try {
          await navigator.clipboard.writeText(email);
          toast('已复制邮箱：' + email, 'ok', 2000);
        } catch {
          toast(email, 'info', 2500);
        }
      });
    }

    // New Case & Settings
    if ($('btn-new-case')) {
      $('btn-new-case').addEventListener('click', () => {
        if (isMobileViewport()) closeDrawers();
        openComposer('create', $('btn-new-case'));
      });
    }
    if ($('btn-open-settings')) {
      $('btn-open-settings').addEventListener('click', () => openSettingsTab(currentSettingsTab || 'mail', $('btn-open-settings')));
    }

    // Onboarding Guide entry, checklist jumps & spotlight tour triggers
    if ($('btn-open-guide')) {
      $('btn-open-guide').addEventListener('click', () => {
        if (isMobileViewport()) closeDrawers();
        if (window.MailCasesGuide) window.MailCasesGuide.openModal($('btn-open-guide'));
      });
    }
    if ($('btn-replay-guide')) {
      $('btn-replay-guide').addEventListener('click', () => {
        closeModal('modal-settings');
        if (window.MailCasesGuide) {
          window.setTimeout(() => window.MailCasesGuide.openModal($('btn-open-guide')), 120);
        }
      });
    }
    if ($('btn-guide-dismiss')) {
      $('btn-guide-dismiss').addEventListener('click', () => {
        if (window.MailCasesGuide) window.MailCasesGuide.closeModal(true);
      });
    }
    if ($('btn-guide-start-tour')) {
      $('btn-guide-start-tour').addEventListener('click', () => {
        if (window.MailCasesGuide) window.MailCasesGuide.startTour();
      });
    }
    document.querySelectorAll('[data-guide-goto]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.getAttribute('data-guide-goto') || 'mail';
        if (window.MailCasesGuide) window.MailCasesGuide.closeModal(false);
        window.setTimeout(() => openSettingsTab(tab, $('btn-open-settings')), 120);
      });
    });

    // Close modals
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-close-modal');
        if (id === 'modal-guide' && window.MailCasesGuide) window.MailCasesGuide.closeModal(true);
        else closeModal(id);
      });
    });
    document.querySelectorAll('.modal-backdrop').forEach((bd) => {
      bd.addEventListener('click', (e) => {
        if (e.target === bd) {
          // 豁免核心编辑弹窗：点击外部不关闭，避免误触丢失输入
          if (bd.id === 'modal-settings' || bd.id === 'modal-composer') return;
          if (bd.id === 'modal-confirm') closeConfirm(false);
          else if (bd.id === 'modal-guide' && window.MailCasesGuide) window.MailCasesGuide.closeModal(true);
          else closeModal(bd.id);
        }
      });
    });
    $('confirm-cancel').addEventListener('click', () => closeConfirm(false));
    $('confirm-ok').addEventListener('click', () => closeConfirm(true));

    // Escape closes active modal
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeTopModal();
    });

    // Search scope inline dropdown + Search input (debounced)
    const SCOPE_PLACEHOLDERS = {
      all: '请输入搜索内容…',
      customer: '搜索客户或公司名称…',
      title: '搜索事项标题…',
      summary: '搜索 AI 摘要内容…',
      email_addr: '搜索发件邮箱或域名…',
      src_email: '在邮件事项中搜索…',
      src_chat: '在微信/QQ事项中搜索…',
    };
    if ($('search-scope')) {
      $('search-scope').addEventListener('change', (e) => {
        const prev = state.searchScope;
        state.searchScope = e.target.value || 'all';
        $('search-input').placeholder = SCOPE_PLACEHOLDERS[state.searchScope] || '请输入搜索内容…';
        if (prev === 'all' || state.searchScope === 'all') {
          loadCases(true);
        } else {
          renderCaseList();
        }
      });
    }
    $('search-input').addEventListener('input', (e) => {
      state.search = e.target.value.trim();
      window.clearTimeout(state.searchTimer);
      state.searchTimer = window.setTimeout(() => loadCases(), 260);
    });

    // Filter popover
    $('btn-filter-toggle').addEventListener('click', (e) => {
      e.stopPropagation();
      const pop = $('filter-popover');
      if (window.LiquidUI && typeof window.LiquidUI.toggleGooeyPopover === 'function') {
        window.LiquidUI.toggleGooeyPopover(pop, $('btn-filter-toggle'), { from: 'top' });
      } else if (pop.classList.contains('hidden')) {
        pop.classList.remove('is-closing', 'hidden');
      } else {
        hidePopoverSmooth(pop);
      }
    });
    if ($('filter-popover')) {
      $('filter-popover').addEventListener('click', (e) => e.stopPropagation());
    }
    document.addEventListener('click', (e) => {
      const pop = $('filter-popover');
      if (pop && !pop.classList.contains('hidden') && !pop.contains(e.target) && e.target !== $('btn-filter-toggle') && !$('btn-filter-toggle').contains(e.target)) {
        hidePopoverSmooth(pop);
      }
      const moreMenu = $('detail-more-menu');
      const moreBtn = $('btn-detail-more');
      if (moreMenu && !moreMenu.classList.contains('hidden') && !moreMenu.contains(e.target) && (!moreBtn || !moreBtn.contains(e.target))) {
        hidePopoverSmooth(moreMenu);
      }
    });
    $('btn-filter-apply').addEventListener('click', () => {
      const nextFrom = $('filter-from').value;
      const nextTo = $('filter-to').value;
      if (nextFrom && nextTo && nextFrom > nextTo) {
        toast('开始日期不能晚于结束日期', 'warn');
        return;
      }
      window.clearTimeout(state.searchTimer);
      state.sort = $('filter-sort').value;
      state.from = nextFrom;
      state.to = nextTo;
      const active = !!(state.from || state.to || state.sort !== 'activity');
      $('filter-active-dot').classList.toggle('hidden', !active);
      hidePopoverSmooth($('filter-popover'));
      loadCases();
    });
    $('btn-filter-reset').addEventListener('click', () => {
      window.clearTimeout(state.searchTimer);
      $('filter-sort').value = 'activity';
      $('filter-from').value = '';
      $('filter-to').value = '';
      state.sort = 'activity';
      state.from = '';
      state.to = '';
      $('filter-active-dot').classList.add('hidden');
      hidePopoverSmooth($('filter-popover'));
      loadCases();
    });

    // Draggable Segmented Controls (Status, Language, Settings)
    if (window.LiquidUI && typeof window.LiquidUI.initDraggableSegmentedControl === 'function') {
      const statusTrack = $('status-seg-track');
      if (statusTrack) {
        state.segControls.status = window.LiquidUI.initDraggableSegmentedControl(statusTrack, (val) => {
          setStatusTab(val);
        });
      }
      const langTrack = $('lang-seg-track');
      if (langTrack) {
        state.segControls.lang = window.LiquidUI.initDraggableSegmentedControl(langTrack, (val) => {
          state.viewMode = val;
          // 零 DOM 重建瞬时切换对照 / 中文 / 原文，保留展开的附件状态且不重播入场动画
          if ($('messages-list')) $('messages-list').dataset.viewMode = val || 'bilingual';
        });
      }
      const settingsTrack = $('settings-tabs');
      if (settingsTrack) {
        state.segControls.settings = window.LiquidUI.initDraggableSegmentedControl(settingsTrack, (val) => {
          switchSettingsTab(val, true);
        });
      }
    }

    // Trash toggle button
    if ($('btn-trash-tab')) {
      $('btn-trash-tab').addEventListener('click', () => {
        if (state.statusTab === 'deleted') setStatusTab('active');
        else setStatusTab('deleted');
      });
    }

    // Vertical Draggable Liquid Split Dropdown (Record Status)
    if (window.LiquidUI && typeof window.LiquidUI.initLiquidSplitDropdown === 'function') {
      const splitTrigger = $('btn-rec-status-split');
      const splitMenu = $('rec-status-menu');
      if (splitTrigger && splitMenu) {
        state.statusSplitCtrl = window.LiquidUI.initLiquidSplitDropdown(splitTrigger, splitMenu, (val, optEl) => {
          $('rec-status').value = val || '';
          $('rec-status-label').textContent = optEl ? optEl.textContent.trim() : '不改状态';
        });
      }
    }

    // Dock buttons -> Split & Morph Overlays
    if ($('btn-open-record-panel')) {
      $('btn-open-record-panel').addEventListener('click', () => {
        const panel = $('record-float-panel');
        if (panel && panel.classList.contains('open') && !$('rec-edit-id').value) closeRecordPanel();
        else openRecordPanel(null);
      });
    }
    if ($('btn-close-record-panel')) {
      $('btn-close-record-panel').addEventListener('click', closeRecordPanel);
    }
    if ($('btn-open-ai-panel')) {
      $('btn-open-ai-panel').addEventListener('click', () => {
        const panel = $('ai-assistant-panel');
        if (panel && panel.classList.contains('open')) closeAiPanel();
        else openAiPanel();
      });
    }
    if ($('btn-ai-close')) $('btn-ai-close').addEventListener('click', closeAiPanel);
    if ($('btn-ai-model')) {
      $('btn-ai-model').addEventListener('click', async (e) => {
        e.stopPropagation();
        const menu = $('ai-model-menu');
        if (!menu) return;
        // 再次点击触发按钮时，无论打开了一层还是两层，直接全部收回
        if (isAiMenuVisible(menu)) {
          state.aiModelInlineTarget = '';
          closeAiEffortMenu();
          hidePopoverSmooth(menu);
          return;
        }
        state.aiModelInlineTarget = '';
        renderLlmModelUI();
        if (window.LiquidUI && typeof window.LiquidUI.attachMenuHoverGlide === 'function') {
          window.LiquidUI.attachMenuHoverGlide(menu, '.dropdown-item');
        }
        if (window.LiquidUI && typeof window.LiquidUI.toggleGooeyPopover === 'function') {
          window.LiquidUI.toggleGooeyPopover(menu, $('btn-ai-model'), { from: 'bottom' });
        } else {
          menu.classList.remove('is-closing', 'hidden');
        }
        if (!state.llmModels.length && state.summary && state.summary.llmConfigured) {
          await fetchLlmModels({ silent: true });
        }
      });
    }
    if ($('ai-model-menu')) {
      $('ai-model-menu').addEventListener('click', async (e) => {
        e.stopPropagation();
        if (e.target.closest('[data-ai-effort-back]')) {
          state.aiModelInlineTarget = '';
          renderLlmModelUI();
          return;
        }
        const inlineEffortBtn = e.target.closest('[data-ai-inline-effort]');
        if (inlineEffortBtn) {
          const effort = inlineEffortBtn.getAttribute('data-ai-inline-effort') || '';
          const targetModel = state.aiModelInlineTarget || state.llmModel;
          state.aiModelInlineTarget = '';
          closeAiEffortMenu();
          hidePopoverSmooth($('ai-model-menu'));
          if (targetModel) await selectAiModel(targetModel, effort);
          return;
        }
        const pickBtn = e.target.closest('[data-ai-select-model]');
        if (pickBtn) {
          const modelName = pickBtn.getAttribute('data-ai-select-model');
          if (pickBtn.getAttribute('data-has-reasoning') === '1') {
            openAiEffortMenu(modelName, pickBtn);
          } else {
            state.aiModelInlineTarget = '';
            closeAiEffortMenu();
            hidePopoverSmooth($('ai-model-menu'));
            await selectAiModel(modelName, '');
          }
          return;
        }
        if (e.target.closest('[data-ai-refresh-models]')) {
          state.aiModelInlineTarget = '';
          closeAiEffortMenu();
          await fetchLlmModels({ silent: false });
        }
      });
    }
    if ($('ai-effort-menu')) {
      $('ai-effort-menu').addEventListener('click', async (e) => {
        e.stopPropagation();
        const effortBtn = e.target.closest('[data-ai-effort]');
        if (!effortBtn) return;
        const effort = effortBtn.getAttribute('data-ai-effort') || '';
        const targetModel = aiEffortTargetModel || state.llmModel;
        state.aiModelInlineTarget = '';
        closeAiEffortMenu();
        hidePopoverSmooth($('ai-model-menu'));
        if (targetModel) {
          await selectAiModel(targetModel, effort);
        }
      });
    }
    // 逐层收回：第一次点击空白处只关思考强度子弹窗（或返回模型列表）；第二次再关模型主弹窗
    document.addEventListener('click', () => {
      if (isAiMenuVisible($('ai-effort-menu'))) {
        closeAiEffortMenu();
        return;
      }
      if (isAiMenuVisible($('ai-model-menu'))) {
        if (state.aiModelInlineTarget) {
          state.aiModelInlineTarget = '';
          renderLlmModelUI();
          return;
        }
        hidePopoverSmooth($('ai-model-menu'));
      }
    });
    if ($('btn-ai-clear')) {
      $('btn-ai-clear').addEventListener('click', () => {
        if (state.selectedId) state.aiHistoryByCase.set(state.selectedId, []);
        renderAiMessages();
      });
    }
    if ($('ai-chat-form')) {
      $('ai-chat-form').addEventListener('submit', (e) => {
        e.preventDefault();
        sendAiPrompt($('ai-chat-input').value);
      });
    }
    document.querySelectorAll('.ai-chip').forEach((chip) => {
      chip.addEventListener('click', () => sendAiPrompt(chip.getAttribute('data-prompt')));
    });

    // Case list delegation (optimistic pin + keyboard Enter/Space activation)
    $('case-list').addEventListener('click', async (e) => {
      const pinBtn = e.target.closest('[data-pin-id]');
      if (pinBtn) {
        e.stopPropagation();
        const id = Number(pinBtn.getAttribute('data-pin-id'));
        const nextPinned = pinBtn.getAttribute('data-pinned') !== '1';
        const targetCase = state.cases.find((c) => Number(c.id) === id);
        if (targetCase) {
          targetCase.pinned = nextPinned;
          renderCaseList();
        }
        try {
          const { ok, data } = await api('/mail/case/pin', {
            method: 'POST',
            body: { id, pinned: nextPinned },
          });
          if (ok && data && data.ok) {
            toast(nextPinned ? '已置顶' : '已取消置顶', 'ok');
          } else {
            if (targetCase) { targetCase.pinned = !nextPinned; renderCaseList(); }
            toast((data && data.error) || '置顶操作失败', 'error');
          }
        } catch {
          if (targetCase) { targetCase.pinned = !nextPinned; renderCaseList(); }
        }
        return;
      }
      const card = e.target.closest('[data-case-id]');
      if (card) {
        selectCase(Number(card.getAttribute('data-case-id')));
        if (isMobileViewport()) closeDrawers();
      }
    });
    $('case-list').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target.closest && e.target.closest('.case-card[data-case-id]');
      if (!card || e.target.closest('button')) return;
      e.preventDefault();
      selectCase(Number(card.getAttribute('data-case-id')));
      if (isMobileViewport()) closeDrawers();
    });

    // Detail header actions
    $('btn-reanalyze').addEventListener('click', async () => {
      if (!state.selectedId) return;
      const btn = $('btn-reanalyze');
      btn.disabled = true;
      try {
        toast('正在调用 AI 重新整理…', 'info');
        const { ok, data } = await api('/mail/analyze', {
          method: 'POST',
          body: { caseId: state.selectedId },
        });
        if (ok && data && data.ok) {
          toast('整理完成：成功 ' + (data.analyzed || 0) + (data.failed ? '，失败 ' + data.failed : ''), data.failed ? 'warn' : 'ok');
          await loadCaseDetail(state.selectedId, true);
          await loadCases(true);
        } else {
          toast((data && data.error) || '整理失败', 'error');
        }
      } finally {
        btn.disabled = false;
      }
    });

    $('btn-export-md').addEventListener('click', () => {
      if (!state.selectedId) return;
      downloadWithAuth('/mail/export?id=' + encodeURIComponent(state.selectedId), 'case-' + state.selectedId + '.md');
    });

    // Messages actions delegation
    $('messages-list').addEventListener('click', async (e) => {
      const toggleAttBtn = e.target.closest('[data-toggle-atts]');
      if (toggleAttBtn) {
        const row = toggleAttBtn.closest('.bubble-att-row');
        if (!row) return;
        const expanded = toggleAttBtn.getAttribute('data-expanded') === '1';
        const nextExpanded = !expanded;
        toggleAttBtn.setAttribute('data-expanded', nextExpanded ? '1' : '0');
        row.querySelectorAll('.attach-extra').forEach((el) => el.classList.toggle('hidden', !nextExpanded));
        const extraCount = Number(toggleAttBtn.getAttribute('data-toggle-atts') || 0);
        toggleAttBtn.textContent = nextExpanded ? '收起' : ('+其余 ' + extraCount + ' 个附件');
        return;
      }
      const previewBtn = e.target.closest('[data-preview-url]');
      if (previewBtn) {
        const url = previewBtn.getAttribute('data-preview-url');
        const name = previewBtn.getAttribute('data-preview-name') || 'image';
        $('lightbox-title').textContent = name;
        $('lightbox-img').src = url;
        $('lightbox-download').href = url + (url.includes('?') ? '&' : '?') + 'download=1';
        $('lightbox-download').setAttribute('download', name);
        openModal('modal-image', previewBtn);
        return;
      }
      const splitBtn = e.target.closest('[data-split-msg]');
      if (splitBtn) {
        const msgId = Number(splitBtn.getAttribute('data-split-msg'));
        const yes = await confirmDialog('拆出为独立 Case', '确定将这条消息拆分出去，新建为一个独立的事项吗？', '确定拆分');
        if (!yes) return;
        const { ok, data } = await api('/mail/case/split', { method: 'POST', body: { messageId: msgId } });
        if (ok && data && data.ok) {
          toast('已拆出为新 Case #' + data.caseId, 'ok');
          await Promise.all([loadCases(true), state.selectedId ? loadCaseDetail(state.selectedId, true) : Promise.resolve()]);
        } else {
          toast((data && data.error) || '拆分失败', 'error');
        }
        return;
      }
      const delBtn = e.target.closest('[data-delete-msg]');
      if (delBtn) {
        const msgId = Number(delBtn.getAttribute('data-delete-msg'));
        const yes = await confirmDialog('删除消息', '确定删除这条消息吗？关联的附件也会一并移除。', '删除');
        if (!yes) return;
        const { ok, data } = await api('/mail/message/delete', { method: 'POST', body: { messageId: msgId } });
        if (ok && data && data.ok) {
          toast('消息已删除', 'ok');
          await Promise.all([loadCaseDetail(state.selectedId, true), loadCases(true)]);
        } else {
          toast((data && data.error) || '删除失败', 'error');
        }
        return;
      }
      const editRecBtn = e.target.closest('[data-edit-record]');
      if (editRecBtn) {
        const recId = Number(editRecBtn.getAttribute('data-edit-record'));
        const rec = state.selectedRecords.find((r) => Number(r.id) === recId);
        if (rec) openRecordPanel(rec);
        return;
      }
      const delRecBtn = e.target.closest('[data-del-record]');
      if (delRecBtn) {
        const recId = Number(delRecBtn.getAttribute('data-del-record'));
        const yes = await confirmDialog('删除跟进记录', '确定删除这条跟进记录吗？删除后无法恢复。', '删除');
        if (!yes) return;
        const { ok, data } = await api('/mail/record/delete', { method: 'POST', body: { id: recId } });
        if (ok && data && data.ok) {
          if (Number($('rec-edit-id').value || 0) === recId) {
            $('rec-edit-id').value = '';
            closeRecordPanel();
          }
          toast('记录已删除', 'ok');
          await loadCaseDetail(state.selectedId, true);
        }
      }
    });

    // Shared status & case-action handlers
    async function handleCaseStatusChange (status) {
      if (!state.selectedId || !status) return;
      const { ok, data } = await api('/mail/case/state', {
        method: 'POST',
        body: { id: state.selectedId, status },
      });
      if (ok && data && data.ok) {
        toast('状态已改为「' + (STATUS_LABEL[status] || status) + '」', 'ok');
        await Promise.all([loadSummary(), loadCases(true), loadCaseDetail(state.selectedId, true)]);
      } else {
        toast((data && data.error) || '状态更新失败', 'error');
        if (state.selectedCase) renderRightPane();
      }
    }

    async function handleCaseAction (action) {
      if (!action || !state.selectedId) return;
      if (action === 'append') {
        openComposer('append');
        return;
      }
      if (action === 'complete' || action === 'reopen') {
        const done = action === 'complete';
        const { ok, data } = await api('/mail/case/complete', {
          method: 'POST',
          body: { id: state.selectedId, done },
        });
        if (ok && data && data.ok) {
          toast(done ? '已标记完成' : '已重新打开', 'ok');
          await Promise.all([loadSummary(), loadCases(true), loadCaseDetail(state.selectedId, true)]);
        }
      } else if (action === 'mute') {
        const { ok, data } = await api('/mail/case/state', {
          method: 'POST',
          body: { id: state.selectedId, status: 'muted' },
        });
        if (ok && data && data.ok) {
          toast('已停止追踪 / 标记为已转交', 'ok');
          await Promise.all([loadSummary(), loadCases(true), loadCaseDetail(state.selectedId, true)]);
        } else {
          toast((data && data.error) || '操作失败', 'error');
        }
      } else if (action === 'restore') {
        const { ok, data } = await api('/mail/case/restore', {
          method: 'POST',
          body: { id: state.selectedId },
        });
        if (ok && data && data.ok) {
          toast('已从回收站恢复', 'ok');
          await Promise.all([loadSummary(), loadCases(true), loadCaseDetail(state.selectedId, true)]);
        }
      } else if (action === 'soft-delete') {
        const yes = await confirmDialog('移入回收站', '确定将该事项移入回收站吗？可在回收站随时恢复。', '移入回收站');
        if (!yes) return;
        const { ok, data } = await api('/mail/case/delete', {
          method: 'POST',
          body: { id: state.selectedId, hard: false },
        });
        if (ok && data && data.ok) {
          toast('已移入回收站', 'ok');
          state.selectedId = null;
          state.selectedCase = null;
          renderDetail();
          renderRightPane();
          await Promise.all([loadSummary(), loadCases(true)]);
        }
      } else if (action === 'hard-delete') {
        const yes = await confirmDialog('彻底删除', '彻底删除后无法恢复，包括所有消息、附件与记录，确认继续？', '彻底删除');
        if (!yes) return;
        const { ok, data } = await api('/mail/case/delete', {
          method: 'POST',
          body: { id: state.selectedId, hard: true },
        });
        if (ok && data && data.ok) {
          toast('已彻底删除', 'ok');
          state.selectedId = null;
          state.selectedCase = null;
          renderDetail();
          renderRightPane();
          await Promise.all([loadSummary(), loadCases(true)]);
        }
      }
    }

    // Header complete button & more dropdown
    if ($('btn-header-complete')) {
      $('btn-header-complete').addEventListener('click', () => {
        const action = $('btn-header-complete').getAttribute('data-case-action');
        handleCaseAction(action);
      });
    }
    if ($('btn-detail-more')) {
      $('btn-detail-more').addEventListener('click', (e) => {
        e.stopPropagation();
        const menu = $('detail-more-menu');
        if (!menu) return;
        if (window.LiquidUI && typeof window.LiquidUI.toggleGooeyPopover === 'function') {
          window.LiquidUI.toggleGooeyPopover(menu, $('btn-detail-more'), { from: 'top' });
        } else if (menu.classList.contains('hidden')) {
          menu.classList.remove('is-closing', 'hidden');
        } else {
          hidePopoverSmooth(menu);
        }
      });
    }
    if ($('detail-more-menu')) {
      $('detail-more-menu').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-case-action]');
        if (!btn) return;
        hidePopoverSmooth($('detail-more-menu'));
        handleCaseAction(btn.getAttribute('data-case-action'));
      });
    }

    // Right pane Attio Key-Value status select
    if ($('prop-status-select')) {
      $('prop-status-select').addEventListener('change', (e) => {
        const status = e.target.value;
        const dot = $('prop-status-dot');
        if (dot) dot.className = 'dot dot-' + status;
        handleCaseStatusChange(status);
      });
    }

    // Legacy right pane state buttons (guarded)
    if ($('state-buttons')) {
      $('state-buttons').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-state]');
        if (!btn || btn.disabled || !state.selectedId) return;
        handleCaseStatusChange(btn.getAttribute('data-state'));
      });
    }

    // Legacy quick state actions (guarded)
    if ($('quick-state-actions')) {
      $('quick-state-actions').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-case-action]');
        if (!btn || !state.selectedId) return;
        handleCaseAction(btn.getAttribute('data-case-action'));
      });
    }

    // Record form (supports both create and edit)
    $('record-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.selectedId) return;
      const action = $('rec-action').value.trim();
      if (!action) {
        toast('请填写「做了什么」', 'warn');
        return;
      }
      const editId = Number($('rec-edit-id').value || 0);
      const status = $('rec-status').value || '';
      const btn = $('rec-submit');
      btn.disabled = true;
      try {
        const endpoint = editId ? '/mail/record/update' : '/mail/case/record';
        const payload = editId
          ? {
              id: editId,
              caseId: state.selectedId,
              action,
              detail: $('rec-detail').value.trim(),
              nextStep: $('rec-next').value.trim(),
              status,
            }
          : {
              id: state.selectedId,
              action,
              detail: $('rec-detail').value.trim(),
              nextStep: $('rec-next').value.trim(),
              status,
            };
        const { ok, data } = await api(endpoint, { method: 'POST', body: payload });
        if (ok && data && data.ok) {
          $('rec-edit-id').value = '';
          $('rec-action').value = '';
          $('rec-detail').value = '';
          $('rec-next').value = '';
          $('rec-status').value = '';
          closeRecordPanel();
          toast(editId ? '跟进记录已更新' : '已添加跟进记录', 'ok');
          await Promise.all([loadSummary(), loadCases(true), loadCaseDetail(state.selectedId, true)]);
        } else {
          toast((data && data.error) || '保存失败', 'error');
        }
      } finally {
        btn.disabled = false;
      }
    });

    // Legacy delete record listener (guarded)
    if ($('records-timeline')) {
      $('records-timeline').addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-del-record]');
        if (!btn) return;
        const id = Number(btn.getAttribute('data-del-record'));
        const { ok, data } = await api('/mail/record/delete', { method: 'POST', body: { id } });
        if (ok && data && data.ok) {
          toast('记录已删除', 'ok');
          await loadCaseDetail(state.selectedId, true);
        }
      });
    }

    // Composer events
    $('composer-source-pills').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-source]');
      if (!btn) return;
      state.composerSource = btn.getAttribute('data-source');
      document.querySelectorAll('#composer-source-pills .pill-choice').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
    });

    $('composer-files').addEventListener('change', (e) => {
      addFilesToComposer(e.target.files);
      e.target.value = '';
    });

    $('composer-text').addEventListener('paste', (e) => {
      const items = (e.clipboardData && e.clipboardData.items) || [];
      const pasted = [];
      for (const item of items) {
        if (item.kind === 'file') {
          const f = item.getAsFile();
          if (f) pasted.push(f);
        }
      }
      if (pasted.length) {
        addFilesToComposer(pasted);
        toast('已粘贴 ' + pasted.length + ' 个附件/截图', 'ok');
      }
    });

    $('composer-file-list').addEventListener('click', (e) => {
      const rm = e.target.closest('[data-rm-file]');
      if (!rm) return;
      const [removed] = state.composerFiles.splice(Number(rm.getAttribute('data-rm-file')), 1);
      if (removed && removed.previewUrl && removed.previewUrl.startsWith('blob:')) {
        try { URL.revokeObjectURL(removed.previewUrl); } catch {}
      }
      renderComposerFiles();
    });

    $('composer-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (state.pendingFileReads > 0) {
        toast('附件正在读取中，请稍候…', 'warn');
        return;
      }
      const text = $('composer-text').value.trim();
      if (!text && !state.composerFiles.length) {
        toast('请填写内容，或添加一张图片/附件', 'warn');
        return;
      }
      const files = state.composerFiles.map((f) => ({ name: f.name, mime: f.mime, data: f.data }));
      const btn = $('composer-submit');
      btn.disabled = true;
      try {
        if (state.composerMode === 'append') {
          const { ok, data } = await api('/mail/case/append', {
            method: 'POST',
            body: {
              caseId: state.selectedId,
              source: state.composerSource,
              customer: $('composer-customer').value.trim(),
              text,
              files,
            },
          });
          if (ok && data && data.ok) {
            closeModal('modal-composer');
            toast('消息已追加', 'ok');
            await Promise.all([loadCaseDetail(state.selectedId, true), loadCases(true)]);
          } else {
            toast((data && data.error) || '追加失败', 'error');
          }
        } else {
          const { ok, data } = await api('/mail/case/manual', {
            method: 'POST',
            body: {
              source: state.composerSource,
              customer: $('composer-customer').value.trim(),
              title: $('composer-input-title').value.trim(),
              text,
              files,
            },
          });
          if (ok && data && data.ok) {
            closeModal('modal-composer');
            toast('事项已创建', 'ok');
            state.statusTab = 'active';
            updateStatusTabUI();
            await loadSummary();
            await loadCases(true);
            if (data.caseId) await selectCase(data.caseId);
          } else {
            toast((data && data.error) || '创建失败', 'error');
          }
        }
      } finally {
        btn.disabled = false;
      }
    });

    // Settings tabs
    $('settings-tabs').addEventListener('click', (e) => {
      const tab = e.target.closest('[data-stab]');
      if (!tab) return;
      switchSettingsTab(tab.getAttribute('data-stab'), true);
    });

    // Save Mail Settings
    $('settings-mail-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = {
        imapHost: $('set-imap-host').value.trim(),
        imapPort: Number($('set-imap-port').value) || 993,
        email: $('set-email').value.trim(),
        syncDays: Number($('set-sync-days').value) || 14,
        scheduleTime: $('set-schedule-time').value || '08:30',
        internalDomains: $('set-internal-domains') ? $('set-internal-domains').value.trim() : '',
      };
      const code = $('set-auth-code').value.trim();
      if (code) body.authCode = code;
      const { ok, data } = await api('/mail/settings', { method: 'POST', body });
      if (ok && data && data.ok) {
        toast('邮箱配置已保存', 'ok');
        $('set-auth-code').value = '';
        await Promise.all([loadSummary(), loadSettings()]);
      } else {
        toast((data && data.error) || '保存失败', 'error');
      }
    });

    // Test Mail Connection
    $('btn-test-mail').addEventListener('click', async () => {
      const btn = $('btn-test-mail');
      btn.disabled = true;
      showTestResult('mail-test-result', true, '正在测试连接…');
      try {
        const { ok, data } = await api('/mail/account/test', {
          method: 'POST',
          body: {
            imapHost: $('set-imap-host').value.trim(),
            imapPort: Number($('set-imap-port').value) || 993,
            email: $('set-email').value.trim(),
            authCode: $('set-auth-code').value.trim(),
          },
        });
        if (ok && data && data.ok) {
          showTestResult('mail-test-result', true, '连接成功！收件箱共 ' + (data.exists ?? 0) + ' 封邮件。');
        } else {
          showTestResult('mail-test-result', false, '连接失败：' + ((data && data.error) || '未知错误'));
        }
      } finally {
        btn.disabled = false;
      }
    });

    // Fetch & select LLM models in Settings
    if ($('btn-fetch-models')) {
      $('btn-fetch-models').addEventListener('click', () => fetchLlmModels({ silent: false }));
    }
    if ($('set-llm-key')) {
      $('set-llm-key').addEventListener('change', () => {
        const key = $('set-llm-key').value.trim();
        const baseUrl = $('set-llm-base').value.trim();
        if (key && baseUrl) fetchLlmModels({ baseUrl, apiKey: key, silent: false });
      });
    }
    if ($('set-llm-model')) {
      $('set-llm-model').addEventListener('input', () => renderLlmModelUI());
    }
    if ($('llm-model-chips')) {
      $('llm-model-chips').addEventListener('click', (e) => {
        const chip = e.target.closest('[data-pick-model]');
        if (!chip) return;
        const model = chip.getAttribute('data-pick-model');
        if ($('set-llm-model')) $('set-llm-model').value = model;
        state.llmModel = model;
        renderLlmModelUI();
      });
    }

    // Save LLM Settings (saves via /mail/settings -> llm patch)
    $('settings-llm-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const llm = {
        baseUrl: $('set-llm-base').value.trim(),
        model: $('set-llm-model').value.trim(),
      };
      const key = $('set-llm-key').value.trim();
      if (key) llm.apiKey = key;
      const { ok, data } = await api('/mail/settings', { method: 'POST', body: { llm } });
      if (ok && data && data.ok !== false) {
        toast('AI 模型配置已保存', 'ok');
        $('set-llm-key').value = '';
        await Promise.all([loadSummary(), loadSettings()]);
      } else {
        toast((data && data.error) || '保存模型配置失败', 'error');
      }
    });

    // Test LLM
    $('btn-test-llm').addEventListener('click', async () => {
      const btn = $('btn-test-llm');
      btn.disabled = true;
      showTestResult('llm-test-result', true, '正在测试模型响应…');
      try {
        const body = {
          baseUrl: $('set-llm-base').value.trim(),
          model: $('set-llm-model').value.trim(),
        };
        const key = $('set-llm-key').value.trim();
        if (key) body.apiKey = key;
        const { ok, data } = await api('/mail/llm/test', { method: 'POST', body });
        if (ok && data && data.ok) {
          showTestResult('llm-test-result', true, '模型连接正常' + (data.model ? '（' + data.model + '）' : ''));
        } else {
          showTestResult('llm-test-result', false, '测试失败：' + ((data && data.error) || '未知错误'));
        }
      } finally {
        btn.disabled = false;
      }
    });

    // Change Password
    $('settings-pwd-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const currentPassword = $('pwd-current').value;
      const newPassword = $('pwd-new').value;
      if (!currentPassword || newPassword.length < 6) {
        toast('请输入当前密码，新密码至少 6 位', 'warn');
        return;
      }
      const { ok, data } = await api('/api/auth/change-password', {
        method: 'POST',
        body: { currentPassword, oldPassword: currentPassword, newPassword },
      });
      if (ok && data && data.ok !== false) {
        $('pwd-current').value = '';
        $('pwd-new').value = '';
        toast('登录密码已更新', 'ok');
      } else {
        toast((data && data.error) || '修改密码失败', 'error');
      }
    });

    // Re-clean historical email bodies
    if ($('btn-reclean-bodies')) {
      $('btn-reclean-bodies').addEventListener('click', async () => {
        const btn = $('btn-reclean-bodies');
        btn.disabled = true;
        try {
          const { ok, data } = await api('/mail/messages/reclean', { method: 'POST', body: {} });
          if (ok && data && data.ok !== false) {
            toast('清洗完成：正文更新 ' + (data.updated || 0) + ' 封，清理内联附件 ' + (data.attachUpdated || 0) + ' 封', 'ok');
            if (state.selectedId) await loadCaseDetail(state.selectedId, true);
          } else {
            toast((data && data.error) || '清洗失败', 'error');
          }
        } finally {
          btn.disabled = false;
        }
      });
    }

    // Seed Demo Data
    $('btn-seed-demo').addEventListener('click', async () => {
      const yes = await confirmDialog('重新载入示例数据', '这将在当前空数据库中导入一组演示用的客户邮件与手动事项，是否继续？', '导入示例');
      if (!yes) return;
      const { ok, data } = await api('/mail/demo/seed', { method: 'POST', body: {} });
      if (ok && data && data.ok !== false) {
        if (data.seeded === false) {
          toast('当前已有事项数据，仅在空库时导入示例（请先清空业务数据）', 'warn', 3600);
          return;
        }
        toast('已载入 ' + (data.count || 0) + ' 条示例数据', 'ok');
        closeModal('modal-settings');
        await refreshAll(false);
      } else {
        toast((data && data.error) || '载入失败', 'error');
      }
    });

    // Clear Data
    $('btn-clear-data').addEventListener('click', async () => {
      const yes = await confirmDialog('清空业务数据', '这将清空所有事项、邮件与处理记录（保留账号与邮箱配置），无法恢复，确认清空？', '确认清空');
      if (!yes) return;
      const { ok, data } = await api('/mail/clear', { method: 'POST', body: {} });
      if (ok && data && data.ok) {
        toast('业务数据已清空', 'ok');
        wipeClientSessionState();
        renderDetail();
        renderRightPane();
        closeModal('modal-settings');
        await Promise.all([loadSummary(), loadCases(true)]);
      } else {
        toast((data && data.error) || '清空失败', 'error');
      }
    });
  }

  function updateStatusTabUI () {
    const isTrash = state.statusTab === 'deleted';
    if ($('btn-trash-tab')) {
      $('btn-trash-tab').classList.toggle('is-active', isTrash);
      $('btn-trash-tab').setAttribute('aria-pressed', String(isTrash));
    }
    if (state.segControls.status) {
      state.segControls.status.sync(isTrash ? '' : state.statusTab);
    }
  }

  function setStatusTab (tab) {
    window.clearTimeout(state.searchTimer);
    state.statusTab = tab;
    updateStatusTabUI();
    loadCases();
  }

  // ---------- Init ----------
  function init () {
    let saved = 'light';
    let savedLite = false;
    try {
      saved = localStorage.getItem(THEME_KEY) || 'light';
      savedLite = localStorage.getItem(LITE_KEY) === '1';
      state.leftCollapsed = localStorage.getItem(LEFT_COLLAPSED_KEY) === '1';
      state.rightCollapsed = localStorage.getItem(RIGHT_COLLAPSED_KEY) === '1';
    } catch {}
    applyTheme(saved);
    applyLiteMode(savedLite, false);
    applySidebarCollapse(true);
    bindEvents();
    checkAuth();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
