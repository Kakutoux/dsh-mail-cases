/* ==========================================================================
   Mail Cases — Internal Onboarding (Option C)
   1. Lightweight Welcome & Live Setup Checklist Modal (#modal-guide)
   2. Optional 5-Step Adaptive Spotlight Tour (pure CSS, zero dependencies)
   ========================================================================== */

(function () {
  'use strict';

  const STORAGE_KEY = 'mc_onboarding_v1_done';
  let autoChecked = false;
  let autoTimer = 0;

  let tourActive = false;
  let tourIndex = 0;
  let tourSteps = [];
  let tourLayer = null;
  let tourHighlight = null;
  let tourCard = null;
  let resizeRaf = 0;

  function $ (id) {
    return document.getElementById(id);
  }

  function isDone () {
    try {
      return localStorage.getItem(STORAGE_KEY) === '1';
    } catch {
      return true;
    }
  }

  function markDone () {
    try {
      localStorage.setItem(STORAGE_KEY, '1');
    } catch {}
  }

  function isVisibleEl (el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 12 || r.height < 12) return false;
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    const vh = window.innerHeight || document.documentElement.clientHeight || 720;
    if (r.right <= 8 || r.left >= vw - 8 || r.bottom <= 8 || r.top >= vh - 8) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity || 1) > 0.05;
  }

  function pickTarget (selectors) {
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (isVisibleEl(el)) return el;
    }
    return null;
  }

  function buildSteps () {
    return [
      {
        title: '筛选、搜索与新建事项',
        body: '在这里按状态切换（进行中 / 等待 / 已完成）或按客户、标题、摘要范围搜索。点右上角「+ 新建」可手动录入微信/QQ 聊天，支持直接 Ctrl+V 粘贴截图。',
        selectors: ['#left-sidebar .sidebar-controls', '#btn-toggle-left', '#btn-mobile-drawer'],
        radius: 14,
        pad: 6,
      },
      {
        title: '翻译对照与顶部快捷栏',
        body: '在「中英对照 / 原文 / 中文」间一键零闪烁切换；右侧可换壁纸、打开更多操作（追加消息、标记完成、停止追踪或移入回收站）。',
        selectors: ['#lang-seg-track', '#detail-empty .empty-glass-card', '#center-pane'],
        radius: 999,
        pad: 6,
      },
      {
        title: '推进跟进与专属 AI 助手',
        body: '点击「+ 添加跟进记录」记录电话/内部沟通，并可顺手同步变更状态；点「✦ AI 助手」直接基于当前往来上下文起草回复或总结要点。',
        selectors: ['.center-dock .dock-right', '.center-dock', '#center-pane'],
        radius: 999,
        pad: 6,
      },
      {
        title: '右侧 AI 情报参考栏',
        body: '这里集中展示纯只读的 AI 摘要、客户需求与处理建议，方便回邮件时对照核对；新邮件到达或信息不全时，可点右上角「重新提炼」。',
        selectors: ['#right-sidebar', '#btn-toggle-right'],
        radius: 14,
        pad: 4,
      },
      {
        title: '同步、质感调节与系统设置',
        body: '底部可随时点击刷新同步、调玻璃透明度/圆角、切换暗色曜石玻璃；核显/低配电脑可点 ⚡ 一键切换轻量化模式，齿轮里配置邮箱与 AI 模型。',
        selectors: ['#left-sidebar .sidebar-footer', '#btn-open-settings', '#btn-mobile-drawer'],
        radius: 14,
        pad: 6,
      },
    ];
  }

  function syncStatus (summary) {
    const mailRow = $('guide-check-mail');
    const mailStatus = $('guide-mail-status');
    const mailBtn = document.querySelector('[data-guide-goto="mail"]');
    const llmRow = $('guide-check-llm');
    const llmStatus = $('guide-llm-status');
    const llmBtn = document.querySelector('[data-guide-goto="llm"]');

    const mailConfigured = !!(summary && summary.configured);
    const llmConfigured = !!(summary && summary.llmConfigured);

    if (mailRow) mailRow.classList.toggle('is-done', mailConfigured);
    if (mailStatus) {
      mailStatus.textContent = mailConfigured
        ? (summary.email || summary.accountEmail || '已配置')
        : '待配置';
    }
    if (mailBtn) mailBtn.textContent = mailConfigured ? '修改' : '去配置';

    if (llmRow) llmRow.classList.toggle('is-done', llmConfigured);
    if (llmStatus) {
      llmStatus.textContent = llmConfigured
        ? (summary.llmModel || '已配置')
        : '待配置';
    }
    if (llmBtn) llmBtn.textContent = llmConfigured ? '修改' : '去配置';
  }

  function openModal (triggerEl) {
    stopTour(false);
    const modal = $('modal-guide');
    if (!modal) return;
    if (window.LiquidUI && typeof window.LiquidUI.openGooeyModal === 'function') {
      window.LiquidUI.openGooeyModal(modal, triggerEl || $('btn-open-guide'), { from: 'top' });
    } else {
      modal.classList.remove('is-closing', 'hidden');
    }
  }

  function closeModal (persistDone = true) {
    if (persistDone) markDone();
    const modal = $('modal-guide');
    if (!modal || modal.classList.contains('hidden')) return;
    if (typeof window.hideLiquidOverlay === 'function') {
      window.hideLiquidOverlay(modal, true);
    } else {
      modal.classList.remove('is-closing', 'is-gooey-modal');
      modal.classList.add('hidden');
    }
  }

  function anyOtherModalOpen () {
    return ['modal-settings', 'modal-composer', 'modal-image', 'modal-confirm', 'modal-guide'].some((id) => {
      const el = $(id);
      return el && !el.classList.contains('hidden');
    });
  }

  function maybeAutoOpen (summary) {
    syncStatus(summary);
    if (autoChecked || isDone()) return;
    autoChecked = true;
    const wb = $('workbench-view');
    if (!wb || wb.classList.contains('hidden')) return;
    if (autoTimer) clearTimeout(autoTimer);
    autoTimer = window.setTimeout(() => {
      autoTimer = 0;
      if (isDone() || tourActive || anyOtherModalOpen()) return;
      const curWb = $('workbench-view');
      if (!curWb || curWb.classList.contains('hidden')) return;
      openModal($('btn-open-guide'));
    }, 550);
  }

  function ensureTourDom () {
    if (tourLayer && tourLayer.isConnected) return;
    tourLayer = document.createElement('div');
    tourLayer.id = 'guide-tour-layer';
    tourLayer.className = 'guide-tour-layer hidden';
    tourLayer.setAttribute('role', 'dialog');
    tourLayer.setAttribute('aria-modal', 'true');
    tourLayer.setAttribute('aria-label', '界面快速引导');

    tourHighlight = document.createElement('div');
    tourHighlight.className = 'guide-tour-highlight';
    tourHighlight.setAttribute('aria-hidden', 'true');

    tourCard = document.createElement('div');
    tourCard.className = 'guide-tour-card';
    tourCard.innerHTML =
      '<div class="guide-tour-head">' +
        '<span class="guide-tour-title" id="guide-tour-title"></span>' +
        '<span class="guide-tour-count tabular" id="guide-tour-count"></span>' +
      '</div>' +
      '<p class="guide-tour-body" id="guide-tour-body"></p>' +
      '<div class="guide-tour-dots" id="guide-tour-dots" aria-hidden="true"></div>' +
      '<div class="guide-tour-foot">' +
        '<button type="button" class="guide-tour-skip" id="guide-tour-skip">跳过</button>' +
        '<div class="guide-tour-nav">' +
          '<button type="button" class="btn btn-glass btn-xs" id="guide-tour-prev">上一步</button>' +
          '<button type="button" class="btn btn-ink btn-xs" id="guide-tour-next">下一步</button>' +
        '</div>' +
      '</div>';

    tourLayer.appendChild(tourHighlight);
    tourLayer.appendChild(tourCard);
    document.body.appendChild(tourLayer);

    // Click outside card closes tour safely
    tourLayer.addEventListener('click', (e) => {
      if (e.target === tourLayer) stopTour(true);
    });
    tourCard.addEventListener('click', (e) => e.stopPropagation());

    $('guide-tour-skip').addEventListener('click', () => stopTour(true));
    $('guide-tour-prev').addEventListener('click', () => {
      if (tourIndex > 0) {
        tourIndex -= 1;
        renderTourStep();
      }
    });
    $('guide-tour-next').addEventListener('click', () => {
      if (tourIndex < tourSteps.length - 1) {
        tourIndex += 1;
        renderTourStep();
      } else {
        stopTour(true);
      }
    });
  }

  function clamp (v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function positionTour () {
    if (!tourActive || !tourHighlight || !tourCard) return;
    const step = tourSteps[tourIndex];
    if (!step) return;

    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    const vh = window.innerHeight || document.documentElement.clientHeight || 720;
    const pad = step.pad || 6;
    const target = pickTarget(step.selectors);

    let tr;
    if (target) {
      const r = target.getBoundingClientRect();
      tr = {
        left: clamp(r.left - pad, 4, vw - 24),
        top: clamp(r.top - pad, 4, vh - 24),
        right: clamp(r.right + pad, 24, vw - 4),
        bottom: clamp(r.bottom + pad, 24, vh - 4),
      };
      tourHighlight.style.opacity = '1';
      tourHighlight.style.left = Math.round(tr.left) + 'px';
      tourHighlight.style.top = Math.round(tr.top) + 'px';
      tourHighlight.style.width = Math.round(Math.max(24, tr.right - tr.left)) + 'px';
      tourHighlight.style.height = Math.round(Math.max(24, tr.bottom - tr.top)) + 'px';
      tourHighlight.style.borderRadius = (step.radius || 14) + 'px';
    } else {
      tr = { left: vw / 2, top: vh / 2, right: vw / 2, bottom: vh / 2 };
      tourHighlight.style.opacity = '0';
    }

    const cardRect = tourCard.getBoundingClientRect();
    const cw = Math.min(cardRect.width || 320, vw - 24);
    const ch = cardRect.height || 170;
    const margin = 12;
    const gap = 14;

    if (vw < 768 || !target) {
      tourCard.style.left = Math.round((vw - cw) / 2) + 'px';
      tourCard.style.top = Math.round(Math.max(margin, vh - ch - margin - 6)) + 'px';
      return;
    }

    // Prefer below -> above -> right -> left -> centered bottom fallback
    const spaceBelow = vh - tr.bottom - gap - margin;
    const spaceAbove = tr.top - gap - margin;
    const spaceRight = vw - tr.right - gap - margin;
    const spaceLeft = tr.left - gap - margin;

    let left;
    let top;
    if (spaceBelow >= ch) {
      top = tr.bottom + gap;
      left = clamp(tr.left, margin, vw - cw - margin);
    } else if (spaceAbove >= ch) {
      top = tr.top - gap - ch;
      left = clamp(tr.left, margin, vw - cw - margin);
    } else if (spaceRight >= cw) {
      left = tr.right + gap;
      top = clamp(tr.top, margin, vh - ch - margin);
    } else if (spaceLeft >= cw) {
      left = tr.left - gap - cw;
      top = clamp(tr.top, margin, vh - ch - margin);
    } else {
      left = (vw - cw) / 2;
      top = clamp(tr.top + 18, margin, vh - ch - margin);
    }

    tourCard.style.left = Math.round(clamp(left, margin, vw - cw - margin)) + 'px';
    tourCard.style.top = Math.round(clamp(top, margin, vh - ch - margin)) + 'px';
  }

  function renderTourStep () {
    const step = tourSteps[tourIndex];
    if (!step) return;
    $('guide-tour-title').textContent = step.title;
    $('guide-tour-count').textContent = (tourIndex + 1) + ' / ' + tourSteps.length;
    $('guide-tour-body').textContent = step.body;
    $('guide-tour-dots').innerHTML = tourSteps.map((_, i) =>
      '<span class="guide-tour-dot' + (i === tourIndex ? ' active' : '') + '"></span>'
    ).join('');
    $('guide-tour-prev').disabled = tourIndex === 0;
    $('guide-tour-next').textContent = tourIndex === tourSteps.length - 1 ? '完成' : '下一步';

    positionTour();
    requestAnimationFrame(positionTour);
  }

  function onTourKey (e) {
    if (!tourActive) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      stopTour(true);
    } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'BUTTON' && e.key === 'Enter') return;
      e.preventDefault();
      if (tourIndex < tourSteps.length - 1) {
        tourIndex += 1;
        renderTourStep();
      } else {
        stopTour(true);
      }
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (tourIndex > 0) {
        tourIndex -= 1;
        renderTourStep();
      }
    }
  }

  function onTourResize () {
    if (!tourActive || resizeRaf) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      positionTour();
    });
  }

  function startTour () {
    closeModal(true);
    ensureTourDom();
    tourSteps = buildSteps();
    tourIndex = 0;
    tourActive = true;
    tourLayer.classList.remove('hidden');
    window.addEventListener('keydown', onTourKey, true);
    window.addEventListener('resize', onTourResize, { passive: true });
    renderTourStep();
    const nextBtn = $('guide-tour-next');
    if (nextBtn) window.setTimeout(() => nextBtn.focus({ preventScroll: true }), 80);
  }

  function stopTour (persistDone = false) {
    if (persistDone) markDone();
    if (!tourActive) return;
    tourActive = false;
    window.removeEventListener('keydown', onTourKey, true);
    window.removeEventListener('resize', onTourResize);
    if (resizeRaf) {
      cancelAnimationFrame(resizeRaf);
      resizeRaf = 0;
    }
    if (tourLayer) tourLayer.classList.add('hidden');
  }

  function isTourActive () {
    return tourActive;
  }

  window.MailCasesGuide = {
    STORAGE_KEY,
    syncStatus,
    openModal,
    closeModal,
    maybeAutoOpen,
    startTour,
    stopTour,
    isTourActive,
    markDone,
  };
})();
