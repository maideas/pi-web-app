// Markdown rendering pipeline (marked + highlight.js + DOMPurify) shared
// by the chat and the file viewer: GitHub-style alerts, heading anchor
// ids, highlighted code blocks, LaTeX math (KaTeX), sanitized raw HTML,
// and a uniform image policy (remote images only in the viewer;
// /raw/<token> rewrites + cache-busting everywhere). Security-sensitive:
// the sanitizer deny-lists below are load-bearing — see the "Browser
// facts learned the hard way" section of AGENTS.md before changing them.

import { Marked } from 'marked'
import GithubSlugger from 'github-slugger'
import DOMPurify from 'dompurify'
import hljs from 'highlight.js'
import katex from 'katex'
import 'katex/dist/katex.min.css'
import { escapeHtml, decodeEntities } from './text.js'
import { decodeHref, normalizePath, rawUrl } from './paths.js'

// Heading ids for in-page anchors are GitHub-compatible slugs; the
// instance is shared and reset per parse (see renderMarkdown).
const slugger = new GithubSlugger()

// GitHub-style alert blockquotes (> [!NOTE] / [!TIP] / [!IMPORTANT] /
// > [!WARNING] / [!CAUTION]), rendered like md-to-html-renderer: an
// octicon plus label as the title and a coloured left border. The
// marker must be alone on the first line of the blockquote, as on
// github.com.
const octicon = (name, path) =>
  `<svg class="octicon octicon-${name}" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="${path}"></path></svg>`
const ALERT_ICONS = {
  note: octicon('info', 'M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 7.75A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75ZM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z'),
  tip: octicon('light-bulb', 'M8 1.5c-2.363 0-4 1.69-4 3.75 0 .984.424 1.625.984 2.304l.214.253c.223.264.47.556.673.848.284.411.537.896.621 1.49a.75.75 0 0 1-1.484.211c-.04-.282-.163-.547-.37-.847a8.456 8.456 0 0 0-.542-.68c-.084-.1-.173-.205-.268-.32C3.201 7.75 2.5 6.766 2.5 5.25 2.5 2.31 4.863 0 8 0s5.5 2.31 5.5 5.25c0 1.516-.701 2.5-1.328 3.259-.095.115-.184.22-.268.319-.207.245-.383.453-.541.681-.208.3-.33.565-.37.847a.751.751 0 0 1-1.485-.212c.084-.593.337-1.078.621-1.489.203-.292.45-.584.673-.848.075-.088.147-.173.213-.253.561-.679.985-1.32.985-2.304 0-2.06-1.637-3.75-4-3.75ZM5.75 12h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1 0-1.5ZM6 15.25a.75.75 0 0 1 .75-.75h2.5a.75.75 0 0 1 0 1.5h-2.5a.75.75 0 0 1-.75-.75Z'),
  important: octicon('report', 'M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v9.5A1.75 1.75 0 0 1 14.25 13H8.06l-2.573 2.573A1.458 1.458 0 0 1 3 14.543V13H1.75A1.75 1.75 0 0 1 0 11.25Zm1.75-.25a.25.25 0 0 0-.25.25v9.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h6.5a.25.25 0 0 0 .25-.25v-9.5a.25.25 0 0 0-.25-.25Zm7 2.25v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 9a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z'),
  warning: octicon('alert', 'M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z'),
  caution: octicon('stop', 'M4.47.22A.749.749 0 0 1 5 0h6c.199 0 .389.079.53.22l4.25 4.25c.141.141.22.331.22.53v6a.749.749 0 0 1-.22.53l-4.25 4.25A.749.749 0 0 1 11 16H5a.749.749 0 0 1-.53-.22L.22 11.53A.749.749 0 0 1 0 11V5c0-.199.079-.389.22-.53Zm.84 1.28L1.5 5.31v5.38l3.81 3.81h5.38l3.81-3.81V5.31L10.69 1.5ZM8 4a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 8 4Zm0 8a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z'),
}
const ALERT_LABELS = { note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution' }
const ALERT_MARKER = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][^\S\n]*\n?/

