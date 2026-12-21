// Lazy-loaded, theme-aware, security-hardened Mermaid diagram renderer
// shared by the chat and the markdown file viewer.
//
// Security model (same threat model as markdown.js — chat renders
// prompt-injected agent output):
//   - Mermaid is initialized with securityLevel: 'strict',
//     suppressErrorRendering: true, bounded maxTextSize/maxEdges, and
//     `themeCSS` locked in `secure` so %%{init:...}%% cannot inject CSS.
//   - Every rendered SVG is sanitized by DOMPurify (SVG profile only;
//     forbids <style>, <script>, <foreignObject>, <image>, <feImage>,
//     <iframe>, <object>, <embed>, animation elements) and scrubbed for
//     outbound url(...) references and unsafe href schemes, so a
//     diagram can never trigger outbound fetches or execute scripts.
//   - Diagrams are cached by (theme, source) so streaming updates and
//     history reloads hydrate already-rendered diagrams synchronously
//     without flicker.

import DOMPurify from 'dompurify'

const MERMAID_MAX_CHARS = 20_000
const MERMAID_MAX_EDGES = 300
const MERMAID_MAX_BLOCKS = 50
const MERMAID_CACHE_MAX = 100

const MERMAID_SANITIZE = {
  USE_PROFILES: { svg: true, svgFilters: true, html: false, mathMl: false },
  FORBID_TAGS: [
    'style', 'script', 'foreignObject',
    'image', 'feImage', 'img', 'picture', 'source', 'video', 'audio',
    'iframe', 'object', 'embed', 'animate', 'animateTransform', 'animateMotion', 'set',
  ],
  FORBID_ATTR: ['xlink:href'],
  RETURN_DOM_FRAGMENT: true,
}

