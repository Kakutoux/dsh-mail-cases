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
  };
  const SOURCE_LABEL = {
    email: '邮箱',
    wechat: '微信',
    qq: 'QQ',
    other: '其他',
  };
  const KIND_LABEL = {
    email: '邮件',
    manual: '人工',
    status: '状态',
  };

  const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
  const THEME_KEY = 'mc_theme';

  // ---------- Inline Icons ----------
  const ICON_SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.93 4.93l1.42 1.42M17.65 17.65l1.42 1.42M2.5 12h2M19.5 12h2M4.93 19.07l1.42-1.42M17.65 6.35l1.42-1.42"/></svg>';
  const ICON_MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5a8.5 8.5 0 1 0 10.7 10.7Z"/></svg>';
  const ICON_PIN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 1 1 0 0 0 1-1V4H7v1a1 1 0 0 0 1 1 1 1 0 0 1 1 1v3.76Z"/></svg>';
  const ICON_CHEVRON = '<svg class="date-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';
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
    detailTab: 'overview',
    cases: [],
    selectedId: null,
    selectedCase: null,
    selectedMessages: [],
    selectedRecords: [],
    collapsedDates: new Set(),
    summary: null,
    pollTimer: null,
    searchTimer: null,
    composerMode: 'create', // 'create' | 'append'
    composerSource: 'wechat',
    composerFiles: [], // { name, mime, size, data (base64), previewUrl }
    confirmResolver: null,
    loadingCases: false,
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

  function formatTime (iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    const pad = (n) => String(n).padStart(2, '0');
    return (
      d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
    );
  }

  function formatShortTime (iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function formatBytes (bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function isImageMime (mime, name) {
    if (mime && String(mime).startsWith('image/')) return true;
    return /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(String(name || ''));
  }

  function dateLabel (dateStr) {
    if (!dateStr) return '更早';
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const today = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
    const yest = new Date(now.getTime() - 86400000);
    const yesterday = yest.getFullYear() + '-' + pad(yest.getMonth() + 1) + '-' + pad(yest.getDate());
    if (dateStr === today) return '今天 · ' + dateStr;
    if (dateStr === yesterday) return '昨天 · ' + dateStr;
    return dateStr;
  }

  async function api (url, options = {}) {
    const opts = {
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(options.headers || {}) },
      method: options.method || 'GET',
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
      showLogin();
      throw new Error('登录已过期，请重新登录');
    }
    return { status: res.status, ok: res.ok, data };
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
  }

  function toggleTheme () {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark');
  }

  // ---------- Modals ----------
  function openModal (id) {
    const el = $(id);
    if (el) el.classList.remove('is-closing', 'hidden');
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

  function closeTopModal () {
    const openIds = ['modal-confirm', 'modal-image', 'modal-composer', 'modal-settings'];
    for (const id of openIds) {
      const el = $(id);
      if (el && !el.classList.contains('hidden') && !el.classList.contains('is-closing')) {
        if (id === 'modal-confirm') closeConfirm(false);
        else closeModal(id);
        return true;
      }
    }
    const filterPop = $('filter-popover');
    if (filterPop && !filterPop.classList.contains('hidden') && !filterPop.classList.contains('is-closing')) {
      hidePopoverSmooth(filterPop);
      return true;
    }
    const moreMenu = $('detail-more-menu');
    if (moreMenu && !moreMenu.classList.contains('hidden') && !moreMenu.classList.contains('is-closing')) {
      hidePopoverSmooth(moreMenu);
      return true;
    }
    return false;
  }

  // ---------- Auth Views ----------
  function showLogin (errorMsg = '') {
    stopPolling();
    state.user = null;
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
  }

  function showWorkbench (user) {
    state.user = user || { username: 'admin' };
    const name = state.user.username || 'admin';
    $('user-name').textContent = name;
    $('user-avatar').textContent = name.charAt(0).toUpperCase();
    $('app-splash').classList.add('hidden');
    $('login-view').classList.add('hidden');
    $('workbench-view').classList.remove('hidden');
    refreshAll(true);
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
    const c = summary.counts || {};
    $('stat-active').textContent = String(c.active ?? 0);
    $('stat-waiting').textContent = String(c.waiting ?? 0);
    $('stat-today').textContent = String(c.today ?? 0);

    const pill = $('sync-status-pill');
    const textEl = $('sync-text');
    const btnRun = $('btn-run-sync');
    pill.classList.remove('is-ok', 'is-error', 'is-running');

    if (summary.running) {
      pill.classList.add('is-running');
      const run = summary.run || {};
      const phase = run.phase || '正在整理…';
      textEl.textContent = run.steps ? phase + ' (' + (run.done || 0) + '/' + run.steps + ')' : phase;
      btnRun.disabled = true;
      startPolling();
    } else {
      btnRun.disabled = false;
      stopPolling();
      if (summary.lastError) {
        pill.classList.add('is-error');
        textEl.textContent = '上次失败：' + summary.lastError;
        pill.title = summary.lastError;
      } else if (summary.lastRunAt) {
        pill.classList.add('is-ok');
        textEl.textContent = formatShortTime(summary.lastRunAt) + (summary.lastResult ? ' · ' + summary.lastResult : ' 已整理');
        pill.title = textEl.textContent;
      } else {
        textEl.textContent = summary.configured ? '待整理邮件' : '未配置邮箱';
      }
    }
  }

  function startPolling () {
    if (state.pollTimer) return;
    state.pollTimer = window.setInterval(async () => {
      try {
        const prevRunning = !!(state.summary && state.summary.running);
        await loadSummary();
        await loadCases(true);
        if (state.selectedId) await loadCaseDetail(state.selectedId, true);
        if (prevRunning && state.summary && !state.summary.running) {
          stopPolling();
          toast(state.summary.lastError ? '整理失败：' + state.summary.lastError : '邮件整理完成', state.summary.lastError ? 'error' : 'ok');
        }
      } catch {}
    }, 1800);
  }

  function stopPolling () {
    if (state.pollTimer) {
      window.clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  async function loadSummary () {
    const { ok, data } = await api('/mail/summary');
    if (ok && data && data.ok) {
      renderSummary(data);
    }
  }

  // ---------- Cases List ----------
  async function loadCases (silent = false) {
    if (!silent) state.loadingCases = true;
    const params = new URLSearchParams();
    params.set('status', state.statusTab);
    if (state.search && state.searchScope === 'all') params.set('q', state.search);
    if (state.from) params.set('from', state.from);
    if (state.to) params.set('to', state.to);
    if (state.sort) params.set('sort', state.sort);

    const { ok, data } = await api('/mail/cases?' + params.toString());
    state.loadingCases = false;
    if (ok && data && data.ok) {
      state.cases = Array.isArray(data.cases) ? data.cases : [];
      renderCaseList();
    }
  }

  function filterCasesByScope (list) {
    const scope = state.searchScope || 'all';
    const q = String(state.search || '').trim().toLowerCase();
    return list.filter((c) => {
      const src = c.source || 'email';
      if (scope === 'src_email' && src !== 'email') return false;
      if (scope === 'src_chat' && src === 'email') return false;
      if (!q) return true;
      if (scope === 'customer') return String(c.customer || '').toLowerCase().includes(q);
      if (scope === 'title') return String(c.title || '').toLowerCase().includes(q);
      if (scope === 'summary') return String(c.summary || '').toLowerCase().includes(q);
      if (scope === 'email_addr') return String(c.fromAddrs || '').toLowerCase().includes(q);
      // all / src_email / src_chat
      const hay = [c.title, c.customer, c.fromAddrs, c.summary].join(' ').toLowerCase();
      return scope === 'all' ? true : hay.includes(q);
    });
  }

  function renderCaseList () {
    const container = $('case-list');
    const visibleCases = filterCasesByScope(state.cases);
    if (!visibleCases.length) {
      const msg = (state.search || state.searchScope !== 'all')
        ? '没有匹配的事项'
        : state.statusTab === 'deleted'
          ? '回收站是空的'
          : state.statusTab === 'done'
            ? '暂无已完成的事项'
            : '当前分类暂无事项';
      container.innerHTML =
        '<div class="empty-state empty-state-compact">' +
        '<p>' + escapeHtml(msg) + '</p>' +
        '</div>';
      return;
    }

    // Group by primaryDate (pinned stay at top in their own group if any)
    const groups = new Map();
    for (const c of visibleCases) {
      const key = c.pinned ? '置顶事项' : (c.primaryDate || '未标注日期');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(c);
    }

    let html = '';
    for (const [key, items] of groups.entries()) {
      const collapsed = state.collapsedDates.has(key);
      const label = key === '置顶事项' ? '置顶事项' : dateLabel(key);
      html +=
        '<div class="date-group' + (collapsed ? ' collapsed' : '') + '" data-group="' + escapeHtml(key) + '">' +
        '<button type="button" class="date-group-head" data-toggle-group="' + escapeHtml(key) + '">' +
        '<span class="date-group-left">' + ICON_CHEVRON + '<span>' + escapeHtml(label) + '</span></span>' +
        '<span class="count-pill tabular">' + items.length + '</span>' +
        '</button>' +
        '<div class="date-group-items">';

      for (const c of items) {
        const isActive = Number(c.id) === Number(state.selectedId);
        const src = c.source || 'email';
        const srcLabel = SOURCE_LABEL[src] || '其他';
        const msgCount = Number(c.msgCount || c.messageCount || 0);
        const shortTitle = (c.title || '（无标题）').trim();
        html +=
          '<article class="case-item' + (isActive ? ' active' : '') + '" data-case-id="' + c.id + '" tabindex="0" role="button" aria-pressed="' + String(isActive) + '">' +
          '<div class="case-item-top">' +
          '<div class="case-item-badges">' +
          '<span class="status-dot ' + escapeHtml(c.status || 'todo') + '" title="' + escapeHtml(STATUS_LABEL[c.status] || c.status) + '"></span>' +
          '<span class="source-badge ' + escapeHtml(src) + '">' + escapeHtml(srcLabel) + '</span>' +
          '</div>' +
          '<button type="button" class="pin-btn' + (c.pinned ? ' pinned' : '') + '" data-pin-id="' + c.id + '" data-pinned="' + (c.pinned ? '1' : '0') + '" title="' + (c.pinned ? '取消置顶' : '置顶') + '">' +
          ICON_PIN +
          '</button>' +
          '</div>' +
          '<div class="case-item-title">' + escapeHtml(shortTitle) + '</div>' +
          '<div class="case-item-bottom">' +
          '<span class="case-customer">' + escapeHtml(c.customer || c.fromAddrs || '未知客户') + '</span>' +
          '<span class="case-meta-right">' +
          (Number(c.pendingCount) > 0 ? '<span class="pending-dot" title="有 ' + c.pendingCount + ' 封待整理"></span>' : '') +
          '<span class="count-pill tabular">' + msgCount + '</span>' +
          '</span>' +
          '</div>' +
          '</article>';
      }
      html += '</div></div>';
    }
    container.innerHTML = html;
  }

  // ---------- Case Detail ----------
  async function selectCase (id) {
    state.selectedId = Number(id);
    renderCaseList();
    await loadCaseDetail(state.selectedId);
  }

  async function loadCaseDetail (id, silent = false) {
    const { ok, data } = await api('/mail/case?id=' + encodeURIComponent(id));
    if (!ok || !data || !data.ok) {
      if (!silent) toast((data && data.error) || '加载事项详情失败', 'error');
      return;
    }
    state.selectedCase = data.case;
    state.selectedMessages = Array.isArray(data.messages) ? data.messages : [];
    state.selectedRecords = Array.isArray(data.records) ? data.records : [];
    renderDetail();
    renderRightPane();
  }

  function setDetailTab (tab) {
    const next = (tab === 'emails' || tab === 'asks') ? tab : 'overview';
    state.detailTab = next;
    document.querySelectorAll('#detail-view-tabs .detail-tab').forEach((btn) => {
      const key = btn.getAttribute('data-detail-tab') || btn.getAttribute('data-tab');
      btn.classList.toggle('active', key === next);
    });
    const secSummary = $('section-summary');
    const secAsks = $('section-asks');
    const secEmails = $('section-emails');
    if (secSummary) secSummary.classList.toggle('hidden', next !== 'overview');
    if (secAsks) secAsks.classList.toggle('hidden', next === 'emails');
    if (secEmails) secEmails.classList.toggle('hidden', next === 'asks');
  }

  function renderDetail () {
    const c = state.selectedCase;
    if (!c) {
      if ($('detail-empty')) $('detail-empty').classList.remove('hidden');
      if ($('detail-content')) $('detail-content').classList.add('hidden');
      return;
    }
    if ($('detail-empty')) $('detail-empty').classList.add('hidden');
    if ($('detail-content')) $('detail-content').classList.remove('hidden');

    const src = c.source || 'email';
    const srcBadge = $('detail-source-badge');
    if (srcBadge) {
      srcBadge.className = 'source-badge ' + src;
      srcBadge.textContent = SOURCE_LABEL[src] || '其他';
    }

    const st = c.status || 'todo';
    const stPill = $('detail-status-pill');
    if (stPill) {
      stPill.className = 'status-pill status-' + st;
      stPill.textContent = STATUS_LABEL[st] || st;
    }

    if ($('detail-date-tag')) $('detail-date-tag').textContent = c.primaryDate || '';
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
    if ($('detail-email')) $('detail-email').textContent = c.fromAddrs ? '<' + c.fromAddrs + '>' : '';

    const avatarEl = $('detail-customer-avatar');
    if (avatarEl) {
      const raw = String(c.customer || c.fromAddrs || '?').trim();
      avatarEl.textContent = (raw.charAt(0) || '?').toUpperCase();
    }

    // Header complete button & more dropdown menu
    const isDeleted = !!c.deletedAt;
    const isDone = !!c.archivedAt || c.status === 'done';
    const btnComplete = $('btn-header-complete');
    if (btnComplete) {
      const action = isDeleted ? 'restore' : (isDone ? 'reopen' : 'complete');
      const label = isDeleted ? '恢复事项' : (isDone ? '重新打开' : '标记完成');
      btnComplete.setAttribute('data-case-action', action);
      const labelSpan = btnComplete.querySelector('span');
      if (labelSpan) labelSpan.textContent = label;
      else btnComplete.textContent = label;
    }

    const moreMenu = $('detail-more-menu');
    if (moreMenu) {
      if (isDeleted) {
        moreMenu.innerHTML =
          '<button type="button" class="dropdown-item" data-case-action="restore">恢复事项</button>' +
          '<button type="button" class="dropdown-item danger" data-case-action="hard-delete">彻底删除</button>';
      } else {
        moreMenu.innerHTML =
          '<button type="button" class="dropdown-item" data-case-action="' + (isDone ? 'reopen' : 'complete') + '">' +
          (isDone ? '重新打开' : '标记完成') + '</button>' +
          '<div class="dropdown-divider"></div>' +
          '<button type="button" class="dropdown-item danger" data-case-action="soft-delete">移入回收站</button>';
      }
    }

    // Summary
    const summaryEl = $('detail-summary');
    if (summaryEl) {
      summaryEl.textContent = c.summary || (pendingCount > 0 ? '尚未完成 AI 整理，点击右上角「重新整理」生成摘要与需求。' : '暂无摘要内容。');
    }

    // Asks
    const asks = Array.isArray(c.asks) ? c.asks : [];
    if ($('asks-count')) $('asks-count').textContent = String(asks.length);
    const asksEl = $('detail-asks');
    if (asksEl) {
      if (!asks.length) {
        asksEl.innerHTML = '<li class="hint-text">暂无提取到的客户需求</li>';
      } else {
        asksEl.innerHTML = asks.map((a) => {
          const isCust = a.owner === 'customer';
          return (
            '<li class="ask-item">' +
            '<span class="ask-marker" aria-hidden="true"></span>' +
            '<div class="ask-text">' + escapeHtml(a.text || '') + '</div>' +
            '<div class="ask-meta">' +
            '<span class="owner-pill ' + (isCust ? 'customer' : 'us') + '">' + (isCust ? '等待客户' : '我方处理') + '</span>' +
            (a.deadline ? '<span class="deadline-tag">截止 ' + escapeHtml(a.deadline) + '</span>' : '') +
            '</div>' +
            '</li>'
          );
        }).join('');
      }
    }

    // Suggestions
    const sugs = Array.isArray(c.suggestions) ? c.suggestions : [];
    if ($('suggestions-count')) $('suggestions-count').textContent = String(sugs.length);
    const sugsEl = $('detail-suggestions');
    if (sugsEl) {
      if (!sugs.length) {
        sugsEl.innerHTML = '<li class="hint-text">暂无处理建议</li>';
      } else {
        sugsEl.innerHTML = sugs.map((s) =>
          '<li class="suggestion-item">' +
          '<span class="suggestion-marker" aria-hidden="true"></span>' +
          '<div class="suggestion-body">' +
          '<div class="suggestion-text">' + escapeHtml(s.text || '') + '</div>' +
          (s.why ? '<div class="suggestion-why">' + escapeHtml(s.why) + '</div>' : '') +
          '</div>' +
          '</li>'
        ).join('');
      }
    }

    // Sub-tab counts
    if ($('tab-emails-count')) $('tab-emails-count').textContent = String(state.selectedMessages.length);
    if ($('tab-asks-count')) $('tab-asks-count').textContent = String(asks.length + sugs.length);

    renderMessages();
    setDetailTab(state.detailTab);
  }

  function renderMessages () {
    const msgs = state.selectedMessages;
    if ($('detail-msg-count')) $('detail-msg-count').textContent = String(msgs.length);
    const canSplit = msgs.length > 1;
    const mode = state.viewMode;

    document.querySelectorAll('#view-mode-tabs .seg-tab').forEach((tab) => {
      tab.classList.toggle('active', tab.getAttribute('data-mode') === mode);
    });

    const listEl = $('messages-list');
    if (!listEl) return;

    if (!msgs.length) {
      listEl.innerHTML = '<div class="msg-card hint-text">暂无消息内容</div>';
      return;
    }

    listEl.innerHTML = msgs.map((m) => {
      const mSrc = m.source || 'email';
      const title = (mode === 'zh' && m.subjectZh) ? m.subjectZh : (m.subjectZh || m.subject || '（无主题）');
      const hasZh = !!(m.bodyZh && m.bodyZh.trim());
      const hasOrig = !!(m.bodyText && m.bodyText.trim());

      let bodyHtml = '';
      if (mode === 'bilingual' && hasZh && hasOrig) {
        bodyHtml =
          '<div class="msg-body-grid bilingual">' +
          '<div class="msg-pane"><div class="msg-pane-label">中文译文</div><p class="msg-text">' + escapeHtml(m.bodyZh) + '</p></div>' +
          '<div class="msg-pane"><div class="msg-pane-label">原文</div><p class="msg-text">' + escapeHtml(m.bodyText) + '</p></div>' +
          '</div>';
      } else if (mode === 'zh' && hasZh) {
        bodyHtml =
          '<div class="msg-body-grid">' +
          '<div class="msg-pane"><div class="msg-pane-label">中文译文</div><p class="msg-text">' + escapeHtml(m.bodyZh) + '</p></div>' +
          '</div>';
      } else {
        bodyHtml =
          '<div class="msg-body-grid">' +
          '<div class="msg-pane"><div class="msg-pane-label">' + (hasOrig ? '原文' : '中文') + '</div><p class="msg-text">' + escapeHtml(hasOrig ? m.bodyText : (m.bodyZh || '（无正文）')) + '</p></div>' +
          '</div>';
      }

      const storedAtts = Array.isArray(m.attachments) ? m.attachments : [];
      const mailNames = Array.isArray(m.attachNames) ? m.attachNames : [];
      let attHtml = '';
      if (storedAtts.length) {
        attHtml = '<div class="attach-row">' + storedAtts.map((a) => {
          const url = '/mail/file?id=' + encodeURIComponent(a.id);
          if (isImageMime(a.mime, a.name)) {
            return '<button type="button" class="attach-chip" data-preview-url="' + escapeHtml(url) + '" data-preview-name="' + escapeHtml(a.name || '图片') + '">' +
              ICON_CLIP + '<span>' + escapeHtml(a.name || '图片') + '</span></button>';
          }
          return '<a class="attach-chip" href="' + escapeHtml(url) + '" target="_blank" rel="noopener">' +
            ICON_CLIP + '<span>' + escapeHtml(a.name || '附件') + '</span></a>';
        }).join('') + '</div>';
      } else if (mailNames.length) {
        attHtml = '<div class="attach-row">' + mailNames.map((n) =>
          '<span class="attach-chip attach-chip-static">' + ICON_CLIP + '<span>' + escapeHtml(n) + '</span></span>'
        ).join('') + '</div>';
      }

      const warnHtml = m.analysisState === 'failed'
        ? '<div class="msg-analysis-warn">AI 整理失败：' + escapeHtml(m.analysisError || '未知错误') + '</div>'
        : (m.analysisState === 'pending' ? '<div class="msg-analysis-warn">此消息尚未进行 AI 整理</div>' : '');

      return (
        '<article class="msg-card">' +
        '<div class="msg-head">' +
        '<div class="msg-head-left">' +
        '<div class="msg-subject">' + escapeHtml(title) + '</div>' +
        '<div class="msg-meta">' +
        '<span class="source-badge ' + escapeHtml(mSrc) + '">' + escapeHtml(SOURCE_LABEL[mSrc] || '其他') + '</span>' +
        '<span>' + escapeHtml([m.fromName, m.fromAddr].filter(Boolean).join(' ') || '客户') + '</span>' +
        '<span class="tabular">' + escapeHtml(formatTime(m.receivedAt)) + '</span>' +
        '</div>' +
        '</div>' +
        '<div class="msg-actions">' +
        (canSplit ? '<button type="button" class="msg-action-btn" data-split-msg="' + m.id + '">拆出为独立 Case</button>' : '') +
        '<button type="button" class="msg-action-btn danger" data-delete-msg="' + m.id + '">删除</button>' +
        '</div>' +
        '</div>' +
        warnHtml +
        bodyHtml +
        attHtml +
        '</article>'
      );
    }).join('');
  }

  // ---------- Right Pane ----------
  function renderRightPane () {
    const c = state.selectedCase;
    if (!c) {
      if ($('right-empty')) $('right-empty').classList.remove('hidden');
      if ($('right-content')) $('right-content').classList.add('hidden');
      return;
    }
    if ($('right-empty')) $('right-empty').classList.add('hidden');
    if ($('right-content')) $('right-content').classList.remove('hidden');

    const isDeleted = !!c.deletedAt;
    const isDone = !!c.archivedAt || c.status === 'done';
    const st = c.status || 'todo';

    // Attio Key-Value properties
    const propSelect = $('prop-status-select');
    if (propSelect) {
      propSelect.value = st;
      propSelect.disabled = isDeleted;
    }
    const propDot = $('prop-status-dot');
    if (propDot) {
      propDot.className = 'dot dot-' + st;
    }
    if ($('prop-source-val')) $('prop-source-val').textContent = SOURCE_LABEL[c.source] || '其他';
    if ($('prop-date-val')) $('prop-date-val').textContent = c.primaryDate || '—';
    if ($('prop-msg-count')) $('prop-msg-count').textContent = state.selectedMessages.length + ' 条';

    // Legacy fallback (guarded)
    if ($('state-buttons')) {
      document.querySelectorAll('#state-buttons .state-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.getAttribute('data-state') === st);
        btn.disabled = isDeleted;
      });
    }

    const quick = $('quick-state-actions');
    if (quick) {
      if (isDeleted) {
        quick.innerHTML =
          '<button type="button" class="btn btn-glass btn-xs" data-case-action="restore">恢复事项</button>' +
          '<button type="button" class="btn btn-danger btn-xs" data-case-action="hard-delete">彻底删除</button>';
      } else {
        quick.innerHTML =
          '<button type="button" class="btn btn-glass btn-xs" data-case-action="' + (isDone ? 'reopen' : 'complete') + '">' +
          (isDone ? '重新打开' : '标记完成') + '</button>' +
          '<button type="button" class="btn btn-danger btn-xs" data-case-action="soft-delete">移入回收站</button>';
      }
    }

    const records = state.selectedRecords;
    if ($('records-count')) $('records-count').textContent = String(records.length);
    const tl = $('records-timeline');
    if (tl) {
      if (!records.length) {
        tl.innerHTML = '<div class="hint-text" style="padding:8px 2px;">暂无处理记录</div>';
      } else {
        tl.innerHTML = records.map((r) => {
          const k = r.kind || 'manual';
          return (
            '<div class="timeline-item kind-' + escapeHtml(k) + '">' +
            '<div class="tl-top">' +
            '<div class="tl-badges">' +
            '<span class="kind-badge ' + escapeHtml(k) + '">' + escapeHtml(KIND_LABEL[k] || '记录') + '</span>' +
            '<span class="tl-time">' + escapeHtml(formatShortTime(r.at)) + '</span>' +
            '</div>' +
            '<button type="button" class="tl-del" data-del-record="' + r.id + '" title="删除此记录">×</button>' +
            '</div>' +
            '<div class="tl-action">' + escapeHtml(r.action || '') + '</div>' +
            (r.detail ? '<div class="tl-detail">' + escapeHtml(r.detail) + '</div>' : '') +
            (r.nextStep ? '<div class="tl-next">下一步：' + escapeHtml(r.nextStep) + '</div>' : '') +
            '</div>'
          );
        }).join('');
      }
    }
  }

  async function refreshAll (keepSelection = true) {
    await Promise.all([loadSummary(), loadCases(true)]);
    if (keepSelection && state.selectedId) {
      const stillInList = state.cases.some((c) => Number(c.id) === Number(state.selectedId));
      if (stillInList) {
        await loadCaseDetail(state.selectedId, true);
      } else {
        await loadCaseDetail(state.selectedId, true).catch(() => {});
      }
    } else if (state.cases.length && !state.selectedId) {
      await selectCase(state.cases[0].id);
    }
  }

  // ---------- Composer (Create / Append) ----------
  function openComposer (mode) {
    state.composerMode = mode;
    state.composerFiles = [];
    state.composerSource = 'wechat';
    $('composer-title').textContent = mode === 'append' ? '追加消息' : '新建事项（微信 / QQ / 其他）';
    $('composer-submit').textContent = mode === 'append' ? '追加到当前事项' : '保存事项';
    $('composer-title-wrap').classList.toggle('hidden', mode === 'append');
    $('composer-customer').value = mode === 'append' && state.selectedCase ? (state.selectedCase.customer || '') : '';
    $('composer-input-title').value = '';
    $('composer-text').value = '';
    $('composer-files').value = '';
    renderComposerFiles();
    document.querySelectorAll('#composer-source-pills .pill-choice').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-source') === state.composerSource);
    });
    openModal('modal-composer');
  }

  function addFilesToComposer (fileList) {
    const files = Array.from(fileList || []);
    for (const file of files) {
      if (file.size > MAX_UPLOAD_BYTES) {
        toast('文件超过 12MB：' + file.name, 'warn');
        continue;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const commaIdx = result.indexOf(',');
        const base64 = commaIdx >= 0 ? result.slice(commaIdx + 1) : result;
        state.composerFiles.push({
          name: file.name || ('paste-' + Date.now() + '.png'),
          mime: file.type || 'application/octet-stream',
          size: file.size,
          data: base64,
          previewUrl: isImageMime(file.type, file.name) ? result : '',
        });
        renderComposerFiles();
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
        $('set-auth-code').placeholder = data.hasAuthCode ? '已保存授权码（留空保持不变）' : '请输入客户端授权码';
        $('set-sync-days').value = data.syncDays || 30;
        $('set-schedule-time').value = data.scheduleTime || '08:30';
        $('set-unread-only').checked = data.unreadOnly !== false;
        if (data.llm) applyLlmFields(data.llm);
      }
    } catch {}
  }

  function applyLlmFields (llm) {
    if (!llm) return;
    $('set-llm-base').value = llm.baseUrl || llm.apiBase || '';
    $('set-llm-key').value = '';
    $('set-llm-key').placeholder = (llm.hasApiKey || llm.hasKey) ? '已保存 API Key（留空保持不变）' : 'sk-…';
    $('set-llm-model').value = llm.model || '';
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

    // Run sync
    $('btn-run-sync').addEventListener('click', async () => {
      const btn = $('btn-run-sync');
      btn.disabled = true;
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
        btn.disabled = false;
      }
    });

    // New Case & Settings
    $('btn-new-case').addEventListener('click', () => openComposer('create'));
    $('btn-append-msg').addEventListener('click', () => {
      if (!state.selectedId) return;
      openComposer('append');
    });
    $('btn-open-settings').addEventListener('click', () => {
      loadSettings();
      openModal('modal-settings');
    });

    // Close modals
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close-modal')));
    });
    document.querySelectorAll('.modal-backdrop').forEach((bd) => {
      bd.addEventListener('click', (e) => {
        if (e.target === bd) {
          if (bd.id === 'modal-confirm') closeConfirm(false);
          else bd.classList.add('hidden');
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
      if (pop.classList.contains('hidden')) pop.classList.remove('is-closing', 'hidden');
      else hidePopoverSmooth(pop);
    });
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
      state.sort = $('filter-sort').value;
      state.from = $('filter-from').value;
      state.to = $('filter-to').value;
      const active = !!(state.from || state.to || state.sort !== 'activity');
      $('filter-active-dot').classList.toggle('hidden', !active);
      hidePopoverSmooth($('filter-popover'));
      loadCases();
    });
    $('btn-filter-reset').addEventListener('click', () => {
      $('filter-sort').value = 'activity';
      $('filter-from').value = '';
      $('filter-to').value = '';
      state.sort = 'activity';
      state.from = '';
      state.to = '';
      $('filter-active-dot').classList.add('hidden');
      $('filter-popover').classList.add('hidden');
      loadCases();
    });

    // Status segmented tabs
    document.querySelectorAll('.pane-left .seg-tab').forEach((tab) => {
      tab.addEventListener('click', () => setStatusTab(tab.getAttribute('data-status')));
    });

    // Case list delegation
    $('case-list').addEventListener('click', async (e) => {
      const groupBtn = e.target.closest('[data-toggle-group]');
      if (groupBtn) {
        const key = groupBtn.getAttribute('data-toggle-group');
        if (state.collapsedDates.has(key)) state.collapsedDates.delete(key);
        else state.collapsedDates.add(key);
        groupBtn.closest('.date-group').classList.toggle('collapsed');
        return;
      }
      const pinBtn = e.target.closest('[data-pin-id]');
      if (pinBtn) {
        e.stopPropagation();
        const id = Number(pinBtn.getAttribute('data-pin-id'));
        const nextPinned = pinBtn.getAttribute('data-pinned') !== '1';
        const { ok, data } = await api('/mail/case/pin', {
          method: 'POST',
          body: { id, pinned: nextPinned },
        });
        if (ok && data && data.ok) {
          toast(nextPinned ? '已置顶' : '已取消置顶', 'ok');
          loadCases(true);
        }
        return;
      }
      const card = e.target.closest('[data-case-id]');
      if (card) {
        selectCase(Number(card.getAttribute('data-case-id')));
      }
    });

    // View mode switch
    $('view-mode-tabs').addEventListener('click', (e) => {
      const tab = e.target.closest('[data-mode]');
      if (!tab) return;
      state.viewMode = tab.getAttribute('data-mode');
      renderMessages();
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
      window.location.href = '/mail/export?id=' + encodeURIComponent(state.selectedId);
    });

    // Messages actions delegation
    $('messages-list').addEventListener('click', async (e) => {
      const previewBtn = e.target.closest('[data-preview-url]');
      if (previewBtn) {
        const url = previewBtn.getAttribute('data-preview-url');
        const name = previewBtn.getAttribute('data-preview-name');
        $('lightbox-title').textContent = name || '图片预览';
        $('lightbox-img').src = url;
        $('lightbox-download').href = url;
        openModal('modal-image');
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
          await loadSummary();
          await loadCases(true);
          if (state.selectedId) await loadCaseDetail(state.selectedId, true);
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
          await loadCaseDetail(state.selectedId, true);
          await loadCases(true);
        } else {
          toast((data && data.error) || '删除失败', 'error');
        }
      }
    });

    // Detail view tabs (Overview / Emails / Asks)
    if ($('detail-view-tabs')) {
      $('detail-view-tabs').addEventListener('click', (e) => {
        const tab = e.target.closest('.detail-tab');
        if (!tab) return;
        setDetailTab(tab.getAttribute('data-detail-tab') || tab.getAttribute('data-tab'));
      });
    }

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
        if (menu.classList.contains('hidden')) menu.classList.remove('is-closing', 'hidden');
        else hidePopoverSmooth(menu);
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

    // Record form
    $('record-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.selectedId) return;
      const action = $('rec-action').value.trim();
      if (!action) {
        toast('请填写「做了什么」', 'warn');
        return;
      }
      const btn = $('rec-submit');
      btn.disabled = true;
      try {
        const { ok, data } = await api('/mail/case/record', {
          method: 'POST',
          body: {
            id: state.selectedId,
            action,
            detail: $('rec-detail').value.trim(),
            nextStep: $('rec-next').value.trim(),
            status: $('rec-status').value || '',
          },
        });
        if (ok && data && data.ok) {
          $('rec-action').value = '';
          $('rec-detail').value = '';
          $('rec-next').value = '';
          $('rec-status').value = '';
          toast('已添加处理记录', 'ok');
          await Promise.all([loadSummary(), loadCases(true), loadCaseDetail(state.selectedId, true)]);
        } else {
          toast((data && data.error) || '添加失败', 'error');
        }
      } finally {
        btn.disabled = false;
      }
    });

    // Delete record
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
      state.composerFiles.splice(Number(rm.getAttribute('data-rm-file')), 1);
      renderComposerFiles();
    });

    $('composer-form').addEventListener('submit', async (e) => {
      e.preventDefault();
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
      const key = tab.getAttribute('data-stab');
      document.querySelectorAll('#settings-tabs .seg-tab').forEach((t) => {
        t.classList.toggle('active', t === tab);
      });
      document.querySelectorAll('.stab-panel').forEach((p) => {
        p.classList.toggle('hidden', p.getAttribute('data-panel') !== key);
      });
    });

    // Save Mail Settings
    $('settings-mail-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = {
        imapHost: $('set-imap-host').value.trim(),
        imapPort: Number($('set-imap-port').value) || 993,
        email: $('set-email').value.trim(),
        syncDays: Number($('set-sync-days').value) || 30,
        scheduleTime: $('set-schedule-time').value || '08:30',
        unreadOnly: $('set-unread-only').checked,
      };
      const code = $('set-auth-code').value.trim();
      if (code) body.authCode = code;
      const { ok, data } = await api('/mail/settings', { method: 'POST', body });
      if (ok && data && data.ok) {
        toast('邮箱配置已保存', 'ok');
        $('set-auth-code').value = '';
        await loadSummary();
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

    // Save LLM Settings
    $('settings-llm-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = {
        baseUrl: $('set-llm-base').value.trim(),
        model: $('set-llm-model').value.trim(),
      };
      const key = $('set-llm-key').value.trim();
      if (key) body.apiKey = key;
      const { ok, data } = await api('/mail/llm', { method: 'POST', body });
      if (ok && data && data.ok !== false) {
        toast('AI 模型配置已保存', 'ok');
        $('set-llm-key').value = '';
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

    // Seed Demo Data
    $('btn-seed-demo').addEventListener('click', async () => {
      const yes = await confirmDialog('重新载入示例数据', '这将在当前数据库中导入一组演示用的客户邮件与手动事项，是否继续？', '导入示例');
      if (!yes) return;
      const { ok, data } = await api('/mail/demo/seed', { method: 'POST', body: {} });
      if (ok && data && data.ok !== false) {
        toast('示例数据已载入', 'ok');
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
        state.selectedId = null;
        state.selectedCase = null;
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
    document.querySelectorAll('.pane-left .seg-tab').forEach((tab) => {
      tab.classList.toggle('active', tab.getAttribute('data-status') === state.statusTab);
    });
  }

  function setStatusTab (tab) {
    state.statusTab = tab;
    updateStatusTabUI();
    loadCases();
  }

  // ---------- Init ----------
  function init () {
    let saved = 'light';
    try {
      saved = localStorage.getItem(THEME_KEY) || 'light';
    } catch {}
    applyTheme(saved);
    bindEvents();
    checkAuth();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
