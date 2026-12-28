(function () {
  try {
    var root = document.documentElement;
    var saved = localStorage.getItem('mc_theme');
    if (saved === 'dark' || saved === 'light') {
      root.setAttribute('data-theme', saved);
    }
    var isLite = localStorage.getItem('mc_lite_mode') === '1';
    if (isLite) {
      root.setAttribute('data-lite', 'true');
    }
    try {
      if (sessionStorage.getItem('mc_mode_switching')) {
        root.classList.add('mc-mode-entering');
        document.addEventListener('DOMContentLoaded', function () {
          requestAnimationFrame(function () {
            requestAnimationFrame(function () {
              root.classList.remove('mc-mode-entering');
            });
          });
        }, { once: true });
      }
    } catch (e) {}

    var savedOpacity = localStorage.getItem('mc_glass_opacity');
    var ov = (savedOpacity !== null && savedOpacity !== '') ? Math.max(20, Math.min(88, Number(savedOpacity))) : 52;
    if (Number.isNaN(ov)) ov = 52;
    root.style.setProperty('--glass-alpha', (ov / 100).toFixed(2));
    root.style.setProperty('--glass-blur-px', Math.round(12 + ov * 0.12) + 'px');

    var savedRadius = localStorage.getItem('mc_glass_radius');
    var rv = (savedRadius !== null && savedRadius !== '') ? Math.max(6, Math.min(28, Number(savedRadius))) : 16;
    if (Number.isNaN(rv)) rv = 16;
    root.style.setProperty('--radius-outer', rv + 'px');
    root.style.setProperty('--radius-inner', Math.max(6, +(rv * 0.65).toFixed(2)) + 'px');
    root.style.setProperty('--corner-radius', rv + 'px');

    if (localStorage.getItem('mc_left_collapsed') === '1') {
      root.classList.add('pref-left-collapsed');
    }
    if (localStorage.getItem('mc_right_collapsed') === '1') {
      root.classList.add('pref-right-collapsed');
    }

    if (!isLite && window.CSS && 'paintWorklet' in window.CSS) {
      window.CSS.paintWorklet.addModule('./smooth-corners.js?v=20261228e').then(function () {
        window.__mcSmoothCornersLoaded = true;
        if (root.getAttribute('data-lite') !== 'true') {
          root.classList.add('has-smooth-corners');
        }
      }).catch(function () {});
    }
  } catch (e) {}
})();
