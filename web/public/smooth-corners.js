/* ==========================================================================
   CSS Houdini Paint Worklet: smooth-corners
   Draws a genuine Apple continuous superellipse (squircle):
     |x / a|^nx + |y / b|^ny = 1
   Usage in CSS:
     --smooth-corners: 4.5; // or "12, 4"
     mask-image: paint(smooth-corners);
   ========================================================================== */

class SmoothCornersPainter {
  static get inputProperties () {
    return ['--smooth-corners']
  }

  paint (ctx, geom, properties) {
    const w = geom.width
    const h = geom.height
    if (w <= 0 || h <= 0) return

    const raw = properties.get('--smooth-corners')
    const str = raw ? String(raw).trim() : ''
    let nx = 4.5
    let ny = 4.5

    if (str) {
      const parts = str.split(/[\s,]+/).filter(Boolean).map(Number).filter((v) => Number.isFinite(v))
      if (parts.length === 1) {
        nx = Math.max(2, Math.min(100, parts[0]))
        ny = nx
      } else if (parts.length >= 2) {
        nx = Math.max(2, Math.min(100, parts[0]))
        ny = Math.max(2, Math.min(100, parts[1]))
      }
    }

    const a = w * 0.5
    const b = h * 0.5
    const expX = 2 / nx
    const expY = 2 / ny
    const steps = 144 // divisible by 4 for exact cardinal symmetry

    ctx.beginPath()
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * Math.PI * 2
      const cosT = Math.cos(t)
      const sinT = Math.sin(t)
      const x = a + Math.sign(cosT) * Math.pow(Math.abs(cosT), expX) * a
      const y = b + Math.sign(sinT) * Math.pow(Math.abs(sinT), expY) * b
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    ctx.closePath()
    ctx.fillStyle = '#000'
    ctx.fill()
  }
}

if (typeof registerPaint === 'function') {
  registerPaint('smooth-corners', SmoothCornersPainter)
}
