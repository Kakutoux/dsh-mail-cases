/* ==========================================================================
   Mail Cases — Liquid Glass Pointer Interactions Engine
   Zero dependencies · Pure Pointer Events · 60fps CSS Transform Physics
   1. Draggable Liquid Glass Segmented Control (click + drag + spring snap)
   2. Video-1 Gooey Stretching Dropdowns (search scope, status split, popovers)
   3. Gliding Hover Pill Highlight inside dropdown menus
   4. Video-2 Liquid Bloom & Retract Overlay Helper (window.hideLiquidOverlay)
   5. Wallpaper Manager (built-in natural light presets + local upload)
   6. rAF-throttled Glass Opacity & Continuous Corner Radius Controls
   ========================================================================== */

(function () {
  'use strict';

  const WALLPAPER_KEY = 'mc_wallpaper';
  const OPACITY_KEY = 'mc_glass_opacity';
  const RADIUS_KEY = 'mc_glass_radius';

  const BUILTIN_WALLPAPERS = [
    {
      id: 'default-photo',
      label: '晴海山影',
      css: 'url("./wallpaper.jpg") center / cover no-repeat',
      preview: 'url("./wallpaper.jpg") center / cover no-repeat',
    },
    {
      id: 'mist-pine',
      label: '晨雾松林',
      css: 'linear-gradient(180deg, #D9E5EC 0%, #BCCED7 38%, #7E9AA6 68%, #3E5866 100%)',
      preview: 'linear-gradient(180deg, #D9E5EC 0%, #7E9AA6 65%, #3E5866 100%)',
    },
    {
      id: 'silver-dune',
      label: '暖银沙丘',
      css: 'radial-gradient(ellipse at 25% 18%, #F6F1E9 0%, transparent 55%), linear-gradient(155deg, #ECE7DF 0%, #D7CFC4 48%, #B4ABA0 100%)',
      preview: 'linear-gradient(155deg, #F4EFE8 0%, #D7CFC4 50%, #A89E92 100%)',
    },
    {
      id: 'alpine-slate',
      label: '高山石板',
      css: 'radial-gradient(ellipse at 70% 15%, rgba(226, 232, 240, 0.9) 0%, transparent 55%), linear-gradient(165deg, #CBD5E1 0%, #94A3B8 46%, #475569 100%)',
      preview: 'linear-gradient(165deg, #CBD5E1 0%, #64748B 65%, #334155 100%)',
    },
    {
      id: 'dusk-olive',
      label: '暮色青苔',
      css: 'radial-gradient(ellipse at 30% 20%, rgba(227, 232, 224, 0.85) 0%, transparent 55%), linear-gradient(160deg, #D9DFD6 0%, #9BA79A 52%, #556157 100%)',
      preview: 'linear-gradient(160deg, #D9DFD6 0%, #8A978A 55%, #465248 100%)',
    },
  ];

  const segmentedRegistry = [];
  const gooeyPopovers = new WeakMap();
  const activeGooeySurfaces = new WeakMap();
  const activeGooeyModals = new WeakMap();

  function isLite () {
    return document.documentElement.getAttribute('data-lite') === 'true';
  }

  function reducedMotion () {
    return isLite() || !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  // ========================================================================
  // 0. Video-2 Liquid Glass Bloom & Retract Overlay Closer
  // ========================================================================
  const activePopovers = new Set();
  const willChangeTimers = new WeakMap();

  function withWillChange (el, ms = 280) {
    if (!el || reducedMotion()) return;
    const prev = willChangeTimers.get(el);
    if (prev) clearTimeout(prev);
    el.style.willChange = 'transform, opacity';
    const timer = window.setTimeout(() => {
      el.style.willChange = '';
      willChangeTimers.delete(el);
    }, ms);
    willChangeTimers.set(el, timer);
  }

  function closeOtherPopovers (exceptEl) {
    Array.from(activePopovers).forEach((el) => {
      if (el === exceptEl) return;
      const ctrl = gooeyPopovers.get(el);
      if (ctrl && typeof ctrl.close === 'function') ctrl.close();
      else if (el._lgSplitCtrl && typeof el._lgSplitCtrl.close === 'function') el._lgSplitCtrl.close();
    });
  }

  window.hideLiquidOverlay = function (el, isModal = false) {
    if (!el || el.classList.contains('hidden')) return;
    const modalEntry = activeGooeyModals.get(el);
    if (modalEntry && modalEntry.gooey && modalEntry.card) {
      if (el.classList.contains('is-closing')) return;
      el.classList.add('is-closing');
      try {
        modalEntry.gooey.closePanel(modalEntry.card, () => {
          activeGooeyModals.delete(el);
          el.classList.remove('is-closing', 'is-gooey-modal');
          el.classList.add('hidden');
        });
        return;
      } catch {
        activeGooeyModals.delete(el);
        el.classList.remove('is-gooey-modal');
      }
    }
    const ctrl = gooeyPopovers.get(el);
    if (ctrl && typeof ctrl.close === 'function') {
      ctrl.close();
      return;
    }
    if (reducedMotion()) {
      el.classList.remove('is-closing', 'is-gooey-modal');
      el.classList.add('hidden');
      return;
    }
    if (el.classList.contains('is-closing')) return;
    const card = isModal ? el.querySelector('.modal-card, .lightbox-card') : el;
    if (card) withWillChange(card, isModal ? 240 : 200);
    el.classList.add('is-closing');
    window.setTimeout(() => {
      el.classList.remove('is-closing', 'is-gooey-modal');
      el.classList.add('hidden');
    }, isModal ? 210 : 175);
  };

  function setOriginFromTrigger (targetEl, triggerEl) {
    if (!targetEl || !triggerEl) return;
    const tr = triggerEl.getBoundingClientRect();
    const pr = targetEl.getBoundingClientRect();
    if (tr.width < 1 || tr.height < 1 || pr.width < 1 || pr.height < 1) return;
    const tx = tr.left + tr.width / 2;
    const ty = tr.top + tr.height / 2;
    const px = pr.left + pr.width / 2;
    const py = pr.top + pr.height / 2;
    const ox = Math.max(-160, Math.min(160, Math.round((tx - px) * 0.25)));
    const oy = Math.max(-120, Math.min(120, Math.round((ty - py) * 0.25)));
    targetEl.style.setProperty('--bloom-ox', ox + 'px');
    targetEl.style.setProperty('--bloom-oy', oy + 'px');
    targetEl.style.transformOrigin = Math.round(Math.max(0, Math.min(pr.width, tx - pr.left))) + 'px ' +
      Math.round(Math.max(0, Math.min(pr.height, ty - pr.top))) + 'px';
  }

  // Defer inner button mounting until after the 260ms stretch settles so Frame 1 stays silky 60fps.
  const deferredMountTimers = new WeakMap();
  function scheduleDeferredButtonMount (rootEl, delayMs = 260) {
    if (!rootEl || isLite() || reducedMotion()) return;
    const prev = deferredMountTimers.get(rootEl);
    if (prev) clearTimeout(prev);
    const t = window.setTimeout(() => {
      deferredMountTimers.delete(rootEl);
      if (rootEl.classList.contains('hidden')) return;
      if (rootEl.classList.contains('liquid-panel') && !rootEl.classList.contains('open')) return;
      mountAllGlassButtons(rootEl, true);
    }, delayMs);
    deferredMountTimers.set(rootEl, t);
  }

  function openGooeySurface (panelEl, triggerEl, opts = {}) {
    if (!panelEl) return;
    panelEl.classList.add('open');
    if (triggerEl && !reducedMotion()) {
      const gooey = getOrCreateGooey(triggerEl, opts.from || 'bottom');
      if (gooey) {
        activeGooeySurfaces.set(panelEl, { gooey, triggerEl });
        try {
          gooey.mountPanel(panelEl);
          scheduleDeferredButtonMount(panelEl, 260);
          return;
        } catch {
          activeGooeySurfaces.delete(panelEl);
        }
      }
    }
    activeGooeySurfaces.delete(panelEl);
    withWillChange(panelEl, 300);
    if (triggerEl && !reducedMotion()) {
      setOriginFromTrigger(panelEl, triggerEl);
    }
    scheduleDeferredButtonMount(panelEl, 260);
  }

  function closeGooeySurface (panelEl, onDone) {
    if (!panelEl) {
      if (typeof onDone === 'function') onDone();
      return;
    }
    const entry = activeGooeySurfaces.get(panelEl);
    if (entry && entry.gooey && !reducedMotion()) {
      activeGooeySurfaces.delete(panelEl);
      try {
        entry.gooey.closePanel(panelEl, () => {
          panelEl.classList.remove('open');
          if (typeof onDone === 'function') onDone();
        });
        return;
      } catch {}
    }
    activeGooeySurfaces.delete(panelEl);
    withWillChange(panelEl, 240);
    panelEl.classList.remove('open');
    if (typeof onDone === 'function') {
      if (reducedMotion()) onDone();
      else window.setTimeout(onDone, 220);
    }
  }

  function openGooeyModal (backdropEl, triggerEl, opts = {}) {
    if (!backdropEl) return;
    backdropEl.classList.remove('is-closing', 'hidden', 'is-gooey-modal');
    const card = backdropEl.querySelector('.modal-card, .lightbox-card');
    if (!card) return;
    if (triggerEl && !reducedMotion()) {
      const tr = triggerEl.getBoundingClientRect();
      if (tr.width >= 1 && tr.height >= 1) {
        const gooey = getOrCreateGooey(triggerEl, opts.from || 'top');
        if (gooey) {
          backdropEl.classList.add('is-gooey-modal');
          activeGooeyModals.set(backdropEl, { gooey, card, triggerEl });
          try {
            gooey.mountPanel(card);
            requestAnimationFrame(() => {
              if (!backdropEl.classList.contains('hidden')) mountAllGlassButtons(backdropEl, true);
            });
            scheduleDeferredButtonMount(backdropEl, 260);
            return;
          } catch {
            activeGooeyModals.delete(backdropEl);
            backdropEl.classList.remove('is-gooey-modal');
          }
        }
      }
    }
    card.style.removeProperty('--bloom-ox');
    card.style.removeProperty('--bloom-oy');
    withWillChange(card, 320);
    if (triggerEl && !reducedMotion()) {
      requestAnimationFrame(() => setOriginFromTrigger(card, triggerEl));
    }
    requestAnimationFrame(() => {
      if (!backdropEl.classList.contains('hidden')) mountAllGlassButtons(backdropEl, true);
    });
    scheduleDeferredButtonMount(backdropEl, 260);
  }

  // Self-healing gliding pill hover highlight inside dropdown menus (survives innerHTML updates)
  function attachMenuHoverGlide (menuEl, itemSelector = '.dropdown-item') {
    if (!menuEl || menuEl._lgGlideInit) return;
    menuEl._lgGlideInit = true;

    const pill = document.createElement('span');
    pill.className = 'dd-glide-pill';
    pill.setAttribute('aria-hidden', 'true');
    const ensurePill = () => {
      if (pill.parentNode !== menuEl) menuEl.insertBefore(pill, menuEl.firstChild);
    };
    ensurePill();

    function moveTo (item) {
      ensurePill();
      if (!item || item.offsetHeight === 0) {
        pill.style.opacity = '0';
        return;
      }
      pill.style.opacity = '1';
      pill.style.height = item.offsetHeight + 'px';
      pill.style.transform = 'translateY(' + item.offsetTop + 'px)';
    }

    menuEl.addEventListener('pointerover', (e) => {
      const item = e.target && e.target.closest ? e.target.closest(itemSelector) : null;
      if (item && menuEl.contains(item)) {
        pill.classList.toggle('is-danger', item.classList.contains('danger'));
        moveTo(item);
      }
    });
    menuEl.addEventListener('pointerleave', () => {
      pill.style.opacity = '0';
    });
  }

  // ========================================================================
  // 0b. Authentic Pre-Warmed WebGL2 Gooey SDF Stretch (only 6 small popovers + follow-up card)
  // ========================================================================
  function getOrCreateGooey (triggerEl, from = 'top') {
    if (isLite()) return null;
    if (!window.BilalGlass || typeof window.BilalGlass.attachGooeyTrigger !== 'function') return null;
    if (triggerEl._lgGooey) return triggerEl._lgGooey;
    try {
      const ctrl = window.BilalGlass.attachGooeyTrigger(triggerEl, {
        opening: 'stretch',
        tempo: 'quick',
        surface: 'hybrid',
        from,
      });
      triggerEl._lgGooey = ctrl || null;
      return triggerEl._lgGooey;
    } catch {
      return null;
    }
  }

  function resetPopoverClamp (el) {
    if (!el || el.dataset.clamped !== '1') return;
    el.style.left = '';
    el.style.right = '';
    delete el.dataset.clamped;
  }

  function clampPopoverToViewport (el) {
    if (!el || el.classList.contains('hidden')) return;
    resetPopoverClamp(el);
    const r = el.getBoundingClientRect();
    if (r.width < 1) return;
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    const pad = 8;
    if (r.left < pad || r.right > vw - pad) {
      let targetLeft = r.right > vw - pad ? (vw - pad - r.width) : r.left;
      if (targetLeft < pad) targetLeft = pad;
      const op = el.offsetParent;
      const opLeft = op ? op.getBoundingClientRect().left + (op.clientLeft || 0) : 0;
      el.style.left = Math.round(targetLeft - opLeft) + 'px';
      el.style.right = 'auto';
      el.dataset.clamped = '1';
    }
  }

  function initGooeyPopover (triggerEl, popoverEl, opts = {}) {
    if (!triggerEl || !popoverEl) return null;
    if (gooeyPopovers.has(popoverEl)) return gooeyPopovers.get(popoverEl);

    const from = opts.from || 'top';
    let closing = false;
    let closeTimer = 0;

    // Pre-warm the trigger once so clicking opens with 0ms cold-start
    if (!reducedMotion()) {
      requestAnimationFrame(() => getOrCreateGooey(triggerEl, from));
    }

    function open () {
      closeOtherPopovers(popoverEl);
      if (closeTimer) { clearTimeout(closeTimer); closeTimer = 0; }
      closing = false;
      popoverEl.dataset.dropFrom = from;
      popoverEl.classList.remove('is-closing', 'hidden');
      triggerEl.setAttribute('aria-expanded', 'true');
      activePopovers.add(popoverEl);
      clampPopoverToViewport(popoverEl);
      const gooey = !reducedMotion() ? getOrCreateGooey(triggerEl, from) : null;
      if (gooey) {
        try { gooey.mountPanel(popoverEl); } catch {}
      }
      if (typeof opts.onOpen === 'function') opts.onOpen();
      clampPopoverToViewport(popoverEl);
      mountAllGlassButtons(popoverEl);
      requestAnimationFrame(() => {
        clampPopoverToViewport(popoverEl);
        mountAllGlassButtons(popoverEl);
      });
    }

    function close () {
      if (popoverEl.classList.contains('hidden') || closing) return;
      triggerEl.setAttribute('aria-expanded', 'false');
      activePopovers.delete(popoverEl);
      const gooey = triggerEl._lgGooey;
      if (gooey && !reducedMotion()) {
        closing = true;
        try {
          gooey.closePanel(popoverEl, () => {
            closing = false;
            popoverEl.classList.remove('is-closing');
            popoverEl.classList.add('hidden');
            resetPopoverClamp(popoverEl);
          });
          return;
        } catch {
          closing = false;
        }
      }
      if (reducedMotion()) {
        popoverEl.classList.remove('is-closing');
        popoverEl.classList.add('hidden');
        resetPopoverClamp(popoverEl);
        return;
      }
      closing = true;
      withWillChange(popoverEl, 200);
      popoverEl.classList.add('is-closing');
      closeTimer = window.setTimeout(() => {
        closeTimer = 0;
        closing = false;
        popoverEl.classList.remove('is-closing');
        popoverEl.classList.add('hidden');
        resetPopoverClamp(popoverEl);
      }, 175);
    }

    function toggle () {
      if (popoverEl.classList.contains('hidden') || closing) open();
      else close();
    }

    const ctrl = { open, close, toggle };
    gooeyPopovers.set(popoverEl, ctrl);
    return ctrl;
  }

  function toggleGooeyPopover (popoverEl, triggerEl, opts) {
    if (!popoverEl) return;
    let ctrl = gooeyPopovers.get(popoverEl);
    if (!ctrl && triggerEl) ctrl = initGooeyPopover(triggerEl, popoverEl, opts);
    if (ctrl) ctrl.toggle();
    else popoverEl.classList.toggle('hidden');
  }

  // ========================================================================
  // 1. Draggable Liquid Glass Segmented Control
  // ========================================================================
  function initDraggableSegmentedControl (trackEl, onChange) {
    if (!trackEl) return null;
    if (trackEl._lgSegCtrl) return trackEl._lgSegCtrl;

    const thumb = trackEl.querySelector('.lg-seg-thumb');
    const options = Array.from(trackEl.querySelectorAll('.lg-seg-option'));
    if (!thumb || !options.length) return null;

    let activeIndex = Math.max(0, options.findIndex((o) => o.classList.contains('active')));
    let isDragging = false;
    let pointerDownId = -1;

    function usesBilalLens () {
      return trackEl.classList.contains('has-bilal-lens') && !isLite();
    }

    function positionThumbTo (index, instant) {
      const opt = options[index];
      if (!opt || opt.offsetWidth === 0 || trackEl.offsetWidth === 0) {
        thumb.style.opacity = '0';
        return;
      }
      thumb.style.opacity = '1';
      if (instant) {
        const prev = thumb.style.transition;
        thumb.style.transition = 'none';
        thumb.style.width = opt.offsetWidth + 'px';
        thumb.style.transform = 'translateX(' + (opt.offsetLeft - 3) + 'px)';
        void thumb.offsetWidth;
        thumb.style.transition = prev || '';
      } else {
        thumb.style.width = opt.offsetWidth + 'px';
        thumb.style.transform = 'translateX(' + (opt.offsetLeft - 3) + 'px)';
      }
    }

    function setActiveClasses (index) {
      options.forEach((o, i) => {
        const active = i === index;
        o.classList.toggle('active', active);
        if (o.getAttribute('role') === 'tab') {
          o.setAttribute('aria-selected', String(active));
        }
      });
    }

    function getClosestIndex (relX) {
      let bestIdx = activeIndex;
      let minDist = Infinity;
      options.forEach((opt, i) => {
        const center = opt.offsetLeft + opt.offsetWidth / 2;
        const dist = Math.abs(relX - center);
        if (dist < minDist) {
          minDist = dist;
          bestIdx = i;
        }
      });
      return bestIdx;
    }

    function dragMove (relX) {
      const maxLeft = Math.max(0, trackEl.clientWidth - thumb.offsetWidth - 6);
      const desired = Math.max(0, Math.min(maxLeft, relX - thumb.offsetWidth / 2 - 3));
      thumb.style.transform = 'translateX(' + desired + 'px) scale(1.03)';
      const hoveredIdx = getClosestIndex(relX);
      setActiveClasses(hoveredIdx);
    }

    trackEl.addEventListener('pointerdown', (e) => {
      if (usesBilalLens()) return;
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      isDragging = true;
      pointerDownId = e.pointerId;
      trackEl.classList.add('dragging');
      try { trackEl.setPointerCapture(e.pointerId); } catch {}
      const relX = e.clientX - trackEl.getBoundingClientRect().left;
      dragMove(relX);
    });

    trackEl.addEventListener('pointermove', (e) => {
      if (usesBilalLens()) return;
      if (!isDragging || e.pointerId !== pointerDownId) return;
      const relX = e.clientX - trackEl.getBoundingClientRect().left;
      dragMove(relX);
    });

    function endDrag (e) {
      if (!isDragging || e.pointerId !== pointerDownId) return;
      isDragging = false;
      pointerDownId = -1;
      trackEl.classList.remove('dragging');
      try { trackEl.releasePointerCapture(e.pointerId); } catch {}
      const relX = e.clientX - trackEl.getBoundingClientRect().left;
      const nextIndex = getClosestIndex(relX);
      const changed = nextIndex !== activeIndex;
      activeIndex = nextIndex;
      setActiveClasses(activeIndex);
      positionThumbTo(activeIndex, false);
      const val = options[activeIndex].getAttribute('data-val');
      if (changed && typeof onChange === 'function') {
        onChange(val, options[activeIndex]);
      } else if (typeof onChange === 'function' && trackEl.classList.contains('is-deselected')) {
        trackEl.classList.remove('is-deselected');
        onChange(val, options[activeIndex]);
      }
    }

    trackEl.addEventListener('pointerup', endDrag);
    trackEl.addEventListener('pointercancel', endDrag);

    options.forEach((opt, i) => {
      opt.addEventListener('click', () => {
        if (!usesBilalLens()) return;
        const changed = i !== activeIndex || trackEl.classList.contains('is-deselected');
        activeIndex = i;
        trackEl.classList.remove('is-deselected');
        setActiveClasses(i);
        positionThumbTo(i, true);
        if (changed && typeof onChange === 'function') {
          onChange(opt.getAttribute('data-val'), opt);
        }
      });
      opt.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activeIndex = i;
          trackEl.classList.remove('is-deselected');
          setActiveClasses(i);
          positionThumbTo(i, false);
          if (typeof onChange === 'function') onChange(opt.getAttribute('data-val'), opt);
        }
      });
    });

    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => {
        if (!isDragging && !trackEl.classList.contains('is-deselected')) {
          positionThumbTo(activeIndex, true);
        }
      });
      ro.observe(trackEl);
    }

    const ctrl = {
      sync (val, opts = {}) {
        const idx = options.findIndex((o) => o.getAttribute('data-val') === String(val));
        if (idx < 0) {
          trackEl.classList.add('is-deselected');
          options.forEach((o) => {
            o.classList.remove('active');
            if (o.getAttribute('role') === 'tab') o.setAttribute('aria-selected', 'false');
          });
          thumb.style.opacity = '0';
          return;
        }
        trackEl.classList.remove('is-deselected');
        activeIndex = idx;
        setActiveClasses(idx);
        positionThumbTo(idx, !!opts.instant);
      },
      reposition (instant = true) {
        if (trackEl.classList.contains('is-deselected')) {
          thumb.style.opacity = '0';
          return;
        }
        positionThumbTo(activeIndex, instant);
      },
    };

    trackEl._lgSegCtrl = ctrl;
    segmentedRegistry.push(ctrl);
    requestAnimationFrame(() => positionThumbTo(activeIndex, true));
    return ctrl;
  }

  function syncAllSegmented () {
    segmentedRegistry.forEach((ctrl) => ctrl.reposition(true));
  }

  // ========================================================================
  // 2. Vertical Draggable Liquid Split Dropdown (Video 1: upward stretch)
  // ========================================================================
  function initLiquidSplitDropdown (triggerEl, menuEl, onSelect) {
    if (!triggerEl || !menuEl) return null;
    if (menuEl._lgSplitCtrl) return menuEl._lgSplitCtrl;

    const hl = menuEl.querySelector('.liquid-dd-highlight');
    const opts = Array.from(menuEl.querySelectorAll('.liquid-dd-option'));
    if (!hl || !opts.length) return null;

    // Portal out of any parent [data-glass-popup] so Bilal's nested listbox CSS/morph never hides options
    if (menuEl.parentNode !== document.body) {
      document.body.appendChild(menuEl);
    }

    let dragging = false;
    let pointerId = -1;
    let activeIdx = 0;

    function positionMenu () {
      const r = triggerEl.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return;
      const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
      const vh = window.innerHeight || document.documentElement.clientHeight || 720;
      const menuW = Math.max(152, Math.round(r.width));
      menuEl.style.minWidth = menuW + 'px';
      let left = Math.round(r.left);
      if (left + menuW > vw - 8) left = Math.max(8, vw - menuW - 8);
      if (left < 8) left = 8;
      let bottom = Math.round(vh - r.top + 8);
      if (bottom < 8) bottom = 8;
      menuEl.style.left = left + 'px';
      menuEl.style.bottom = bottom + 'px';
      menuEl.style.top = 'auto';
      menuEl.style.right = 'auto';
    }

    function moveHighlight (idx, instant) {
      activeIdx = Math.max(0, Math.min(opts.length - 1, idx));
      const target = opts[activeIdx];
      if (!target || target.offsetHeight === 0) return;
      if (instant) {
        const prev = hl.style.transition;
        hl.style.transition = 'none';
        hl.style.height = target.offsetHeight + 'px';
        hl.style.transform = 'translateY(' + (target.offsetTop - 4) + 'px)';
        void hl.offsetHeight;
        hl.style.transition = prev || '';
      } else {
        hl.style.height = target.offsetHeight + 'px';
        hl.style.transform = 'translateY(' + (target.offsetTop - 4) + 'px)';
      }
      opts.forEach((o, i) => o.classList.toggle('highlighted', i === activeIdx));
    }

    function getIdxFromY (relY) {
      let best = activeIdx;
      let minD = Infinity;
      opts.forEach((o, i) => {
        const center = o.offsetTop + o.offsetHeight / 2;
        const d = Math.abs(relY - center);
        if (d < minD) {
          minD = d;
          best = i;
        }
      });
      return best;
    }

    let closeTimer = 0;

    if (!reducedMotion()) {
      requestAnimationFrame(() => getOrCreateGooey(triggerEl, 'bottom'));
    }

    function open () {
      closeOtherPopovers(menuEl);
      if (closeTimer) { clearTimeout(closeTimer); closeTimer = 0; }
      positionMenu();
      menuEl.dataset.dropFrom = 'bottom';
      menuEl.classList.remove('is-closing', 'hidden');
      menuEl.classList.add('open');
      triggerEl.setAttribute('aria-expanded', 'true');
      activePopovers.add(menuEl);
      const gooey = !reducedMotion() ? getOrCreateGooey(triggerEl, 'bottom') : null;
      if (gooey) {
        if (typeof gooey.refresh === 'function') {
          try { gooey.refresh(); } catch {}
        }
        try { gooey.mountPanel(menuEl); } catch {}
      }
      requestAnimationFrame(() => {
        positionMenu();
        moveHighlight(activeIdx, true);
      });
    }

    window.addEventListener('resize', () => {
      if (menuEl.classList.contains('open')) positionMenu();
    });

    function close () {
      if (!menuEl.classList.contains('open')) return;
      menuEl.classList.remove('dragging');
      triggerEl.setAttribute('aria-expanded', 'false');
      activePopovers.delete(menuEl);
      const gooey = triggerEl._lgGooey;
      if (gooey && !reducedMotion()) {
        try {
          gooey.closePanel(menuEl, () => {
            menuEl.classList.remove('is-closing', 'open');
          });
          return;
        } catch {}
      }
      if (reducedMotion()) {
        menuEl.classList.remove('is-closing', 'open');
        return;
      }
      withWillChange(menuEl, 190);
      menuEl.classList.add('is-closing');
      closeTimer = window.setTimeout(() => {
        closeTimer = 0;
        menuEl.classList.remove('is-closing', 'open');
      }, 165);
    }

    triggerEl.addEventListener('click', (e) => {
      e.stopPropagation();
      if (menuEl.classList.contains('open')) close();
      else open();
    });

    menuEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      e.stopPropagation();
      dragging = true;
      pointerId = e.pointerId;
      menuEl.classList.add('dragging');
      try { menuEl.setPointerCapture(e.pointerId); } catch {}
      const relY = e.clientY - menuEl.getBoundingClientRect().top;
      moveHighlight(getIdxFromY(relY), false);
    });

    menuEl.addEventListener('pointermove', (e) => {
      if (!dragging || e.pointerId !== pointerId) return;
      const relY = e.clientY - menuEl.getBoundingClientRect().top;
      activeIdx = getIdxFromY(relY);
      const maxTop = Math.max(0, menuEl.clientHeight - hl.offsetHeight - 8);
      const y = Math.max(0, Math.min(maxTop, relY - hl.offsetHeight / 2 - 4));
      hl.style.transform = 'translateY(' + y + 'px) scale(1.02)';
      opts.forEach((o, i) => o.classList.toggle('highlighted', i === activeIdx));
    });

    function finishDrag (e) {
      if (!dragging || e.pointerId !== pointerId) return;
      dragging = false;
      pointerId = -1;
      menuEl.classList.remove('dragging');
      try { menuEl.releasePointerCapture(e.pointerId); } catch {}
      moveHighlight(activeIdx, false);
      const chosen = opts[activeIdx];
      if (chosen && typeof onSelect === 'function') {
        onSelect(chosen.getAttribute('data-val'), chosen);
      }
      window.setTimeout(close, 110);
    }

    menuEl.addEventListener('pointerup', finishDrag);
    menuEl.addEventListener('pointercancel', finishDrag);

    menuEl.addEventListener('pointerover', (e) => {
      if (dragging) return;
      const opt = e.target && e.target.closest ? e.target.closest('.liquid-dd-option') : null;
      if (opt) {
        const idx = opts.indexOf(opt);
        if (idx >= 0) moveHighlight(idx, false);
      }
    });

    document.addEventListener('click', (e) => {
      if (!menuEl.classList.contains('open')) return;
      if (menuEl.contains(e.target) || triggerEl.contains(e.target)) return;
      close();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && menuEl.classList.contains('open')) {
        e.stopPropagation();
        close();
      }
    });

    const ctrl = {
      setValue (val) {
        const idx = opts.findIndex((o) => o.getAttribute('data-val') === String(val ?? ''));
        activeIdx = idx >= 0 ? idx : 0;
        moveHighlight(activeIdx, true);
        return opts[activeIdx];
      },
      close,
    };

    menuEl._lgSplitCtrl = ctrl;
    return ctrl;
  }

  // ========================================================================
  // 2b. Video-1 Search Scope Gooey Dropdown (replaces native <select>)
  // ========================================================================
  function initSearchScopeDropdown () {
    const selectEl = document.getElementById('search-scope');
    if (!selectEl || selectEl._lgCustomInit) return;
    selectEl._lgCustomInit = true;

    selectEl.classList.add('native-select-hidden');
    selectEl.tabIndex = -1;
    selectEl.setAttribute('aria-hidden', 'true');

    const trigger = document.createElement('button');
    trigger.id = 'btn-search-scope';
    trigger.type = 'button';
    trigger.className = 'gooey-scope-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');

    const labelSpan = document.createElement('span');
    labelSpan.className = 'gooey-scope-label';
    trigger.appendChild(labelSpan);
    trigger.insertAdjacentHTML(
      'beforeend',
      '<svg class="dd-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>'
    );

    selectEl.insertAdjacentElement('afterend', trigger);

    const menu = document.createElement('div');
    menu.id = 'search-scope-menu';
    menu.className = 'lg-popover gooey-select-menu hidden';
    menu.setAttribute('role', 'listbox');
    const glidePill = document.createElement('span');
    glidePill.className = 'dd-glide-pill';
    glidePill.setAttribute('aria-hidden', 'true');
    menu.appendChild(glidePill);
    Array.from(selectEl.options).forEach((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gooey-select-option';
      btn.setAttribute('role', 'option');
      btn.setAttribute('data-val', opt.value);
      btn.textContent = opt.textContent.trim();
      menu.appendChild(btn);
    });
    document.body.appendChild(menu);

    const pill = menu.querySelector('.dd-glide-pill');
    const optBtns = Array.from(menu.querySelectorAll('.gooey-select-option'));

    function syncLabel () {
      const sel = selectEl.options[selectEl.selectedIndex] || selectEl.options[0];
      labelSpan.textContent = sel ? sel.textContent.trim() : '全部';
      optBtns.forEach((b) => {
        b.classList.toggle('is-selected', b.getAttribute('data-val') === selectEl.value);
      });
    }
    syncLabel();

    function positionMenu () {
      const r = trigger.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const menuW = Math.max(122, Math.round(r.width + 44));
      menu.style.minWidth = menuW + 'px';
      let left = r.left - 12;
      if (left + menuW > vw - 10) left = vw - menuW - 10;
      if (left < 10) left = 10;
      let top = r.bottom + 10;
      if (top + 240 > vh) top = Math.max(10, r.top - 240);
      menu.style.left = Math.round(left) + 'px';
      menu.style.top = Math.round(top) + 'px';
    }

    function movePillTo (btn) {
      if (!btn || btn.offsetHeight === 0) {
        pill.style.opacity = '0';
        return;
      }
      pill.style.opacity = '1';
      pill.style.height = btn.offsetHeight + 'px';
      pill.style.transform = 'translateY(' + btn.offsetTop + 'px)';
    }

    const ctrl = initGooeyPopover(trigger, menu, {
      from: 'top',
      onOpen () {
        positionMenu();
        requestAnimationFrame(() => {
          const active = optBtns.find((b) => b.classList.contains('is-selected')) || optBtns[0];
          movePillTo(active);
        });
      },
    });

    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      positionMenu();
      ctrl.toggle();
    });

    menu.addEventListener('pointerover', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('.gooey-select-option') : null;
      if (btn) movePillTo(btn);
    });

    menu.addEventListener('click', (e) => {
      e.stopPropagation();
      const btn = e.target && e.target.closest ? e.target.closest('.gooey-select-option') : null;
      if (!btn) return;
      const val = btn.getAttribute('data-val');
      if (selectEl.value !== val) {
        selectEl.value = val;
        selectEl.dispatchEvent(new Event('change', { bubbles: true }));
      }
      syncLabel();
      ctrl.close();
    });

    document.addEventListener('click', (e) => {
      if (!menu.classList.contains('hidden') && !menu.contains(e.target) && !trigger.contains(e.target)) {
        ctrl.close();
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !menu.classList.contains('hidden')) {
        e.stopPropagation();
        ctrl.close();
      }
    });
    window.addEventListener('resize', () => {
      if (!menu.classList.contains('hidden')) positionMenu();
    });
  }

  // ========================================================================
  // 3. Wallpaper Switcher (Built-in + Local Upload persisted to localStorage)
  // ========================================================================
  function applyWallpaperCss (cssValue) {
    const layer = document.getElementById('wallpaper-layer');
    if (!layer) return;
    layer.style.background = cssValue || BUILTIN_WALLPAPERS[0].css;
    layer.style.backgroundSize = 'cover';
    layer.style.backgroundPosition = 'center';
    if (window.BilalGlass && typeof window.BilalGlass.onWallpaperChange === 'function') {
      window.BilalGlass.onWallpaperChange();
    }
  }

  const SAFE_WALLPAPER_DATA_URL_RE = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

  function loadSavedWallpaper () {
    try {
      const raw = localStorage.getItem(WALLPAPER_KEY);
      if (!raw) return { type: 'preset', id: BUILTIN_WALLPAPERS[0].id };
      const parsed = JSON.parse(raw);
      if (parsed && parsed.type === 'custom' && typeof parsed.dataUrl === 'string' && SAFE_WALLPAPER_DATA_URL_RE.test(parsed.dataUrl)) {
        return parsed;
      }
      if (parsed && parsed.type === 'preset' && parsed.id) {
        return parsed;
      }
    } catch {}
    return { type: 'preset', id: BUILTIN_WALLPAPERS[0].id };
  }

  function initWallpaperManager () {
    const grid = document.getElementById('wallpaper-grid');
    const toggleBtn = document.getElementById('btn-wallpaper-toggle');
    const popover = document.getElementById('wallpaper-popover');
    const fileInput = document.getElementById('wallpaper-file-input');

    const current = loadSavedWallpaper();
    if (current.type === 'custom' && SAFE_WALLPAPER_DATA_URL_RE.test(current.dataUrl)) {
      applyWallpaperCss('url("' + current.dataUrl + '") center / cover no-repeat');
    } else {
      const found = BUILTIN_WALLPAPERS.find((w) => w.id === current.id) || BUILTIN_WALLPAPERS[0];
      applyWallpaperCss(found.css);
    }

    function renderGrid (activeId) {
      if (!grid) return;
      grid.innerHTML = BUILTIN_WALLPAPERS.map((w) =>
        '<button type="button" class="wallpaper-swatch' + (w.id === activeId ? ' active' : '') + '" data-wp-id="' + w.id + '" title="' + w.label + '">' +
        '<span class="wp-preview" style="background:' + w.preview.replace(/"/g, '&quot;') + '"></span>' +
        '<span class="wp-label">' + w.label + '</span>' +
        '</button>'
      ).join('');
    }

    renderGrid(current.type === 'preset' ? current.id : '');

    if (grid) {
      grid.addEventListener('click', (e) => {
        const btn = e.target && e.target.closest ? e.target.closest('[data-wp-id]') : null;
        if (!btn) return;
        const id = btn.getAttribute('data-wp-id');
        const found = BUILTIN_WALLPAPERS.find((w) => w.id === id);
        if (!found) return;
        applyWallpaperCss(found.css);
        renderGrid(found.id);
        try {
          localStorage.setItem(WALLPAPER_KEY, JSON.stringify({ type: 'preset', id: found.id }));
        } catch {}
      });
    }

    const MAX_WALLPAPER_BYTES = 5 * 1024 * 1024;
    const ALLOWED_WP_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
    const ALLOWED_WP_EXT = /\.(jpe?g|png|webp)$/i;
    const notifyWp = (msg, kind) => {
      if (typeof window.__mcToast === 'function') window.__mcToast(msg, kind || 'error');
    };

    if (fileInput) {
      fileInput.addEventListener('change', () => {
        const file = fileInput.files && fileInput.files[0];
        fileInput.value = '';
        if (!file) return;
        const mime = String(file.type || '').toLowerCase();
        const name = String(file.name || '');
        if (!ALLOWED_WP_MIMES.has(mime) || !ALLOWED_WP_EXT.test(name)) {
          notifyWp('仅支持上传 jpg / png / webp 格式壁纸（已禁用 svg）', 'error');
          return;
        }
        if (file.size > MAX_WALLPAPER_BYTES) {
          notifyWp('壁纸图片不能超过 5MB', 'error');
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = String(reader.result || '');
          const img = new Image();
          img.onload = () => {
            const maxW = 1920;
            const scale = img.width > maxW ? maxW / img.width : 1;
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(img.width * scale));
            canvas.height = Math.max(1, Math.round(img.height * scale));
            const ctx = canvas.getContext('2d');
            if (ctx) ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            let finalUrl = '';
            try { finalUrl = canvas.toDataURL('image/jpeg', 0.84); } catch {}
            if (!SAFE_WALLPAPER_DATA_URL_RE.test(finalUrl)) {
              notifyWp('壁纸图片解析失败，请更换 jpg / png / webp 文件', 'error');
              return;
            }
            applyWallpaperCss('url("' + finalUrl + '") center / cover no-repeat');
            renderGrid('');
            try {
              localStorage.setItem(WALLPAPER_KEY, JSON.stringify({ type: 'custom', dataUrl: finalUrl }));
            } catch {
              notifyWp('本地存储空间不足，壁纸仅本次生效', 'warn');
            }
          };
          img.onerror = () => notifyWp('壁纸图片无法解析', 'error');
          img.src = dataUrl;
        };
        reader.readAsDataURL(file);
      });
    }

    if (toggleBtn && popover) {
      const ctrl = initGooeyPopover(toggleBtn, popover, { from: 'top' });
      toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const appearancePop = document.getElementById('appearance-popover');
        if (appearancePop) window.hideLiquidOverlay(appearancePop, false);
        ctrl.toggle();
      });
      popover.addEventListener('click', (e) => e.stopPropagation());
      document.addEventListener('click', () => ctrl.close());
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') ctrl.close();
      });
    }
  }

  // ========================================================================
  // 4. rAF-Throttled Opacity & Continuous Corner Radius Controls
  // ========================================================================
  function initAppearanceControls () {
    const toggleBtn = document.getElementById('btn-appearance-toggle');
    const popover = document.getElementById('appearance-popover');
    const opacitySlider = document.getElementById('opacity-slider');
    const opacityBadge = document.getElementById('opacity-value-badge');
    const radiusSlider = document.getElementById('radius-slider');
    const radiusBadge = document.getElementById('radius-value-badge');

    let opRaf = 0;
    let opTimer = 0;
    let pendingOp = 52;

    let radRaf = 0;
    let radTimer = 0;
    let radTweenRaf = 0;
    let pendingRad = 16;

    let dragEndTimer = 0;

    function beginAppearanceDrag () {
      clearTimeout(dragEndTimer);
      document.documentElement.setAttribute('data-appearance-dragging', 'true');
    }

    function endAppearanceDrag (immediate) {
      clearTimeout(dragEndTimer);
      const finish = () => {
        document.documentElement.removeAttribute('data-appearance-dragging');
        if (toggleBtn && toggleBtn._lgGooey && typeof toggleBtn._lgGooey.refresh === 'function') {
          toggleBtn._lgGooey.refresh();
        }
      };
      if (immediate) finish();
      else dragEndTimer = window.setTimeout(finish, 160);
    }

    function cancelRadiusTween () {
      if (radTweenRaf) {
        cancelAnimationFrame(radTweenRaf);
        radTweenRaf = 0;
      }
    }

    function commitOpacity (v) {
      document.documentElement.style.setProperty('--glass-alpha', (v / 100).toFixed(2));
      document.documentElement.style.setProperty('--glass-blur-px', Math.round(12 + v * 0.12) + 'px');
      if (window.BilalGlass && typeof window.BilalGlass.setGlassAlpha === 'function') {
        window.BilalGlass.setGlassAlpha(v / 100);
      }
    }

    function applyOpacity (val, immediate) {
      let v = Math.max(20, Math.min(88, Math.round(Number(val))));
      if (Number.isNaN(v)) v = 52;
      pendingOp = v;
      if (opacitySlider && opacitySlider.value !== String(v)) opacitySlider.value = String(v);
      if (opacityBadge) opacityBadge.textContent = v + '%';

      if (immediate) {
        if (opRaf) { cancelAnimationFrame(opRaf); opRaf = 0; }
        clearTimeout(opTimer);
        commitOpacity(v);
        try { localStorage.setItem(OPACITY_KEY, String(v)); } catch {}
        return;
      }
      if (!opRaf) {
        opRaf = requestAnimationFrame(() => {
          opRaf = 0;
          commitOpacity(pendingOp);
        });
      }
      clearTimeout(opTimer);
      opTimer = window.setTimeout(() => {
        try { localStorage.setItem(OPACITY_KEY, String(pendingOp)); } catch {}
      }, 120);
    }

    function commitRadius (v) {
      const outer = +Number(v).toFixed(2);
      const inner = Math.max(6, +(outer * 0.65).toFixed(2));
      document.documentElement.style.setProperty('--radius-outer', outer + 'px');
      document.documentElement.style.setProperty('--radius-inner', inner + 'px');
      document.documentElement.style.setProperty('--corner-radius', outer + 'px');
    }

    function applyRadius (val, immediate) {
      let v = Math.max(6, Math.min(28, Number(val)));
      if (Number.isNaN(v)) v = 16;
      pendingRad = v;
      if (radiusSlider && Math.abs(Number(radiusSlider.value) - v) > 0.001) {
        radiusSlider.value = String(v);
      }
      if (radiusBadge) radiusBadge.textContent = Math.round(v) + 'px';

      if (immediate) {
        if (radRaf) { cancelAnimationFrame(radRaf); radRaf = 0; }
        clearTimeout(radTimer);
        commitRadius(v);
        try { localStorage.setItem(RADIUS_KEY, String(Math.round(v))); } catch {}
        return;
      }
      if (!radRaf) {
        radRaf = requestAnimationFrame(() => {
          radRaf = 0;
          commitRadius(pendingRad);
        });
      }
      clearTimeout(radTimer);
      radTimer = window.setTimeout(() => {
        try { localStorage.setItem(RADIUS_KEY, String(Math.round(pendingRad))); } catch {}
      }, 120);
    }

    function tweenRadiusTo (targetVal) {
      cancelRadiusTween();
      const to = Math.max(6, Math.min(28, Number(targetVal)));
      if (Number.isNaN(to)) return;
      if (reducedMotion()) {
        applyRadius(to, true);
        endAppearanceDrag(true);
        return;
      }
      const from = pendingRad;
      if (Math.abs(to - from) < 0.05) {
        applyRadius(to, true);
        endAppearanceDrag(true);
        return;
      }
      beginAppearanceDrag();
      const start = performance.now();
      const duration = 220;
      const tick = (now) => {
        const t = Math.min(1, (now - start) / duration);
        const eased = 1 - Math.pow(1 - t, 3);
        const cur = from + (to - from) * eased;
        applyRadius(cur, t >= 1);
        if (t < 1) {
          radTweenRaf = requestAnimationFrame(tick);
        } else {
          radTweenRaf = 0;
          endAppearanceDrag(true);
        }
      };
      radTweenRaf = requestAnimationFrame(tick);
    }

    if (opacitySlider) {
      let initOp = 52;
      try {
        const s = localStorage.getItem(OPACITY_KEY);
        if (s !== null && !Number.isNaN(Number(s))) initOp = Number(s);
      } catch {}
      applyOpacity(initOp, true);
      opacitySlider.addEventListener('pointerdown', beginAppearanceDrag);
      opacitySlider.addEventListener('input', () => {
        beginAppearanceDrag();
        applyOpacity(opacitySlider.value, false);
        endAppearanceDrag(false);
      });
      opacitySlider.addEventListener('change', () => {
        applyOpacity(opacitySlider.value, true);
        endAppearanceDrag(true);
      });
      opacitySlider.addEventListener('pointerup', () => endAppearanceDrag(false));
      opacitySlider.addEventListener('pointercancel', () => endAppearanceDrag(false));
    }

    if (radiusSlider) {
      let initRad = 16;
      try {
        const s = localStorage.getItem(RADIUS_KEY);
        if (s !== null && !Number.isNaN(Number(s))) initRad = Number(s);
      } catch {}
      applyRadius(initRad, true);
      radiusSlider.addEventListener('pointerdown', () => {
        cancelRadiusTween();
        beginAppearanceDrag();
      });
      radiusSlider.addEventListener('input', () => {
        cancelRadiusTween();
        beginAppearanceDrag();
        applyRadius(radiusSlider.value, false);
        endAppearanceDrag(false);
      });
      radiusSlider.addEventListener('change', () => {
        cancelRadiusTween();
        applyRadius(radiusSlider.value, true);
        endAppearanceDrag(true);
      });
      radiusSlider.addEventListener('pointerup', () => endAppearanceDrag(false));
      radiusSlider.addEventListener('pointercancel', () => endAppearanceDrag(false));
    }

    if (toggleBtn && popover) {
      const ctrl = initGooeyPopover(toggleBtn, popover, { from: 'bottom' });
      toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const wpPop = document.getElementById('wallpaper-popover');
        if (wpPop) window.hideLiquidOverlay(wpPop, false);
        ctrl.toggle();
      });
      popover.addEventListener('click', (e) => {
        e.stopPropagation();
        const opBtn = e.target && e.target.closest ? e.target.closest('[data-opacity]') : null;
        if (opBtn) applyOpacity(opBtn.getAttribute('data-opacity'), true);
        const radBtn = e.target && e.target.closest ? e.target.closest('[data-radius]') : null;
        if (radBtn) tweenRadiusTo(radBtn.getAttribute('data-radius'));
      });
      document.addEventListener('click', () => ctrl.close());
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') ctrl.close();
      });
    }
  }

  function initHeaderPopovers () {
    const filterBtn = document.getElementById('btn-filter-toggle');
    const filterPop = document.getElementById('filter-popover');
    if (filterBtn && filterPop) initGooeyPopover(filterBtn, filterPop, { from: 'top' });

    const moreBtn = document.getElementById('btn-detail-more');
    const moreMenu = document.getElementById('detail-more-menu');
    if (moreBtn && moreMenu) {
      initGooeyPopover(moreBtn, moreMenu, { from: 'top' });
      attachMenuHoverGlide(moreMenu, '.dropdown-item');
    }
  }

  const GLASS_BUTTON_SEL = [
    '.btn',
    '.icon-btn',
    '.preset-btn',
    '.ai-chip',
    '.pill-choice',
    '.theme-option',
    '.liquid-dd-trigger',
    '.gooey-scope-trigger',
  ].join(', ');

  // Skip already-mounted elements in O(1) unless forceRefresh is true; honor prefers-reduced-motion.
  function mountAllGlassButtons (root, forceRefresh = false) {
    if (isLite() || reducedMotion()) return;
    const scope = root && typeof root.querySelectorAll === 'function' ? root : document;
    const nodes = scope.querySelectorAll(GLASS_BUTTON_SEL);
    nodes.forEach((el) => {
      if (el._lgGooey) {
        if (forceRefresh && typeof el._lgGooey.refresh === 'function') el._lgGooey.refresh();
        return;
      }
      if (el.closest('.lg-seg-track')) return;
      if (el.closest('.hidden')) return;
      if (el.closest('.liquid-panel:not(.open)')) return;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return;
      const from = el.closest('.sidebar-footer, .center-dock, .record-float-panel, .ai-assistant-panel, .modal-foot')
        ? 'bottom'
        : 'top';
      getOrCreateGooey(el, from);
    });
  }

  function eagerInitGooeyTriggers (root, forceRefresh = false) {
    mountAllGlassButtons(root || document, forceRefresh);
  }

  const DROPDOWN_IDS = ['rec-status-menu', 'search-scope-menu', 'detail-more-menu', 'filter-popover', 'wallpaper-popover', 'appearance-popover'];

  function closeTopDropdown () {
    for (const id of DROPDOWN_IDS) {
      const el = document.getElementById(id);
      if (!el) continue;
      if (el._lgSplitCtrl) {
        if (el.classList.contains('open')) {
          el._lgSplitCtrl.close();
          return true;
        }
        continue;
      }
      if (!el.classList.contains('hidden')) {
        const ctrl = gooeyPopovers.get(el);
        if (ctrl && typeof ctrl.close === 'function') ctrl.close();
        else el.classList.add('hidden');
        return true;
      }
    }
    return false;
  }

  function closeAllDropdowns () {
    for (const id of DROPDOWN_IDS) {
      const el = document.getElementById(id);
      if (!el) continue;
      if (el._lgSplitCtrl) {
        if (el.classList.contains('open')) el._lgSplitCtrl.close();
        continue;
      }
      if (!el.classList.contains('hidden')) {
        const ctrl = gooeyPopovers.get(el);
        if (ctrl && typeof ctrl.close === 'function') ctrl.close();
        else el.classList.add('hidden');
      }
    }
  }

  window.LiquidUI = {
    initDraggableSegmentedControl,
    initLiquidSplitDropdown,
    initGooeyPopover,
    toggleGooeyPopover,
    openGooeySurface,
    closeGooeySurface,
    openGooeyModal,
    attachMenuHoverGlide,
    syncAllSegmented,
    mountAllGlassButtons,
    eagerInitGooeyTriggers,
    clampPopoverToViewport,
    closeTopDropdown,
    closeAllDropdowns,
  };

  // ========================================================================
  // 5. iPhone / iOS 26 Liquid Glass Interactive Toggle Switches
  // ========================================================================
  function initIosSwitches () {
    const labels = document.querySelectorAll('.lite-switch, .remember-pill');
    labels.forEach((label) => {
      if (label._iosSwitchInit) return;
      const input = label.querySelector('input[type="checkbox"]');
      const track = label.querySelector('.lite-switch-track, .switch-track');
      if (!input || !track) return;
      label._iosSwitchInit = true;

      const isLarge = track.classList.contains('lite-switch-track');
      const travel = isLarge ? 20 : 18;
      const dragTravel = isLarge ? 14 : 12;

      let pointerId = -1;
      let startX = 0;
      let startChecked = false;
      let dragged = false;
      let suppressClick = false;
      let lastPreview = false;

      label.addEventListener('click', (e) => {
        if (suppressClick) {
          e.preventDefault();
          e.stopPropagation();
          suppressClick = false;
        }
      }, true);

      track.addEventListener('pointerdown', (e) => {
        if (track.classList.contains('has-bilal-switch') && !isLite()) return;
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        pointerId = e.pointerId;
        startX = e.clientX;
        startChecked = input.checked;
        lastPreview = startChecked;
        dragged = false;
        track.classList.add('is-pressing');
        try { track.setPointerCapture(e.pointerId); } catch {}
      });

      track.addEventListener('pointermove', (e) => {
        if (e.pointerId !== pointerId) return;
        const dx = e.clientX - startX;
        if (!dragged && Math.abs(dx) < 4) return;
        if (!dragged) {
          dragged = true;
          track.classList.add('is-dragging');
        }
        const base = startChecked ? dragTravel : 0;
        const rawX = Math.max(0, Math.min(dragTravel, base + dx));
        track.style.setProperty('--switch-x', rawX.toFixed(1) + 'px');
        lastPreview = rawX >= dragTravel * 0.5;
        track.classList.toggle('is-preview-on', lastPreview);
        track.classList.toggle('is-preview-off', !lastPreview);
      });

      function endPointer (e) {
        if (e.pointerId !== pointerId) return;
        pointerId = -1;
        try { track.releasePointerCapture(e.pointerId); } catch {}
        track.classList.remove('is-pressing', 'is-dragging', 'is-preview-on', 'is-preview-off');
        track.style.removeProperty('--switch-x');
        if (dragged) {
          dragged = false;
          suppressClick = true;
          if (e.type === 'pointerup' && lastPreview !== input.checked) {
            input.checked = lastPreview;
            input.dispatchEvent(new Event('change', { bubbles: true }));
          }
          window.setTimeout(() => { suppressClick = false; }, 120);
        }
      }

      track.addEventListener('pointerup', endPointer);
      track.addEventListener('pointercancel', endPointer);
    });
  }

  function boot () {
    initWallpaperManager();
    initAppearanceControls();
    initSearchScopeDropdown();
    initHeaderPopovers();
    initIosSwitches();
    mountAllGlassButtons(document);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
