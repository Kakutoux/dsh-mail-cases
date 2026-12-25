/* ==========================================================================
   Mail Cases — Tactile Liquid Glass Interactive UI Layer
   Zero external dependencies · Pure vanilla IIFE
   1. Gooey Stretching & Neck-Snapping Liquid Glass Dropdowns (WebGL2 + CSS morph)
   2. Liquid Budding & Retracting Popovers + Smart Viewport Collision Guard
   3. Gliding Tab Indicators (with WebGL2 3D Water-Droplet GlassLens handoff)
   4. Keyboard Accessible Clickable Cards
   ========================================================================== */

(function () {
  'use strict';

  const REDUCED_MOTION_MQ = window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;

  function isLiteMode () {
    return document.documentElement.getAttribute('data-lite') === 'true';
  }

  function prefersReducedMotion () {
    return isLiteMode() || !!(REDUCED_MOTION_MQ && REDUCED_MOTION_MQ.matches);
  }

  const STATUS_VALUES = new Set(['todo', 'doing', 'waiting', 'done']);

  const CHEVRON_SVG =
    '<svg class="glass-select-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M4 6l4 4 4-4"/>' +
    '</svg>';

  const CHECK_SVG =
    '<svg class="glass-option-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M3.5 8.5l3 3 6-6.5"/>' +
    '</svg>';

  // ========================================================================
  // 1. Gooey Stretching & Neck-Snapping Liquid Glass Dropdowns
  // ========================================================================
  const SELECT_IDS = ['search-scope', 'prop-status-select', 'rec-status', 'filter-sort'];
  const enhancedSelects = new Map();
  let activeDropdown = null;

  function positionMenu (anchor, menu) {
    const rect = anchor.getBoundingClientRect();
    const isSearch = menu.classList.contains('glass-dropdown-search');
    const minW = isSearch ? Math.max(Math.round(rect.width + 44), 144) : Math.max(Math.round(rect.width), 148);
    menu.style.minWidth = minW + 'px';

    const menuW = Math.max(menu.offsetWidth, minW);
    const menuH = menu.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 10;
    const gap = 8;

    const spaceBelow = vh - rect.bottom;
    const spaceAbove = rect.top;
    const shouldFlipUp = rect.bottom + menuH + 14 > vh && spaceAbove > spaceBelow;

    let top;
    if (shouldFlipUp) {
      top = Math.max(pad, rect.top - menuH - gap);
      menu.classList.add('flip-up');
      menu.setAttribute('data-side', 'top');
    } else {
      top = Math.min(rect.bottom + gap, Math.max(pad, vh - menuH - pad));
      menu.classList.remove('flip-up');
      menu.setAttribute('data-side', 'bottom');
    }

    let left = rect.left;
    if (left + menuW > vw - pad) left = vw - menuW - pad;
    if (left < pad) left = pad;

    // Anchor CSS transform-origin directly to the trigger's center X & facing edge
    const originX = Math.max(16, Math.min(menuW - 16, (rect.left + rect.width / 2) - left));
    menu.style.setProperty('--bud-origin-x', Math.round(originX) + 'px');
    menu.style.left = Math.round(left) + 'px';
    menu.style.top = Math.round(top) + 'px';
  }

  function closeActiveDropdown (options = {}) {
    if (!activeDropdown) return;
    const current = activeDropdown;
    activeDropdown = null;
    current.close(options);
  }

  function enhanceSelect (selectEl) {
    if (!selectEl || enhancedSelects.has(selectEl)) return null;

    const isSearchScope = selectEl.id === 'search-scope';
    const statusWrap = selectEl.closest('.prop-status-select-wrap');

    selectEl.classList.add('native-select-hidden');
    selectEl.tabIndex = -1;
    selectEl.setAttribute('aria-hidden', 'true');

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'glass-select-trigger';
    if (isSearchScope) {
      trigger.classList.add('glass-select-search-pill');
    } else if (selectEl.classList.contains('prop-select')) {
      trigger.classList.add('glass-select-inline');
    } else if (selectEl.classList.contains('select-sm')) {
      trigger.classList.add('glass-select-sm');
    } else if (selectEl.classList.contains('select-shell')) {
      trigger.classList.add('glass-select-block');
    }
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    const ariaLabel = selectEl.getAttribute('aria-label');
    if (ariaLabel) trigger.setAttribute('aria-label', ariaLabel);

    const labelSpan = document.createElement('span');
    labelSpan.className = 'glass-select-label';
    trigger.appendChild(labelSpan);
    trigger.insertAdjacentHTML('beforeend', CHEVRON_SVG);

    selectEl.insertAdjacentElement('afterend', trigger);

    // Attach WebGL2 Gooey Stretching & Neck-Snapping morph controller to the visible pill anchor
    const anchorEl = statusWrap || trigger;
    let gooey = null;
    if (!isLiteMode() && window.BilalGlass && typeof window.BilalGlass.attachGooeyTrigger === 'function') {
      gooey = window.BilalGlass.attachGooeyTrigger(anchorEl, {
        opening: 'stretch',
        tempo: 'quick',
        surface: 'hybrid',
      });
    }

    const valueDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
    const disabledDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'disabled');

    function getNativeValue () {
      return valueDesc && valueDesc.get ? valueDesc.get.call(selectEl) : selectEl.value;
    }
    function setNativeValue (val) {
      if (valueDesc && valueDesc.set) valueDesc.set.call(selectEl, val);
      else selectEl.value = val;
    }
    function getNativeDisabled () {
      return disabledDesc && disabledDesc.get ? disabledDesc.get.call(selectEl) : selectEl.disabled;
    }

    function syncTrigger () {
      const val = getNativeValue();
      const opts = Array.from(selectEl.options);
      const selected = opts.find((o) => o.value === val) || selectEl.options[selectEl.selectedIndex] || opts[0];
      labelSpan.textContent = selected ? selected.textContent.trim() : '';

      const isDisabled = !!getNativeDisabled();
      trigger.disabled = isDisabled;
      trigger.classList.toggle('is-disabled', isDisabled);
      if (statusWrap) statusWrap.classList.toggle('is-disabled', isDisabled);
      trigger.setAttribute('aria-disabled', String(isDisabled));

      if (isDisabled && activeDropdown && activeDropdown.selectEl === selectEl) {
        closeActiveDropdown({ immediate: true });
      }
      if (gooey) gooey.wake();
    }

    if (valueDesc && valueDesc.get && valueDesc.set) {
      try {
        Object.defineProperty(selectEl, 'value', {
          configurable: true,
          enumerable: true,
          get () { return valueDesc.get.call(this); },
          set (nextVal) { valueDesc.set.call(this, nextVal); syncTrigger(); },
        });
      } catch {}
    }

    if (disabledDesc && disabledDesc.get && disabledDesc.set) {
      try {
        Object.defineProperty(selectEl, 'disabled', {
          configurable: true,
          enumerable: true,
          get () { return disabledDesc.get.call(this); },
          set (nextDisabled) { disabledDesc.set.call(this, nextDisabled); syncTrigger(); },
        });
      } catch {}
    }

    selectEl.addEventListener('change', syncTrigger);
    selectEl.addEventListener('input', syncTrigger);
    new MutationObserver(syncTrigger).observe(selectEl, {
      attributes: true,
      attributeFilter: ['disabled'],
      childList: true,
      subtree: true,
    });

    function openMenu () {
      if (getNativeDisabled()) return;

      if (activeDropdown && activeDropdown.selectEl === selectEl) {
        closeActiveDropdown({ focusTrigger: true });
        return;
      }

      closeActiveDropdown({ immediate: true });

      const menu = document.createElement('div');
      menu.className =
        'glass-dropdown-menu' +
        (isSearchScope ? ' glass-dropdown-search' : '') +
        (gooey ? ' has-gooey-surface' : '');
      menu.style.position = 'fixed';
      menu.style.zIndex = '220';

      const listEl = document.createElement('div');
      listEl.className = 'glass-dropdown-list';
      listEl.setAttribute('role', 'listbox');
      if (ariaLabel) listEl.setAttribute('aria-label', ariaLabel);

      const currentVal = getNativeValue();
      const options = Array.from(selectEl.options);
      const optionButtons = [];
      let focusedIdx = -1;

      options.forEach((opt, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'glass-dropdown-option';
        btn.setAttribute('role', 'option');
        btn.dataset.value = opt.value;
        btn.style.setProperty('--glass-i', String(idx));

        const isSelected = opt.value === currentVal;
        btn.setAttribute('aria-selected', String(isSelected));
        if (isSelected) {
          btn.classList.add('is-selected');
          focusedIdx = idx;
        }
        if (opt.disabled) {
          btn.disabled = true;
          btn.classList.add('is-disabled');
          btn.setAttribute('data-disabled', '');
        }

        if (STATUS_VALUES.has(opt.value)) {
          const dot = document.createElement('span');
          dot.className = 'glass-option-dot dot dot-' + opt.value;
          dot.setAttribute('aria-hidden', 'true');
          btn.appendChild(dot);
        }

        const text = document.createElement('span');
        text.className = 'glass-option-label';
        text.textContent = opt.textContent.trim();
        btn.appendChild(text);
        btn.insertAdjacentHTML('beforeend', CHECK_SVG);

        btn.addEventListener('mouseenter', () => {
          if (!opt.disabled) setFocusedIndex(idx);
        });

        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (opt.disabled) return;
          selectOption(opt.value);
        });

        listEl.appendChild(btn);
        optionButtons.push(btn);
      });

      menu.appendChild(listEl);

      menu.addEventListener('click', (e) => {
        e.stopPropagation();
      });

      function setFocusedIndex (nextIdx) {
        if (focusedIdx >= 0 && optionButtons[focusedIdx]) {
          optionButtons[focusedIdx].classList.remove('is-focused');
        }
        focusedIdx = nextIdx;
        if (focusedIdx >= 0 && optionButtons[focusedIdx]) {
          optionButtons[focusedIdx].classList.add('is-focused');
          optionButtons[focusedIdx].scrollIntoView({ block: 'nearest' });
        }
      }

      function moveFocus (delta) {
        if (!optionButtons.length) return;
        let idx = focusedIdx;
        for (let step = 0; step < optionButtons.length; step++) {
          idx = (idx + delta + optionButtons.length) % optionButtons.length;
          if (!optionButtons[idx].disabled) {
            setFocusedIndex(idx);
            return;
          }
        }
      }

      function selectOption (val) {
        const prev = getNativeValue();
        setNativeValue(val);
        syncTrigger();
        if (prev !== val) {
          selectEl.dispatchEvent(new Event('change', { bubbles: true }));
        }
        closeActiveDropdown({ focusTrigger: true });
      }

      function handleKeydown (e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closeActiveDropdown({ focusTrigger: true });
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          e.stopPropagation();
          moveFocus(1);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          e.stopPropagation();
          moveFocus(-1);
        } else if (e.key === 'Home') {
          e.preventDefault();
          e.stopPropagation();
          const first = optionButtons.findIndex((b) => !b.disabled);
          if (first >= 0) setFocusedIndex(first);
        } else if (e.key === 'End') {
          e.preventDefault();
          e.stopPropagation();
          for (let i = optionButtons.length - 1; i >= 0; i--) {
            if (!optionButtons[i].disabled) { setFocusedIndex(i); break; }
          }
        } else if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          if (focusedIdx >= 0 && optionButtons[focusedIdx] && !optionButtons[focusedIdx].disabled) {
            selectOption(optionButtons[focusedIdx].dataset.value);
          }
        } else if (e.key === 'Tab') {
          closeActiveDropdown({ immediate: true });
        }
      }

      if (focusedIdx < 0) focusedIdx = optionButtons.findIndex((b) => !b.disabled);
      if (focusedIdx >= 0) setFocusedIndex(focusedIdx);

      document.body.appendChild(menu);
      positionMenu(anchorEl, menu);

      trigger.classList.add('is-open');
      if (statusWrap) statusWrap.classList.add('is-open');
      trigger.setAttribute('aria-expanded', 'true');

      if (gooey && !prefersReducedMotion()) {
        gooey.mountPanel(menu);
        menu.classList.add('is-open');
      } else if (prefersReducedMotion()) {
        menu.classList.add('is-open');
      } else {
        window.requestAnimationFrame(() => {
          if (menu.isConnected && !menu.classList.contains('is-closing')) {
            menu.classList.add('is-open');
          }
        });
      }

      window.addEventListener('keydown', handleKeydown, true);

      let closed = false;
      function close ({ immediate = false, focusTrigger = false } = {}) {
        if (closed) return;
        closed = true;
        window.removeEventListener('keydown', handleKeydown, true);
        trigger.classList.remove('is-open');
        if (statusWrap) statusWrap.classList.remove('is-open');
        trigger.setAttribute('aria-expanded', 'false');

        if (focusTrigger && !trigger.disabled && trigger.isConnected) {
          trigger.focus({ preventScroll: true });
        }

        if (immediate || prefersReducedMotion()) {
          if (gooey) gooey.closePanel(menu, () => menu.remove());
          else menu.remove();
          return;
        }

        menu.classList.remove('is-open');
        menu.classList.add('is-closing');

        if (gooey) {
          gooey.closePanel(menu, () => menu.remove());
        } else {
          window.setTimeout(() => menu.remove(), 190);
        }
      }

      activeDropdown = { selectEl, trigger, menu, close };
    }

    // Allow clicking anywhere on .prop-status-select-wrap pill to toggle menu
    const clickTarget = statusWrap || trigger;
    clickTarget.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openMenu();
    });

    trigger.addEventListener('keydown', (e) => {
      if (activeDropdown && activeDropdown.selectEl === selectEl) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        openMenu();
      }
    });

    syncTrigger();

    const controller = { selectEl, trigger, sync: syncTrigger };
    enhancedSelects.set(selectEl, controller);
    return controller;
  }

  function initCustomDropdowns () {
    SELECT_IDS.forEach((id) => {
      const el = document.getElementById(id);
      if (el) enhanceSelect(el);
    });

    document.addEventListener('click', (e) => {
      if (!activeDropdown) return;
      const { trigger, menu } = activeDropdown;
      const wrap = trigger.closest('.prop-status-select-wrap');
      if (trigger.contains(e.target) || (wrap && wrap.contains(e.target)) || menu.contains(e.target)) return;
      closeActiveDropdown();
    });

    window.addEventListener('resize', () => {
      if (activeDropdown) closeActiveDropdown({ immediate: true });
    });

    window.addEventListener(
      'scroll',
      (e) => {
        if (!activeDropdown) return;
        if (activeDropdown.menu.contains(e.target)) return;
        closeActiveDropdown({ immediate: true });
      },
      true
    );

    const caseList = document.getElementById('case-list');
    if (caseList) {
      caseList.addEventListener('click', () => {
        window.requestAnimationFrame(() => {
          enhancedSelects.forEach((ctrl) => ctrl.sync());
        });
      });
    }
  }

  // ========================================================================
  // 2. Liquid Budding & Retracting Popovers + Viewport Guard
  // ========================================================================
  const POPOVER_CONFIGS = [
    { id: 'filter-popover', triggerId: 'btn-filter-toggle' },
    { id: 'opacity-popover', triggerId: 'btn-opacity-toggle' },
    { id: 'radius-popover', triggerId: 'btn-radius-toggle' },
    { id: 'detail-more-menu', triggerId: 'btn-detail-more' },
  ];

  function resetPopoverGuard (popover) {
    popover.style.removeProperty('translate');
    popover.style.removeProperty('top');
    popover.style.removeProperty('bottom');
    popover.style.removeProperty('max-height');
    popover.style.removeProperty('overflow-y');
    popover.classList.remove('flip-up');
    delete popover.dataset.viewportGuarded;
  }

  function guardPopoverViewport (popover, triggerEl) {
    if (!popover || popover.classList.contains('hidden')) return;

    resetPopoverGuard(popover);

    const pad = 10;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let rect = popover.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;

    if (rect.bottom > vh - pad) {
      const parent = triggerEl || popover.offsetParent || popover.parentElement;
      const parentRect = parent ? parent.getBoundingClientRect() : null;
      const spaceAbove = parentRect ? parentRect.top : rect.top;
      const spaceBelow = parentRect ? vh - parentRect.bottom : vh - rect.bottom;

      if (spaceAbove > spaceBelow && spaceAbove >= Math.min(rect.height + pad, 160)) {
        popover.style.top = 'auto';
        popover.style.bottom = 'calc(100% + 8px)';
        popover.classList.add('flip-up');
        rect = popover.getBoundingClientRect();
      }
    }

    let dx = 0;
    let dy = 0;
    if (rect.right > vw - pad) dx = vw - pad - rect.right;
    if (rect.left + dx < pad) dx = pad - rect.left;
    if (rect.bottom > vh - pad) dy = vh - pad - rect.bottom;
    if (rect.top + dy < pad) dy = pad - rect.top;

    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
      popover.style.translate = Math.round(dx) + 'px ' + Math.round(dy) + 'px';
    }

    // Align bud transform-origin directly with trigger button center
    if (triggerEl) {
      const tRect = triggerEl.getBoundingClientRect();
      const finalLeft = rect.left + dx;
      const ox = Math.max(14, Math.min(rect.width - 14, (tRect.left + tRect.width / 2) - finalLeft));
      popover.style.setProperty('--bud-origin-x', Math.round(ox) + 'px');
    }

    const maxH = vh - pad * 2;
    if (rect.height > maxH && maxH > 80) {
      popover.style.maxHeight = Math.floor(maxH) + 'px';
      popover.style.overflowY = 'auto';
    }

    popover.dataset.viewportGuarded = '1';
  }

  // Expose smooth liquid close helper for popovers & modals
  window.hideLiquidOverlay = function (el, isModal = false) {
    if (!el || el.classList.contains('hidden')) return;
    if (prefersReducedMotion()) {
      el.classList.remove('is-closing');
      el.classList.add('hidden');
      return;
    }
    if (el.classList.contains('is-closing')) return;
    el.classList.add('is-closing');
    window.setTimeout(() => {
      el.classList.remove('is-closing');
      el.classList.add('hidden');
    }, isModal ? 175 : 165);
  };

  function initPopoverViewportGuards () {
    POPOVER_CONFIGS.forEach(({ id, triggerId }) => {
      const popover = document.getElementById(id);
      const triggerEl = document.getElementById(triggerId);
      if (!popover) return;
      popover.classList.add('liquid-bud-popover');

      let isGuarding = false;
      let wasHidden = popover.classList.contains('hidden');

      const runGuard = () => {
        if (isGuarding) return;
        isGuarding = true;
        try {
          guardPopoverViewport(popover, triggerEl);
        } finally {
          obs.takeRecords();
          queueMicrotask(() => {
            isGuarding = false;
          });
        }
      };

      const runReset = () => {
        if (isGuarding) return;
        isGuarding = true;
        try {
          resetPopoverGuard(popover);
        } finally {
          obs.takeRecords();
          queueMicrotask(() => {
            isGuarding = false;
          });
        }
      };

      const obs = new MutationObserver(() => {
        if (isGuarding) return;
        const isHidden = popover.classList.contains('hidden');
        if (isHidden) {
          wasHidden = true;
          if (popover.classList.contains('is-closing')) {
            isGuarding = true;
            try {
              popover.classList.remove('is-closing');
            } finally {
              obs.takeRecords();
              queueMicrotask(() => {
                isGuarding = false;
              });
            }
          }
          runReset();
          if (activeDropdown && popover.contains(activeDropdown.selectEl)) {
            closeActiveDropdown({ immediate: true });
          }
        } else if (wasHidden && !popover.classList.contains('is-closing')) {
          wasHidden = false;
          runGuard();
          window.requestAnimationFrame(() => {
            if (!popover.classList.contains('hidden') && !popover.classList.contains('is-closing')) {
              runGuard();
            }
          });
        }
      });

      obs.observe(popover, { attributes: true, attributeFilter: ['class'] });
      if (!wasHidden) runGuard();
    });

    window.addEventListener('resize', () => {
      POPOVER_CONFIGS.forEach(({ id, triggerId }) => {
        const p = document.getElementById(id);
        const t = document.getElementById(triggerId);
        if (p && !p.classList.contains('hidden')) guardPopoverViewport(p, t);
      });
    });
  }

  // ========================================================================
  // 3. Smooth Gliding Tab Indicators (detail-tabs + non-WebGL2 fallback)
  // ========================================================================
  const tabControllers = [];

  function setupGlidingContainer (container) {
    if (!container || container.dataset.glideInit === '1') return;
    container.dataset.glideInit = '1';

    const isSegmented = container.classList.contains('segmented-tabs');
    const isDetailTabs = container.classList.contains('detail-tabs');
    const tabSelector = isDetailTabs ? '.detail-tab' : '.seg-tab';

    if (window.getComputedStyle(container).position === 'static') {
      container.style.position = 'relative';
    }
    container.classList.add('has-glide', 'has-glide-indicator');

    let indicator = container.querySelector(':scope > .tab-glide-indicator');
    if (!indicator) {
      indicator = document.createElement('span');
      indicator.className = 'tab-glide-indicator';
      indicator.setAttribute('aria-hidden', 'true');
      container.insertBefore(indicator, container.firstChild);
    }

    let hasMeasuredOnce = false;

    function update (instant = false) {
      const activeTab = container.querySelector(tabSelector + '.active');
      if (!activeTab || activeTab.offsetWidth === 0 || container.offsetWidth === 0) {
        indicator.style.opacity = '0';
        hasMeasuredOnce = false;
        return;
      }

      const left = activeTab.offsetLeft;
      const width = activeTab.offsetWidth;
      const shouldSnap = instant || !hasMeasuredOnce || prefersReducedMotion();

      if (shouldSnap) indicator.style.transition = 'none';
      if (isSegmented) {
        indicator.style.top = activeTab.offsetTop + 'px';
        indicator.style.height = activeTab.offsetHeight + 'px';
      }

      indicator.style.width = width + 'px';
      indicator.style.transform = 'translate3d(' + left + 'px, 0, 0)';
      indicator.style.opacity = '1';

      if (shouldSnap) {
        void indicator.offsetWidth;
        if (!prefersReducedMotion()) indicator.style.removeProperty('transition');
      }
      hasMeasuredOnce = true;
    }

    new MutationObserver(() => update(false)).observe(container, {
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
      childList: true,
    });

    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => update(!hasMeasuredOnce));
      ro.observe(container);
      container.querySelectorAll(tabSelector).forEach((btn) => ro.observe(btn));
    }

    update(true);
    tabControllers.push({ container, update });
  }

  function refreshAllTabIndicators (instant = false) {
    tabControllers.forEach((ctrl) => ctrl.update(instant));
  }

  function initGlidingTabs () {
    const hasWebGL2 = !!(window.BilalGlass && window.BilalGlass.getEngine && window.BilalGlass.getEngine());
    const selector = hasWebGL2 ? '.detail-tabs' : '.segmented-tabs, .detail-tabs';
    document.querySelectorAll(selector).forEach((c) => setupGlidingContainer(c));

    ['modal-settings', 'workbench-view', 'detail-content', 'section-emails'].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      new MutationObserver(() => {
        if (!el.classList.contains('hidden')) {
          window.requestAnimationFrame(() => refreshAllTabIndicators(true));
        }
      }).observe(el, { attributes: true, attributeFilter: ['class'] });
    });

    window.addEventListener('resize', () => refreshAllTabIndicators(true));
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => refreshAllTabIndicators(true)).catch(() => {});
    }
  }

  // ========================================================================
  // 4. Keyboard Accessible Clickable Case Cards
  // ========================================================================
  function initClickableCardKeyboard () {
    const caseList = document.getElementById('case-list');
    if (!caseList) return;
    caseList.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target && e.target.closest ? e.target.closest('.case-item') : null;
      if (!card || e.target.closest('.pin-btn')) return;
      e.preventDefault();
      card.click();
    });
  }

  function init () {
    initCustomDropdowns();
    initPopoverViewportGuards();
    initGlidingTabs();
    initClickableCardKeyboard();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
