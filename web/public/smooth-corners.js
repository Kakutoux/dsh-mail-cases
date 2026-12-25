/* ==========================================================================
   CSS Houdini Paint Worklet: smooth-corners (True iOS / Figma Squircle)
   Keeps straight edges 100% flat at ANY aspect ratio and applies continuous
   cubic-Bezier corner smoothing ONLY inside each corner zone.
   Usage:
     --corner-radius: 16px;
     --corner-smoothing: 0.62; // 0 = circular arc, 0.6 = iOS squircle, 1 = max smooth
     mask-image: paint(smooth-corners);
   ========================================================================== */

class SmoothCornersPainter {
  static get inputProperties () {
    return ['--corner-radius', '--corner-smoothing']
  }

  paint (ctx, geom, properties) {
    const w = geom.width
    const h = geom.height
    if (w <= 0 || h <= 0) return

    const parseNum = (prop, fallback) => {
      const raw = properties.get(prop)
      if (!raw) return fallback
      const n = parseFloat(String(raw).trim())
      return Number.isFinite(n) ? n : fallback
    }

    const rawR = Math.max(0, parseNum('--corner-radius', 16))
    const smoothing = Math.max(0, Math.min(1, parseNum('--corner-smoothing', 0.62)))
    const maxR = Math.min(w, h) * 0.5
    const r = Math.min(rawR, maxR)

    if (r <= 0.5) {
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, w, h)
      return
    }

    // Continuous corner footprint along each straight edge (never bends the flat middle)
    const p = Math.min(r * (1 + 0.52 * smoothing), maxR)
    // Inner cubic handle distance for smooth G2 curvature ramp
    const h1 = p * (0.45 + 0.14 * smoothing)
    const h2 = r * (0.34 - 0.14 * smoothing)
    // Subtle corner apex pull toward circle/squircle midpoint
    const c = r * (0.2929 - 0.03 * smoothing) // 1 - cos(45deg) ~= 0.2929

    ctx.beginPath()
    // Start on top edge, right before top-right corner
    ctx.moveTo(w - p, 0)

    // Top-Right corner (2 continuous cubic segments meeting at apex)
    ctx.bezierCurveTo(w - p + h1, 0, w - c - h2, c * 0.25, w - c, c)
    ctx.bezierCurveTo(w - c * 0.25, c + h2, w, p - h1, w, p)

    // Right straight edge
    ctx.lineTo(w, h - p)

    // Bottom-Right corner
    ctx.bezierCurveTo(w, h - p + h1, w - c * 0.25, h - c - h2, w - c, h - c)
    ctx.bezierCurveTo(w - c - h2, h - c * 0.25, w - p + h1, h, w - p, h)

    // Bottom straight edge
    ctx.lineTo(p, h)

    // Bottom-Left corner
    ctx.bezierCurveTo(p - h1, h, c + h2, h - c * 0.25, c, h - c)
    ctx.bezierCurveTo(c * 0.25, h - c - h2, 0, h - p + h1, 0, h - p)

    // Left straight edge
    ctx.lineTo(0, p)

    // Top-Left corner
    ctx.bezierCurveTo(0, p - h1, c * 0.25, c + h2, c, c)
    ctx.bezierCurveTo(c + h2, c * 0.25, p - h1, 0, p, 0)

    // Close along top straight edge
    ctx.closePath()
    ctx.fillStyle = '#000'
    ctx.fill()
  }
}

if (typeof registerPaint === 'function') {
  registerPaint('smooth-corners', SmoothCornersPainter)
}