// Shared sanitizer deny-lists. Forbid style/form controls, image maps
// (<area> bypasses onMdClick), legacy table `background` attributes,
// and every HTML/SVG subresource-loading element or attribute outside
// <img> so prompt-injected chat output cannot trigger outbound fetches
// via <img srcset>, <picture>/<source>, <video poster>, <table
// background>, or <svg> presentation attributes (fill/mask/clip-path/
// marker-* url(...)). Raw HTML (HTML_SANITIZE) also forbids <svg>,
// <input>, and <button>; MD_SANITIZE keeps what our own renderers emit:
// code-copy <button>, heading ids, data-lang, alert octicon
// <svg>/<path>, and marked's disabled task-list <input> checkboxes.
const MD_FORBID_TAGS = [
  'style', 'form', 'select', 'textarea', 'dialog',
  'map', 'area',
  'picture', 'source', 'video', 'audio',
  'image', 'feImage', 'use', 'foreignObject',
]
const MD_FORBID_ATTR = ['style', 'srcset', 'poster', 'background', 'xlink:href']
const HTML_SANITIZE = {
  FORBID_TAGS: [...MD_FORBID_TAGS, 'input', 'button', 'svg'],
  FORBID_ATTR: MD_FORBID_ATTR,
}
const MD_SANITIZE = {
  FORBID_TAGS: MD_FORBID_TAGS,
  FORBID_ATTR: MD_FORBID_ATTR,
}

// KaTeX output sanitizer. KaTeX markup needs `style` attributes for
// vlist positioning (superscripts, limits, ...), which MD_SANITIZE
// strips — so math is rendered here with its own config, kept out of
// the markdown string as a placeholder, and substituted back into the
// sanitized fragment by renderMarkdown() (see mathSlots below).
// ADD_TAGS/ADD_ATTR keep the <semantics>/<annotation> wrapper that
// carries the LaTeX source (DOMPurify's mathMl profile drops it —
// without it the raw source ends up as loose text inside <math>).
// trust:false (KaTeX default, explicit for documentation) disables
// \includegraphics, \href and \url, so math can never load subresources.
const KATEX_SANITIZE = {
  USE_PROFILES: { html: true, mathMl: true, svg: false },
  ADD_TAGS: ['semantics', 'annotation'],
  ADD_ATTR: ['encoding'],
}
const KATEX_OPTIONS = {
  displayMode: false,
  throwOnError: false, // parse errors render as red source text
  strict: 'ignore', // no console warnings for unicode text in math mode
  trust: false, // no \includegraphics/\href/\url
}

// LaTeX math delimiter rules, adapted from marked-katex-extension (the
// official marked extension; vendored because its renderer emits KaTeX
// HTML straight into the markdown string, where the sanitizer would
// strip the inline styles KaTeX needs for layout):
//   MATH_DOLLAR: inline $…$ and $$…$$ with currency guards — the opening
//     '$' must start a text run or follow a space, and the closing one
//     must be followed by punctuation/whitespace/EOL (so "$5 and $10"
//     stays literal); content stays on one line and can't end in '$'
//   MATH_BLOCK_DOLLAR: $$\n…\n$$ with the delimiters on their own lines
//   MATH_PAREN / MATH_BRACKET: \(…\) and \[…\] (pandoc-style, also
//     common in agent chat output) — unambiguous, no guards needed;
//     inline forms stay on one line, the bracket block form must start
//     a line. \[…\] renders display-style.
// Code spans/blocks are unaffected: marked consumes `…` and ``` fences
// atomically before the inline math tokenizer can see inside them.
//
// The {0,2000}/{1,2000} content bounds are DoS caps: this pipeline
// renders agent chat output synchronously, and unbounded regexes scan
// to the end of the string per unclosed delimiter — 200KB of unclosed
// "\( …" stalled a test tab for ~5s (quadratic in input size).
// Formulas beyond the bounds fall back to literal text.
const MATH_DOLLAR = /^(\${1,2})(?!\$)((?:\\.|[^\\\n]){0,2000}?(?:\\.|[^\\\n\$]))\1(?=[\s?!\.,:？！。，：]|$)/
const MATH_BLOCK_DOLLAR = /^(\${1,2})\n((?:\\[^]|[^\\]){1,2000}?)\n\1(?:\n|$)/
const MATH_PAREN = /^\\\(((?:\\[\s\S]|[^\\\n]){0,2000}?)\\\)/
const MATH_BRACKET = /^\\\[((?:\\[\s\S]|[^\\\n]){0,2000}?)\\\]/
const MATH_BLOCK_BRACKET = /^\\\[((?:\\[\s\S]|[^\\]){0,2000}?)\\\](?:\n|$)/

