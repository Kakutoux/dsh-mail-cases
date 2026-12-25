/* ==========================================================================
   WebGL2 Real Optical Liquid Glass Compositor
   Zero-dependency, GLSL ES 3.00 optical refraction, chromatic dispersion,
   13-tap adaptive blur, contrast readability plate & Fresnel specular rim.
   Gracefully falls back to CSS backdrop-filter if WebGL2 is unavailable.
   ========================================================================== */

(function () {
  'use strict'

  const MAX_PANELS = 8
  const MAX_DPR = 1.75
  const PANEL_SELECTOR = [
    '.topbar',
    '.pane-left',
    '.pane-center',
    '.pane-right',
    '.login-card:not(.hidden)',
  ].join(', ')

  const VERT_SRC = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](
  vec2(-1.0, -1.0),
  vec2( 3.0, -1.0),
  vec2(-1.0,  3.0)
);
void main() {
  gl_Position = vec4(POS[gl_VertexID], 0.0, 1.0);
}
`

  const FRAG_SRC = `#version 300 es
precision highp float;

uniform sampler2D uTex;
uniform float uHasTex;
uniform vec2 uTexSize;
uniform vec2 uResolution;
uniform float uDpr;
uniform float uAlpha;
uniform float uDark;
uniform vec2 uPointer;
uniform vec4 uRects[8]; // (centerX, centerY, halfW, halfH) in CSS px
uniform vec4 uMeta[8];  // (radiusPx, isReadingPane, opacityScale, active)

out vec4 outColor;

// Procedural pearl / ice-blue / violet fallback (zero black flash before image load)
vec3 proceduralBg(vec2 uv) {
  if (uDark > 0.5) {
    vec3 base = mix(vec3(0.051, 0.078, 0.133), vec3(0.031, 0.051, 0.086), uv.y);
    float g1 = exp(-dot(uv - vec2(0.14, 0.12), uv - vec2(0.14, 0.12)) * 5.0);
    float g2 = exp(-dot(uv - vec2(0.86, 0.18), uv - vec2(0.86, 0.18)) * 5.5);
    float g3 = exp(-dot(uv - vec2(0.72, 0.88), uv - vec2(0.72, 0.88)) * 4.5);
    base += vec3(0.145, 0.388, 0.922) * g1 * 0.22;
    base += vec3(0.388, 0.400, 0.945) * g2 * 0.18;
    base += vec3(0.118, 0.227, 0.541) * g3 * 0.22;
    return base;
  } else {
    vec3 base = mix(vec3(0.957, 0.969, 0.984), vec3(0.910, 0.933, 0.965), uv.y);
    float g1 = exp(-dot(uv - vec2(0.12, 0.10), uv - vec2(0.12, 0.10)) * 4.2);
    float g2 = exp(-dot(uv - vec2(0.88, 0.88), uv - vec2(0.88, 0.88)) * 4.5);
    float g3 = exp(-dot(uv - vec2(0.85, 0.14), uv - vec2(0.85, 0.14)) * 5.0);
    base = mix(base, vec3(0.749, 0.859, 0.996), g1 * 0.42);
    base = mix(base, vec3(0.867, 0.839, 0.996), g2 * 0.38);
    base = mix(base, vec3(0.859, 0.918, 0.996), g3 * 0.34);
    return base;
  }
}

// Cover-fitted wallpaper (center 24%, scale 1.09 matching CSS)
vec3 sampleWallpaper(vec2 cssPos) {
  vec2 V = uResolution;
  if (uHasTex < 0.5 || uTexSize.x < 1.0 || uTexSize.y < 1.0) {
    return proceduralBg(clamp(cssPos / max(V, vec2(1.0)), 0.0, 1.0));
  }
  vec2 T = uTexSize;
  float coverScale = max(V.x / T.x, V.y / T.y);
  vec2 imgDisp = T * coverScale;
  vec2 anchor = vec2(0.5, 0.24);
  vec2 offset = (V - imgDisp) * anchor;
  vec2 zoomedPos = (cssPos - V * 0.5) / 1.09 + V * 0.5;
  vec2 texUv = (zoomedPos - offset) / imgDisp;
  vec3 col = texture(uTex, clamp(texUv, vec2(0.001), vec2(0.999))).rgb;

  if (uDark > 0.5) {
    // Keep the sunlit ocean photography vibrant (Ice-Starter style), only gently taming peak glare
    col = col * 0.84;
  }
  return col;
}

// Rounded-box SDF in CSS pixel space
float sdRoundedBox(vec2 p, vec2 b, float r) {
  float rad = min(r, min(b.x, b.y));
  vec2 q = abs(p) - b + vec2(rad);
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - rad;
}

vec2 sdGrad(vec2 p, vec2 b, float r) {
  const float e = 1.0;
  float dx = sdRoundedBox(p + vec2(e, 0.0), b, r) - sdRoundedBox(p - vec2(e, 0.0), b, r);
  float dy = sdRoundedBox(p + vec2(0.0, e), b, r) - sdRoundedBox(p - vec2(0.0, e), b, r);
  vec2 g = vec2(dx, dy);
  float len = length(g);
  return len > 1e-4 ? g / len : vec2(0.0, -1.0);
}

// 13-tap Poisson / concentric ring blur (1 center + 4 inner + 8 outer)
const vec2 TAPS[12] = vec2[12](
  vec2( 0.450,  0.000),
  vec2( 0.000,  0.450),
  vec2(-0.450,  0.000),
  vec2( 0.000, -0.450),
  vec2( 0.924,  0.383),
  vec2( 0.383,  0.924),
  vec2(-0.383,  0.924),
  vec2(-0.924,  0.383),
  vec2(-0.924, -0.383),
  vec2(-0.383, -0.924),
  vec2( 0.383, -0.924),
  vec2( 0.924, -0.383)
);

vec3 sampleBlurred(vec2 centerPos, float blurPx, vec2 disp, float hasDisp) {
  if (hasDisp > 0.5) {
    vec3 acc = vec3(
      sampleWallpaper(centerPos + disp).r,
      sampleWallpaper(centerPos).g,
      sampleWallpaper(centerPos - disp).b
    ) * 1.4;
    float wSum = 1.4;
    for (int k = 0; k < 12; k++) {
      float w = k < 4 ? 1.1 : 0.85;
      vec2 sp = centerPos + TAPS[k] * blurPx;
      acc.r += sampleWallpaper(sp + disp).r * w;
      acc.g += sampleWallpaper(sp).g * w;
      acc.b += sampleWallpaper(sp - disp).b * w;
      wSum += w;
    }
    return acc / wSum;
  } else {
    vec3 acc = sampleWallpaper(centerPos) * 1.4;
    float wSum = 1.4;
    for (int k = 0; k < 12; k++) {
      float w = k < 4 ? 1.1 : 0.85;
      acc += sampleWallpaper(centerPos + TAPS[k] * blurPx) * w;
      wSum += w;
    }
    return acc / wSum;
  }
}

void main() {
  vec2 cssPos = vec2(gl_FragCoord.x / uDpr, uResolution.y - gl_FragCoord.y / uDpr);
  vec3 color = sampleWallpaper(cssPos);

  float blurPx = mix(2.5, 20.0, uAlpha);
  float maxDim = max(uResolution.x, uResolution.y);

  for (int i = 0; i < 8; i++) {
    vec4 meta = uMeta[i];
    if (meta.w < 0.5) continue;

    vec4 rect = uRects[i];
    vec2 localP = cssPos - rect.xy;
    float radius = meta.x;
    float d = sdRoundedBox(localP, rect.zw, radius);

    if (d > 1.5) continue;

    float cov = smoothstep(0.75, -0.75, d) * meta.z;
    if (cov <= 0.001) continue;

    // 1. Optical edge refraction (Snell's Law convex meniscus bevel)
    float bevel = clamp(radius * 1.15, 16.0, 32.0);
    float edgeDist = clamp(-d / bevel, 0.0, 1.0);
    float edgeFactor = pow(1.0 - edgeDist, 2.2);

    vec2 grad = sdGrad(localP, rect.zw, radius); // outward normal
    vec2 inwardN = -grad;

    float refractStrength = mix(22.0, 9.5, uAlpha) * edgeFactor;
    vec2 refractedPos = cssPos - inwardN * refractStrength;

    // 2. Subtle prism chromatic dispersion along bevel normal
    vec2 disp = inwardN * (0.0022 * maxDim * edgeFactor);
    float hasDisp = edgeFactor > 0.015 ? 1.0 : 0.0;

    // 3. Smooth 13-tap Poisson / ring blur
    vec3 glassCol = sampleBlurred(refractedPos, blurPx, disp, hasDisp);

    // 4. Adaptive contrast & readability plate
    float lum = dot(glassCol, vec3(0.2126, 0.7152, 0.0722));
    float isReading = meta.y;

    if (uDark < 0.5) {
      float plate = isReading > 0.5
        ? mix(0.38, 0.88, uAlpha)
        : mix(0.16, 0.68, uAlpha);
      // Softly lift dark regions so dark #0F172A text stays crisp even at 0%
      float darkLift = clamp(0.50 - lum, 0.0, 0.50) * mix(0.62, 0.18, uAlpha);
      // Gently tone down harsh bright specular hotspots
      float hotSoften = clamp(lum - 0.88, 0.0, 0.12) * 0.45;
      plate = clamp(plate + darkLift + hotSoften, 0.0, 0.94);
      vec3 pearlTint = vec3(0.985, 0.992, 1.0);
      glassCol = mix(glassCol, pearlTint, plate);
    } else {
      // Ice-Starter inspired dark-tinted translucent glass: crystal-clear yet effortless white-text contrast
      float plate = isReading > 0.5
        ? mix(0.36, 0.80, uAlpha)
        : mix(0.22, 0.68, uAlpha);
      float brightDamp = clamp(lum - 0.36, 0.0, 0.64) * mix(0.42, 0.16, uAlpha);
      plate = clamp(plate + brightDamp, 0.0, 0.90);
      vec3 obsidianTint = vec3(0.055, 0.085, 0.138);
      glassCol = mix(glassCol, obsidianTint, plate);
    }

    // 5. Fresnel specular rim lighting + pointer light glint
    float rim = smoothstep(-2.2, 0.0, d);
    float innerBevelGlow = smoothstep(-bevel * 0.55, 0.0, d) * (1.0 - rim) * 0.16;
    float topLeft = clamp(dot(grad, vec2(-0.55, -0.83)) * 0.5 + 0.5, 0.0, 1.0);
    float ptrDist = length(cssPos - uPointer);
    float ptrGlint = exp(-ptrDist / 165.0);

    if (uDark < 0.5) {
      float rimStrength = rim * (0.46 + 0.44 * topLeft + 0.36 * ptrGlint);
      float bevelStrength = innerBevelGlow * (0.35 + 0.65 * topLeft + 0.30 * ptrGlint);
      glassCol = mix(glassCol, vec3(1.0), clamp(rimStrength + bevelStrength, 0.0, 0.92));
    } else {
      float rimStrength = rim * (0.30 + 0.40 * topLeft + 0.35 * ptrGlint);
      float bevelStrength = innerBevelGlow * (0.26 + 0.48 * topLeft + 0.28 * ptrGlint);
      glassCol = mix(glassCol, vec3(0.88, 0.96, 1.0), clamp(rimStrength + bevelStrength, 0.0, 0.82));
    }

    color = mix(color, glassCol, cov);
  }

  outColor = vec4(color, 1.0);
}
`

  function compileShader (gl, type, src) {
    const sh = gl.createShader(type)
    if (!sh) return null
    gl.shaderSource(sh, src)
    gl.compileShader(sh)
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh)
      return null
    }
    return sh
  }

  function createProgram (gl, vertSrc, fragSrc) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc)
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc)
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs)
      if (fs) gl.deleteShader(fs)
      return null
    }
    const prog = gl.createProgram()
    gl.attachShader(prog, vs)
    gl.attachShader(prog, fs)
    gl.linkProgram(prog)
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog)
      return null
    }
    return prog
  }

  function isLite () {
    return document.documentElement.getAttribute('data-lite') === 'true'
  }

  let controller = null

  function init () {
    if (controller) return controller
    const canvas = document.createElement('canvas')
    canvas.id = 'liquid-glass-canvas'
    canvas.setAttribute('aria-hidden', 'true')
    canvas.style.cssText =
      'position:fixed;inset:0;width:100vw;height:100vh;z-index:0;pointer-events:none;display:block;'

    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
    })
    if (!gl) return

    const program = createProgram(gl, VERT_SRC, FRAG_SRC)
    if (!program) return

    const vao = gl.createVertexArray()
    gl.bindVertexArray(vao)
    gl.useProgram(program)

    const loc = {
      uTex: gl.getUniformLocation(program, 'uTex'),
      uHasTex: gl.getUniformLocation(program, 'uHasTex'),
      uTexSize: gl.getUniformLocation(program, 'uTexSize'),
      uResolution: gl.getUniformLocation(program, 'uResolution'),
      uDpr: gl.getUniformLocation(program, 'uDpr'),
      uAlpha: gl.getUniformLocation(program, 'uAlpha'),
      uDark: gl.getUniformLocation(program, 'uDark'),
      uPointer: gl.getUniformLocation(program, 'uPointer'),
      uRects: gl.getUniformLocation(program, 'uRects[0]'),
      uMeta: gl.getUniformLocation(program, 'uMeta[0]'),
    }

    // Create wallpaper texture (1x1 placeholder until ./wallpaper.jpg loads)
    const tex = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([238, 242, 247, 255])
    )
    gl.uniform1i(loc.uTex, 0)

    // Mount canvas as first child of body and mark WebGL glass active
    document.body.insertBefore(canvas, document.body.firstChild)
    document.documentElement.classList.add('has-webgl-glass')

    let hasTex = 0.0
    let texW = 1.0
    let texH = 1.0
    let viewW = 0
    let viewH = 0
    let dpr = 1
    let pointerX = window.innerWidth * 0.5
    let pointerY = window.innerHeight * 0.25
    let contextLost = false

    const rectData = new Float32Array(MAX_PANELS * 4)
    const metaData = new Float32Array(MAX_PANELS * 4)

    let rafId = 0
    let dirty = false
    let settleUntil = 0
    let enabled = !isLite()

    if (!enabled) {
      canvas.style.display = 'none'
      document.documentElement.classList.remove('has-webgl-glass')
    }

    function scheduleRender (settleMs) {
      if (contextLost || !enabled) return
      dirty = true
      if (settleMs && settleMs > 0) {
        const target = performance.now() + settleMs
        if (target > settleUntil) settleUntil = target
      }
      if (!rafId) {
        rafId = window.requestAnimationFrame(frame)
      }
    }

    function setEnabled (next) {
      const flag = !!next
      if (enabled === flag) return
      enabled = flag
      if (!enabled) {
        dirty = false
        settleUntil = 0
        if (rafId) {
          window.cancelAnimationFrame(rafId)
          rafId = 0
        }
        canvas.style.display = 'none'
        document.documentElement.classList.remove('has-webgl-glass')
      } else {
        canvas.style.display = 'block'
        if (!contextLost) {
          document.documentElement.classList.add('has-webgl-glass')
          scheduleRender(120)
        }
      }
    }

    function syncViewport () {
      const w = Math.max(1, window.innerWidth)
      const h = Math.max(1, window.innerHeight)
      const nextDpr = Math.min(window.devicePixelRatio || 1, MAX_DPR)
      const bw = Math.round(w * nextDpr)
      const bh = Math.round(h * nextDpr)
      if (canvas.width !== bw || canvas.height !== bh || viewW !== w || viewH !== h || dpr !== nextDpr) {
        viewW = w
        viewH = h
        dpr = nextDpr
        canvas.width = bw
        canvas.height = bh
        gl.viewport(0, 0, bw, bh)
      }
    }

    function collectPanels () {
      rectData.fill(0)
      metaData.fill(0)

      const rootStyle = window.getComputedStyle(document.documentElement)
      const fallbackRadius = parseFloat(rootStyle.getPropertyValue('--radius-outer')) || 16
      const nodes = document.querySelectorAll(PANEL_SELECTOR)

      let count = 0
      for (let i = 0; i < nodes.length && count < MAX_PANELS; i++) {
        const el = nodes[i]
        const rect = el.getBoundingClientRect()
        if (rect.width < 4 || rect.height < 4) continue
        if (rect.bottom <= 0 || rect.top >= viewH || rect.right <= 0 || rect.left >= viewW) continue

        const cs = window.getComputedStyle(el)
        if (cs.display === 'none' || cs.visibility === 'hidden') continue
        const op = parseFloat(cs.opacity)
        if (!Number.isFinite(op) || op <= 0.01) continue

        const halfW = rect.width * 0.5
        const halfH = rect.height * 0.5
        const radius = parseFloat(cs.borderTopLeftRadius)
        const clampedRadius = Math.max(
          0,
          Math.min(Number.isFinite(radius) ? radius : fallbackRadius, halfW, halfH)
        )
        const isReading =
          el.classList.contains('pane-center') ||
          el.classList.contains('modal-card') ||
          el.classList.contains('login-card')
            ? 1.0
            : 0.0

        const base = count * 4
        rectData[base] = rect.left + halfW
        rectData[base + 1] = rect.top + halfH
        rectData[base + 2] = halfW
        rectData[base + 3] = halfH

        metaData[base] = clampedRadius
        metaData[base + 1] = isReading
        metaData[base + 2] = Math.max(0, Math.min(1, op))
        metaData[base + 3] = 1.0
        count++
      }
    }

    function render () {
      if (contextLost || !enabled) return
      syncViewport()
      collectPanels()

      const root = document.documentElement
      const isDark = root.getAttribute('data-theme') === 'dark' ? 1.0 : 0.0
      const rawAlpha = parseFloat(
        window.getComputedStyle(root).getPropertyValue('--glass-alpha')
      )
      const alpha = Number.isFinite(rawAlpha) ? Math.max(0, Math.min(1, rawAlpha)) : 0.6

      gl.useProgram(program)
      gl.bindVertexArray(vao)
      gl.uniform1f(loc.uHasTex, hasTex)
      gl.uniform2f(loc.uTexSize, texW, texH)
      gl.uniform2f(loc.uResolution, viewW, viewH)
      gl.uniform1f(loc.uDpr, dpr)
      gl.uniform1f(loc.uAlpha, alpha)
      gl.uniform1f(loc.uDark, isDark)
      gl.uniform2f(loc.uPointer, pointerX, pointerY)
      gl.uniform4fv(loc.uRects, rectData)
      gl.uniform4fv(loc.uMeta, metaData)

      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }

    function frame (now) {
      rafId = 0
      if (!enabled || contextLost) return
      if (dirty || now < settleUntil) {
        dirty = false
        render()
        if (now < settleUntil) {
          rafId = window.requestAnimationFrame(frame)
        }
      }
    }

    // Load wallpaper asynchronously
    const img = new Image()
    img.decoding = 'async'
    img.onload = function () {
      if (contextLost || !img.naturalWidth || !img.naturalHeight) return
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img)
      texW = img.naturalWidth
      texH = img.naturalHeight
      hasTex = 1.0
      scheduleRender(250)
    }
    img.onerror = function () {
      // Keep procedural gradient fallback silently
      hasTex = 0.0
      scheduleRender(0)
    }
    img.src = './wallpaper.jpg'

    // Event listeners (dirty-flag driven, 0% idle CPU/GPU)
    window.addEventListener('resize', function () {
      scheduleRender(350)
    }, { passive: true })

    window.addEventListener('scroll', function () {
      scheduleRender(120)
    }, { passive: true, capture: true })

    window.addEventListener('pointermove', function (e) {
      if (!enabled) return
      pointerX = e.clientX
      pointerY = e.clientY
      if (!rafId) scheduleRender(0)
    }, { passive: true })

    window.addEventListener('mc:glass-change', function () {
      if (!enabled) return
      scheduleRender(0)
    })

    // Observe theme & CSS variable changes on <html>
    const rootObserver = new MutationObserver(function () {
      if (!enabled) return
      scheduleRender(120)
    })
    rootObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'style', 'class'],
    })

    // Observe layout / visibility changes in body (modals, login <-> workbench, pane toggles)
    let mutQueued = false
    const bodyObserver = new MutationObserver(function (mutations) {
      if (!enabled || mutQueued) return
      for (let i = 0; i < mutations.length; i++) {
        const t = mutations[i].target
        if (t === canvas) continue
        if (t && t.nodeType === 1) {
          if (t.closest && t.closest('.control-popover, #opacity-popover, #radius-popover')) continue
        }
        mutQueued = true
        window.requestAnimationFrame(function () {
          mutQueued = false
          scheduleRender(350)
        })
        return
      }
    })
    bodyObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style'],
    })

    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(function () {
        scheduleRender(350)
      })
      ro.observe(document.body)
    }

    canvas.addEventListener('webglcontextlost', function (e) {
      e.preventDefault()
      contextLost = true
      document.documentElement.classList.remove('has-webgl-glass')
    })

    canvas.addEventListener('webglcontextrestored', function () {
      contextLost = false
      document.documentElement.classList.add('has-webgl-glass')
      scheduleRender(500)
    })

    controller = { scheduleRender: scheduleRender, setEnabled: setEnabled }
    window.__liquidGlassGL = controller

    // Initial render + short settle for initial splash/workbench transition
    if (enabled) scheduleRender(600)
    return controller
  }

  window.__liquidGlassGL = {
    scheduleRender: function (ms) {
      if (controller) controller.scheduleRender(ms)
    },
    setEnabled: function (next) {
      if (next) {
        if (!controller) init()
        if (controller) controller.setEnabled(true)
      } else if (controller) {
        controller.setEnabled(false)
      }
    },
  }

  function boot () {
    if (!isLite()) init()
  }

  if (document.body) {
    boot()
  } else {
    document.addEventListener('DOMContentLoaded', boot, { once: true })
  }
})()