// Attributes where CSS/SVG `url(...)` can trigger a subresource fetch.
// Internal fragment refs (`url(#id)`) are kept; anything else is removed.
const URL_ATTRS = [
  'style', 'fill', 'stroke', 'filter', 'clip-path', 'mask',
  'marker-start', 'marker-mid', 'marker-end',
]
const LOCAL_URL_RE = /^url\(\s*(['"]?)#[^)'"]+\1\s*\)$/i
const ANY_URL_RE = /url\s*\(([^)]*)\)/gi
const UNSAFE_CSS_FN_RE = /(?:image-set|cross-fade|@import)\b/i
const SAFE_HREF_RE = /^(#|https?:|mailto:)/i

// Decode CSS backslash escapes (\75 -> 'u', \u -> 'u') and strip CSS
// comments (u/**/rl) before checking for non-local url(...) or CSS
// image-loading functions (image-set, cross-fade, @import), so
// obfuscated payloads cannot slip past the subresource check.
function decodeCss(val) {
  return val
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\\([0-9a-f]{1,6})\s?|\\(.)/gi, (_, hex, ch) => {
      if (ch !== undefined) return ch
      const cp = parseInt(hex, 16)
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
    })
}

const hasNonLocalUrl = (val) => {
  const clean = decodeCss(val)
  if (UNSAFE_CSS_FN_RE.test(clean)) return true
  let m
  ANY_URL_RE.lastIndex = 0
  while ((m = ANY_URL_RE.exec(clean))) {
    if (!LOCAL_URL_RE.test(m[0])) return true
  }
  return false
}

// Sanitize a Mermaid SVG string and enforce the no-subresource / safe-link
// policy on the parsed DOM fragment.
function sanitizeMermaidSvg(rawSvg) {
  const frag = DOMPurify.sanitize(rawSvg, MERMAID_SANITIZE)
  const svg = frag.querySelector('svg')
  if (!svg) return ''
  // Record natural viewBox width so default sizing and zoom controls keep
  // a consistent visual scale across diagram types (Mermaid pie uses 17px
  // labels vs 14px elsewhere, so scale pie's base width by 0.82 to match).
  const vb = (svg.getAttribute('viewBox') ?? '').trim().split(/\s+/).map(Number)
  if (vb.length === 4 && vb[2] > 0) {
    const role = svg.getAttribute('aria-roledescription') ?? ''
    const baseW = Math.round(vb[2] * (role === 'pie' ? 0.82 : 1))
    svg.dataset.baseW = String(baseW)
  }
  for (const el of [svg, ...svg.querySelectorAll('*')]) {
    for (const attr of URL_ATTRS) {
      const v = el.getAttribute(attr)
      if (v && hasNonLocalUrl(v)) {
        if (attr === 'style') {
          const scrubbed = v.replace(ANY_URL_RE, (full) => (LOCAL_URL_RE.test(full) ? full : 'none'))
          if (hasNonLocalUrl(scrubbed)) el.removeAttribute('style')
          else el.setAttribute('style', scrubbed)
        } else {
          el.removeAttribute(attr)
        }
      }
    }
    const href = el.getAttribute('href')
    if (href !== null) {
      const clean = href.replace(/[\t\r\n]/g, '').trim()
      const tag = el.tagName.toLowerCase()
      if (tag === 'a') {
        if (!SAFE_HREF_RE.test(clean)) {
          el.removeAttribute('href')
        } else if (/^https?:/i.test(clean)) {
          el.setAttribute('target', '_blank')
          el.setAttribute('rel', 'noopener noreferrer')
        }
      } else if (!clean.startsWith('#')) {
        // Non-<a> SVG elements (e.g. <use>) may only reference local #ids.
        el.removeAttribute('href')
      }
    }
  }
  const wrap = document.createElement('div')
  wrap.appendChild(svg)
  return wrap.innerHTML
}

function mapTheme(appTheme) {
  if (appTheme === 'dark') return 'dark'
  if (appTheme === 'cream') return 'neutral'
  return 'default'
}

// Bounded FIFO cache: `${mermaidTheme}\0${source}` -> sanitized SVG string.
const svgCache = new Map()
const cacheKey = (source, appTheme) => `${mapTheme(appTheme)}\0${source}`

function putCache(key, svg) {
  if (svgCache.size >= MERMAID_CACHE_MAX) {
    const oldest = svgCache.keys().next().value
    if (oldest !== undefined) svgCache.delete(oldest)
  }
  svgCache.set(key, svg)
}

// Not exported: an exported cache reader invites relying on the cache's
// (theme, source) coupling from outside; hydrateMermaid is the only caller.
function getCachedMermaidSvg(source, appTheme) {
  return svgCache.get(cacheKey(source, appTheme)) ?? null
}

let mermaidModPromise = null
let activeTheme = null
let renderSeq = 0
// Serialize mermaid.render() calls: mermaid.initialize() mutates a
// module-level config singleton, so concurrent renders with different
// themes would race each other.
let renderQueue = Promise.resolve()

async function loadMermaid() {
  if (!mermaidModPromise) {
    mermaidModPromise = import('mermaid').then((m) => m.default)
  }
  return mermaidModPromise
}

export function renderMermaidSvg(source, appTheme) {
  const src = String(source ?? '').trim()
  if (!src) return Promise.reject(new Error('Empty diagram'))
  if (src.length > MERMAID_MAX_CHARS) {
    return Promise.reject(new Error(`Diagram exceeds ${MERMAID_MAX_CHARS} character limit`))
  }
  const key = cacheKey(src, appTheme)
  const cached = svgCache.get(key)
  if (cached !== undefined) return Promise.resolve(cached)

  const mTheme = mapTheme(appTheme)
  const task = renderQueue.then(async () => {
    const again = svgCache.get(key)
    if (again !== undefined) return again
    const mermaid = await loadMermaid()
    if (activeTheme !== mTheme) {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        suppressErrorRendering: true,
        theme: mTheme,
        maxTextSize: MERMAID_MAX_CHARS,
        maxEdges: MERMAID_MAX_EDGES,
        // Gantt defaults to 1200px wide with 11px labels, which shrinks to
        // unreadable ~6px text in normal panes; match the other diagrams.
        gantt: {
          useWidth: 740,
          fontSize: 13,
          sectionFontSize: 13,
          barHeight: 24,
        },
        secure: [
          'secure',
          'securityLevel',
          'startOnLoad',
          'maxTextSize',
          'maxEdges',
          'themeCSS',
          'themeVariables',
          'fontFamily',
          'altFontFamily',
        ],
      })
      activeTheme = mTheme
    }
    const id = `mmd-${++renderSeq}`
    try {
      const { svg } = await mermaid.render(id, src)
      const clean = sanitizeMermaidSvg(svg)
      if (!clean) throw new Error('Mermaid produced empty SVG')
      putCache(key, clean)
      return clean
    } finally {
      // Clean up any stray offscreen render container mermaid may leave behind.
      document.getElementById(`d${id}`)?.remove()
    }
  })
  // Keep the queue alive even if one diagram fails to parse.
  renderQueue = task.catch(() => {})
  return task
}