// Earliest potential inline math opener in src, for marked's text-token
// cut (marked calls this on src.slice(1) and cuts at index+1, so the
// returned index is used as-is). '$' is only a candidate when it starts
// the string or follows a space; '\(' / '\[' are candidates wherever
// they appear.
//
// This runs once per inline token, so it must be cheap: scans are
// bounded to marked's own inlineText stop set ([\ < ! [ ` * ~ _] —
// text tokens never reach past one) plus a hard window, since a
// candidate beyond both would be swallowed by a text token anyway and
// marked re-invokes start as it advances. Unbounded scans were
// quadratic: adversarial 200KB inputs measured 10-20s of indexOf.
// Oversized-but-legit text runs (> MATH_START_WINDOW without a stopper
// char) degrade: math beyond the window renders as literal text.
const MATH_START_WINDOW = 4096
const MATH_STOP_CHARS = /[\\<!\[\`*~_]/
function startMathInline(src) {
  const view = src.length <= MATH_START_WINDOW ? src : src.substring(0, MATH_START_WINDOW)
  const stop = view.search(MATH_STOP_CHARS)
  // scan window: up to the first stopper (inclusive — `\(`/`\[` start
  // with one), or the whole view when there is none
  const win = view.length === 0 ? 0 : stop === -1 ? view.length : stop + 1
  if (win <= 0) return undefined
  const head = view.substring(0, win)
  let dollar
  let pos = 0
  while (pos < head.length) {
    const i = head.indexOf('$', pos)
    if (i === -1) break
    if (i === 0 || src[i - 1] === ' ') {
      dollar = i
      break
    }
    pos = i + 1
    while (head[pos] === '$') pos++ // skip $$ runs
  }
  let best = dollar
  for (const c of [head.indexOf('\\('), head.indexOf('\\[')]) {
    if (c >= 0 && (best === undefined || c < best)) best = c
  }
  return best
}

// Earliest potential block math opener at a line start in src: '$$'
// directly followed by '\n' (the block form) or '\['. Same cheapness
// rule as startMathInline, but bounded by the next blank line instead
// (block math inside one blank-line-delimited region; marked re-invokes
// start per paragraph, so openers beyond the bound stay found later).
function startMathBlock(src) {
  const view = src.length <= MATH_START_WINDOW ? src : src.substring(0, MATH_START_WINDOW)
  const blank = view.indexOf('\n\n')
  const head = blank === -1 ? view : view.substring(0, blank)
  const i = head.indexOf('\n$$\n')
  const j = head.indexOf('\n\\[')
  const dollar = src.startsWith('$$\n') ? 0 : i === -1 ? undefined : i + 1
  const bracket = src.startsWith('\\[') ? 0 : j === -1 ? undefined : j + 1
  if (dollar === undefined) return bracket
  if (bracket === undefined) return dollar
  return Math.min(dollar, bracket)
}

// Per-parse KaTeX output (module-scoped like the other per-parse state
// because marked renderers take no extra args): math renderers render
// and sanitize each formula, park the HTML here, and emit a placeholder
// element; renderMarkdown() swaps the placeholders for the real DOM
// after the main sanitizer pass. Reset per parse in renderMarkdown().
let mathSlots = []

// DoS cap on rendered formulas per parse: KaTeX renderToString costs
// ~0.3ms per formula, and chat re-renders the streaming message on every
// SSE chunk, so prompt-injected output with tens of thousands of tiny
// formulas would stall the UI thread for seconds per chunk. Beyond the
// cap, math degrades to its escaped source in a code span.
const MATH_MAX_SLOTS = 500

// Render one formula to a sanitized-HTML slot index (see mathSlots), or
// -1 when the per-parse cap is hit.
function renderMathSlot(text, displayMode) {
  if (mathSlots.length >= MATH_MAX_SLOTS) return -1
  const html = katex.renderToString(String(text ?? ''), { ...KATEX_OPTIONS, displayMode })
  mathSlots.push(DOMPurify.sanitize(html, KATEX_SANITIZE))
  return mathSlots.length - 1
}

// Classify URLs the way browsers (WHATWG URL parser) do: ASCII tabs and
// CR/LF are ignored inside URLs, and `/\` or `\\` behave as
// scheme-relative (`//`) URLs.
const stripUrlCtrl = (s) => s.replace(/[\t\r\n]/g, '')
const isSchemeOrNetPath = (s) => {
  const clean = stripUrlCtrl(s)
  return /^[a-z][a-z0-9+.-]*:/i.test(clean) || /^[/\\]{2}/.test(clean)
}

// Per-parse renderer context (module-scoped because marked renderers
// take no extra args): mdImageBase is the directory relative image
// paths resolve against ('' = project root for chat messages, the
// file's directory for the viewer); mdRemoteImages allows https:
// images to load automatically — only for the file viewer, see the
// image renderer; mdRawToken is the per-process /raw/<token> secret
// from the backend.
let mdImageBase = ''
let mdRemoteImages = false
let mdRawToken = ''
let mdBreaks = false
// Cache-buster for rewritten /raw/ image URLs (mdImageV): browsers
// (Chrome's memory cache) may reuse an image without revalidating,
// even on Cache-Control: no-cache responses — so a file changed on disk
// (e.g. by an agent run) would render stale until a hard browser
// refresh. A fresh v per viewer file load (selectedFile.v, new on every
// in-app refresh) or per chat page load (pageV) forces a refetch
// exactly when the content is re-rendered, while staying constant
// while a message streams (its re-renders must not refetch).
let mdImageV = ''
const pageV = Date.now()
const bustUrl = (url, v) => (v ? `${url}${url.includes('?') ? '&' : '?'}v=${v}` : '')

// Dedicated Marked instance (avoids mutating the package-level
// singleton) with custom renderers: alert blockquotes, highlighted code
// blocks, sanitized raw HTML, safe image/link handling, and LaTeX math
// via the placeholder scheme described at mathSlots.
const md = new Marked()
md.use({
  extensions: [
    {
      // $$\n…\n$$ block form and line-start \[…\]: display math.
      name: 'blockMath',
      level: 'block',
      start: startMathBlock,
      tokenizer(src) {
        const m = src.match(MATH_BLOCK_DOLLAR) ?? src.match(MATH_BLOCK_BRACKET)
        if (!m) return undefined
        const text = m[2] ?? m[1] ?? ''
        return { type: 'blockMath', raw: m[0], text: text.trim(), displayMode: true }
      },
      renderer(token) {
        const i = renderMathSlot(token.text, true)
        return i === -1
          ? `<p class="math-placeholder"><code class="hljs">${escapeHtml(token.text)}</code></p>\n`
          : `<div class="math-placeholder" data-math="${i}"></div>\n`
      },
    },
    {
      // $…$ / $$…$$ / \(…\) / \[…\] inline forms (see the rules above);
      // $$…$$ and \[…\] render display-style within the paragraph.
      name: 'inlineMath',
      level: 'inline',
      start: startMathInline,
      tokenizer(src) {
        const dollar = src.match(MATH_DOLLAR)
        if (dollar) {
          return {
            type: 'inlineMath', raw: dollar[0], text: dollar[2].trim(),
            displayMode: dollar[1].length === 2,
          }
        }
        const paren = src.match(MATH_PAREN)
        const m = paren ?? src.match(MATH_BRACKET)
        if (!m) return undefined
        return {
          type: 'inlineMath', raw: m[0], text: m[1].trim(),
          displayMode: !paren, // \[…\] renders display-style
        }
      },
      renderer(token) {
        const i = renderMathSlot(token.text, token.displayMode)
        return i === -1
          ? `<code class="hljs">${escapeHtml(token.text)}</code>`
          : `<span class="math-placeholder" data-math="${i}"></span>`
      },
    },
  ],
})

md.use({
  renderer: {
    blockquote(token) {
      const match = token.text.match(ALERT_MARKER)
      if (!match) return false // plain blockquote: default rendering
      const kind = match[1].toLowerCase()
      const body = md.parse(token.text.slice(match[0].length), { async: false, breaks: mdBreaks })
      return `<div class="markdown-alert markdown-alert-${kind}">\n<p class="markdown-alert-title">${ALERT_ICONS[kind]}${ALERT_LABELS[kind]}</p>\n${body}</div>\n`
    },
    code({ text, lang }) {
      const langName = (lang ?? '').trim().split(/\s+/)[0].toLowerCase()
      if (langName === 'mermaid') {
        // Rendered asynchronously by hydrateMermaid() (web/src/lib/mermaid.js)
        // after mount/update; keeping the <pre> inside gives a clean
        // fallback while streaming, while loading, on parse errors, and
        // for the Source/Diagram toggle + copy button.
        return `<div class="md-mermaid" data-mermaid-pending="1"><pre data-lang="mermaid"><button class="code-copy" type="button" title="Copy code" aria-label="Copy code"></button><code class="hljs">${escapeHtml(text)}</code></pre></div>`
      }
      const language = lang && hljs.getLanguage(lang) ? lang : null
      const html = language
        ? hljs.highlight(text, { language }).value
        : escapeHtml(text)
      // Language hint shown as a muted label above the block (via CSS)
      const hint = lang ? ` data-lang="${escapeHtml(lang)}"` : ''
      return `<pre${hint}><button class="code-copy" type="button" title="Copy code" aria-label="Copy code"></button><code class="hljs">${html}</code></pre>`
    },
    html(token) {
      // Raw HTML embedded in markdown (e.g. <p align="center"> for a
      // centered logo): sanitize and pass through instead of escaping.
      // Forbid style/form/subresource elements and attributes: this
      // pipeline renders agent chat output, so unscoped <style>,
      // interactive controls, or non-<img> subresource loaders
      // (<picture>/<source>, <video poster>, <svg><image>, srcset)
      // must never survive. Image src rewriting and remote-image
      // blocking are enforced uniformly via DOM traversal in
      // renderMarkdown().
      return DOMPurify.sanitize(token.text || '', HTML_SANITIZE)
    },
    image(token) {
      // Images in markdown: data: URLs pass through; https: URLs are
      // only auto-loaded in the file viewer (mdRemoteImages) — in the
      // chat a prompt-injected agent could otherwise exfiltrate data
      // through the URL of an image the browser fetches on its own, so
      // there they become a click-through link instead. Relative paths
      // are served inline via /raw/<token>, resolved against the
      // markdown file's own directory (mdImageBase, set by
      // renderMarkdown) — otherwise they'd 404 against the SPA URL.
      const href = token.href ?? ''
      if (isSchemeOrNetPath(href)) {
        const clean = stripUrlCtrl(href)
        if (/^data:/i.test(clean) || (mdRemoteImages && /^https:/i.test(clean))) return false // default rendering
        return remoteImagePlaceholder(href, token.text || '')
      }
      const path = normalizePath(mdImageBase ? `${mdImageBase}/${decodeHref(href)}` : decodeHref(href))
      const url = rawUrl(mdRawToken, path)
      if (!url) return escapeHtml(token.text || path)
      const title = token.title ? ` title="${escapeHtml(token.title)}"` : ''
      return `<img src="${url}" alt="${escapeHtml(token.text || '')}"${title}>`
    },
    heading(token) {
      // marked emits plain <hN> without ids, so in-page anchors
      // (#table-of-contents links) would have no target. Add
      // GitHub-compatible slug ids; the slugger is reset per parse in
      // renderMarkdown so numbering of duplicates stays stable.
      const html = this.parser.parseInline(token.tokens)
      const id = slugger.slug(decodeEntities(html.replace(/<[^>]*>/g, '')))
      return `<h${token.depth} id="${escapeHtml(id)}">${html}</h${token.depth}>\n`
    },
    link(token) {
      // Drop links with unsafe schemes (javascript:, data:, ...) at
      // render time; keep the link text. Defense in depth on top of
      // the onMdClick handlers on chat and file viewer.
      const href = token.href ?? ''
      if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^(https?|mailto):/i.test(href)) {
        return this.parser.parseInline(token.tokens)
      }
      return false // safe link: default rendering
    },
  },
})

// Remote image in chat output: a plain link the user has to click
// (opens in a new tab via onMdClick) instead of an auto-fetched <img>.
// Only http(s) targets get a link; anything else is reduced to text.
function remoteImagePlaceholder(url, alt) {
  const label = `🖼 ${alt || url}`
  if (!/^(https?:|\/\/)/i.test(url)) return escapeHtml(label)
  return `<a class="md-remote-img" href="${escapeHtml(url)}" title="remote image (not loaded automatically): ${escapeHtml(url)}">${escapeHtml(label)}</a>`
}

// Same as remoteImagePlaceholder, but as a DOM node for replacing an
// <img> inside the sanitized fragment in renderMarkdown().
function remoteImagePlaceholderNode(url, alt) {
  const label = `🖼 ${alt || url}`
  if (!/^(https?:|\/\/)/i.test(url)) return document.createTextNode(label)
  const a = document.createElement('a')
  a.className = 'md-remote-img'
  a.setAttribute('href', url)
  a.setAttribute('title', `remote image (not loaded automatically): ${url}`)
  a.textContent = label
  return a
}

// Extract leading YAML frontmatter (`---\n...\n---` at byte 0) when
// requested (file viewer). Only accepted when every non-empty,
// non-comment line is either a top-level `key: ...` or an indented
// continuation line (with at least one key), so two horizontal rules
// around prose are never misclassified. Bounded to 16KB for DoS safety.
const FM_RE = /^\uFEFF?---[ \t]*\r?\n([\s\S]{1,16384}?)\r?\n---[ \t]*(?:\r?\n|$)/
const FM_KEY_RE = /^([A-Za-z0-9_.-]+)[ \t]*:[ \t]*(.*)$/
function extractFrontmatter(src) {
  const m = src.match(FM_RE)
  if (!m) return { entries: null, body: src }
  const entries = []
  for (const rawLine of m[1].split(/\r?\n/)) {
    if (!rawLine.trim() || /^[ \t]*#/.test(rawLine)) continue
    const km = rawLine.match(FM_KEY_RE)
    if (km) {
      const val = km[2].trim()
      entries.push({ key: km[1], scalar: /^[>|][-+]?$/.test(val), lines: val ? [val] : [] })
    } else if (/^[ \t]+/.test(rawLine) && entries.length) {
      entries[entries.length - 1].lines.push(rawLine.trim())
    } else {
      return { entries: null, body: src }
    }
  }
  if (!entries.length) return { entries: null, body: src }
  return { entries, body: src.slice(m[0].length) }
}

// Build a compact <dl class="md-frontmatter"> node via textContent so
// frontmatter metadata displays cleanly without any raw-HTML surface.
function buildFrontmatterNode(entries) {
  const dl = document.createElement('dl')
  dl.className = 'md-frontmatter'
  for (const e of entries) {
    const dt = document.createElement('dt')
    dt.textContent = e.key
    const dd = document.createElement('dd')
    const lines = e.scalar && e.lines.length > 1 ? e.lines.slice(1) : e.lines
    dd.textContent = lines.join('\n')
    dl.append(dt, dd)
  }
  return dl
}

// Render markdown to sanitized HTML.
//   base:         directory relative image/link paths resolve against
//                 ('' = project root for chat messages)
//   remoteImages: allow https: images to load automatically (file
//                 viewer only — see the image renderer)
//   breaks:       treat single newlines inside paragraphs as <br>
//                 (chat messages — file viewer keeps standard wrapping)
//   frontmatter:  parse leading YAML frontmatter into a metadata header
//                 (file viewer only — avoids misclassifying chat <hr>s)
//   v:            cache-buster for rewritten /raw/ image URLs (a fresh
//                 value forces a refetch; default = one per page load)
//   rawToken:     per-process /raw/<token> secret from the backend —
//                 while empty, relative images degrade to alt text
export function renderMarkdown(
  text,
  { base = '', remoteImages = false, breaks = false, frontmatter = false, v = pageV, rawToken = '' } = {},
) {
  mdImageBase = base
  mdRemoteImages = remoteImages
  mdRawToken = String(rawToken ?? '')
  mdImageV = String(v ?? '')
  mdBreaks = Boolean(breaks)
  mathSlots = []
  slugger.reset()
  try {
    const raw = text ?? ''
    const { entries: fmEntries, body } = frontmatter
      ? extractFrontmatter(raw)
      : { entries: null, body: raw }
    const parsed = md.parse(body, { async: false, breaks: mdBreaks })
    const frag = DOMPurify.sanitize(parsed, { ...MD_SANITIZE, RETURN_DOM_FRAGMENT: true })
    if (fmEntries) frag.prepend(buildFrontmatterNode(fmEntries))
    const rawPrefix = mdRawToken ? `/raw/${mdRawToken}/` : ''
    // Swap the math placeholders for their pre-sanitized KaTeX DOM
    // (rendered above with KATEX_SANITIZE — see mathSlots). A forged
    // or missing data-math index just leaves the empty placeholder.
    for (const slot of frag.querySelectorAll('[data-math]')) {
      const i = Number(slot.getAttribute('data-math'))
      const html = Number.isInteger(i) ? mathSlots[i] : undefined
      if (html === undefined) continue
      const tpl = document.createElement('template')
      tpl.innerHTML = html
      slot.replaceWith(tpl.content)
    }
    // Enforce image policy on the real parsed DOM tree (covers both
    // markdown images and raw HTML <img> regardless of attribute syntax).
    for (const img of frag.querySelectorAll('img')) {
      img.removeAttribute('srcset')
      const src = (img.getAttribute('src') ?? '').trim()
      if (!src) {
        img.remove()
        continue
      }
      if (rawPrefix && src.startsWith(rawPrefix)) {
        // Already a /raw/<token>/ URL (emitted by the image renderer or
        // authored HTML): keep it, but re-bust so a changed file on
        // disk is not served from the browser's memory cache.
        img.setAttribute('src', bustUrl(src, mdImageV))
        continue
      }
      if (isSchemeOrNetPath(src)) {
        const clean = stripUrlCtrl(src)
        if (/^data:/i.test(clean) || (remoteImages && /^https:/i.test(clean))) continue
        img.replaceWith(remoteImagePlaceholderNode(src, img.getAttribute('alt') ?? ''))
        continue
      }
      if (src.startsWith('/')) {
        // Same-origin non-/raw/ paths are not allowed to auto-fetch in chat.
        if (!remoteImages) img.remove()
        continue
      }
      const path = normalizePath(base ? `${base}/${decodeHref(src)}` : decodeHref(src))
      const url = bustUrl(rawUrl(mdRawToken, path), mdImageV)
      if (url) img.setAttribute('src', url)
      else img.replaceWith(document.createTextNode(img.getAttribute('alt') || path))
    }
    // Wrap each table in a horizontal-scroll container (built here, not
    // by the sanitizer) so a wide table gets its own scrollbar in chat
    // instead of stretching the message bubble (in the file viewer,
    // .filecontent.md overrides overflow-x so the viewer pane itself
    // scrolls horizontally). The wrapper also carries the table's
    // vertical margins (see .md-table-wrap in app.css).
    for (const t of [...frag.querySelectorAll('table')]) {
      const wrap = document.createElement('div')
      wrap.className = 'md-table-wrap'
      t.replaceWith(wrap)
      wrap.appendChild(t)
    }
    const div = document.createElement('div')
    div.appendChild(frag)
    return div.innerHTML
  } finally {
    mdImageBase = ''
    mdRemoteImages = false
    mdRawToken = ''
    mdImageV = ''
    mdBreaks = false
    mathSlots = []
  }
}