const ZOOM_STOPS = [0.5, 0.65, 0.8, 1, 1.25, 1.5, 2]
const AUTO_MIN_SCALE = 0.85

// Apply sizing mode ('auto' | 'fit' | numeric zoom factor) to a rendered
// Mermaid block's <svg> and keep its toolbar indicator in sync.
//   'auto': natural baseW capped at 100%, never shrunk below 85% (wide
//           diagrams scroll horizontally instead of becoming tiny)
//   'fit':  shrink to fit container width with no horizontal scroll
//   number: explicit scale relative to natural baseW
export function applyMermaidZoom(block, mode = 'auto') {
  const svg = block?.querySelector('.md-mermaid-svg svg')
  if (!svg) return
  const baseW = Number(svg.dataset.baseW) || 0
  if (!baseW) return

  const resetBtn = block.querySelector('.mermaid-zoom-reset')
  if (mode === 'fit') {
    svg.style.width = '100%'
    svg.style.minWidth = '0'
    svg.style.maxWidth = `${baseW}px`
    block.dataset.mermaidZoom = 'fit'
    if (resetBtn) {
      resetBtn.textContent = '100%'
      resetBtn.title = 'Restore readable default scale'
    }
  } else if (typeof mode === 'number' && Number.isFinite(mode)) {
    const px = `${Math.round(baseW * mode)}px`
    svg.style.width = px
    svg.style.minWidth = px
    svg.style.maxWidth = px
    block.dataset.mermaidZoom = String(mode)
    if (resetBtn) {
      resetBtn.textContent = `${Math.round(mode * 100)}%`
      resetBtn.title = 'Reset zoom'
    }
  } else {
    svg.style.width = '100%'
    svg.style.minWidth = `${Math.round(baseW * AUTO_MIN_SCALE)}px`
    svg.style.maxWidth = `${baseW}px`
    block.dataset.mermaidZoom = 'auto'
    if (resetBtn) {
      resetBtn.textContent = 'Fit'
      resetBtn.title = 'Fit whole diagram to pane width'
    }
  }
}

// Step zoom up (+1) or down (-1) from the SVG's current rendered scale.
export function stepMermaidZoom(block, dir) {
  const svg = block?.querySelector('.md-mermaid-svg svg')
  if (!svg) return
  const baseW = Number(svg.dataset.baseW) || 0
  if (!baseW) return
  const cur = svg.getBoundingClientRect().width / baseW
  const eps = 0.03
  const next =
    dir > 0
      ? (ZOOM_STOPS.find((z) => z > cur + eps) ?? ZOOM_STOPS.at(-1))
      : ([...ZOOM_STOPS].reverse().find((z) => z < cur - eps) ?? ZOOM_STOPS[0])
  applyMermaidZoom(block, next)
}

// Mount a sanitized SVG into a .md-mermaid block, adding the hover
// toolbar (zoom controls + Source/Diagram toggle + copy button) and
// hiding the <pre>.
function applyRenderedSvg(block, svgHtml, themeKey) {
  block.querySelector('.md-mermaid-err')?.remove()
  let stage = block.querySelector('.md-mermaid-svg')
  if (!stage) {
    stage = document.createElement('div')
    stage.className = 'md-mermaid-svg'
    block.prepend(stage)
  }
  const tpl = document.createElement('template')
  tpl.innerHTML = svgHtml
  stage.replaceChildren(tpl.content)

  if (!block.querySelector('.md-mermaid-bar')) {
    const bar = document.createElement('div')
    bar.className = 'md-mermaid-bar'

    const zoomOut = document.createElement('button')
    zoomOut.type = 'button'
    zoomOut.className = 'mermaid-btn mermaid-zoom-out'
    zoomOut.textContent = '−'
    zoomOut.title = 'Zoom out'
    zoomOut.setAttribute('aria-label', 'Zoom out diagram')

    const zoomReset = document.createElement('button')
    zoomReset.type = 'button'
    zoomReset.className = 'mermaid-btn mermaid-zoom-reset'
    zoomReset.textContent = 'Fit'
    zoomReset.title = 'Fit whole diagram to pane width'

    const zoomIn = document.createElement('button')
    zoomIn.type = 'button'
    zoomIn.className = 'mermaid-btn mermaid-zoom-in'
    zoomIn.textContent = '+'
    zoomIn.title = 'Zoom in'
    zoomIn.setAttribute('aria-label', 'Zoom in diagram')

    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'mermaid-btn mermaid-toggle'
    toggle.textContent = 'Source'
    toggle.title = 'Toggle diagram / source'

    const copy = document.createElement('button')
    copy.type = 'button'
    copy.className = 'code-copy'
    copy.title = 'Copy mermaid source'
    copy.setAttribute('aria-label', 'Copy mermaid source')

    bar.append(zoomOut, zoomReset, zoomIn, toggle, copy)
    block.prepend(bar)
  }

  block.classList.add('rendered')
  block.dataset.mermaidTheme = themeKey
  delete block.dataset.mermaidPending

  // Restore any user-chosen zoom (e.g. across theme switches), or apply
  // the consistent default scale.
  const saved = block.dataset.mermaidZoom
  if (saved === 'fit') applyMermaidZoom(block, 'fit')
  else if (saved && saved !== 'auto' && Number.isFinite(Number(saved))) applyMermaidZoom(block, Number(saved))
  else applyMermaidZoom(block, 'auto')
}

function applyMermaidError(block, message) {
  block.classList.remove('rendered', 'show-source')
  block.querySelector('.md-mermaid-svg')?.remove()
  block.querySelector('.md-mermaid-bar')?.remove()
  let note = block.querySelector('.md-mermaid-err')
  if (!note) {
    note = document.createElement('div')
    note.className = 'md-mermaid-err'
    block.append(note)
  }
  note.textContent = `Mermaid syntax error: ${message}`
}

// Hydrate all .md-mermaid blocks inside rootEl for the current theme.
// Cached blocks are applied synchronously (no flicker on stream updates);
// uncached blocks render asynchronously (serialized). When `showErrors`
// is false (during streaming), parse errors are ignored so incomplete
// fences stay cleanly as code blocks.
const runIds = new WeakMap()

export async function hydrateMermaid(rootEl, { theme = 'light', showErrors = true, cacheOnly = false } = {}) {
  if (!rootEl) return
  const blocks = [...rootEl.querySelectorAll('.md-mermaid')].slice(0, MERMAID_MAX_BLOCKS)
  if (!blocks.length) return

  const runId = (runIds.get(rootEl) ?? 0) + 1
  runIds.set(rootEl, runId)
  const themeKey = mapTheme(theme)

  const pending = []
  for (const block of blocks) {
    const codeEl = block.querySelector('pre > code')
    const src = (codeEl?.textContent ?? '').trim()
    if (!src) continue
    if (block.classList.contains('rendered') && block.dataset.mermaidTheme === themeKey) {
      continue
    }
    const cached = getCachedMermaidSvg(src, theme)
    if (cached !== null) {
      applyRenderedSvg(block, cached, themeKey)
    } else {
      pending.push({ block, src })
    }
  }
  if (cacheOnly || !pending.length) return

  for (const { block, src } of pending) {
    if (runIds.get(rootEl) !== runId || !block.isConnected) return
    try {
      const svg = await renderMermaidSvg(src, theme)
      if (runIds.get(rootEl) !== runId || !block.isConnected) return
      applyRenderedSvg(block, svg, themeKey)
    } catch (err) {
      if (runIds.get(rootEl) !== runId || !block.isConnected) return
      if (showErrors) {
        const msg = String(err?.message ?? err ?? 'invalid diagram').split('\n')[0].slice(0, 160)
        applyMermaidError(block, msg)
      }
    }
  }
}
