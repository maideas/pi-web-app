// Markdown rendering pipeline (marked + highlight.js + DOMPurify) shared
// by the chat and the file viewer: GitHub-style alerts, heading anchor
// ids, highlighted code blocks, sanitized raw HTML, and a uniform image
// policy (remote images only in the viewer; /raw/<token> rewrites +
// cache-busting everywhere). Security-sensitive: the sanitizer
// deny-lists below are load-bearing — see the "Browser facts learned
// the hard way" section of AGENTS.md before changing them.

import { Marked } from 'marked'
import GithubSlugger from 'github-slugger'
import DOMPurify from 'dompurify'
import hljs from 'highlight.js'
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
// blocks, sanitized raw HTML, and safe image/link handling.
const md = new Marked()
md.use({
  renderer: {
    blockquote(token) {
      const match = token.text.match(ALERT_MARKER)
      if (!match) return false // plain blockquote: default rendering
      const kind = match[1].toLowerCase()
      const body = md.parse(token.text.slice(match[0].length), { async: false })
      return `<div class="markdown-alert markdown-alert-${kind}">\n<p class="markdown-alert-title">${ALERT_ICONS[kind]}${ALERT_LABELS[kind]}</p>\n${body}</div>\n`
    },
    code({ text, lang }) {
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

// Render markdown to sanitized HTML.
//   base:         directory relative image/link paths resolve against
//                 ('' = project root for chat messages)
//   remoteImages: allow https: images to load automatically (file
//                 viewer only — see the image renderer)
//   v:            cache-buster for rewritten /raw/ image URLs (a fresh
//                 value forces a refetch; default = one per page load)
//   rawToken:     per-process /raw/<token> secret from the backend —
//                 while empty, relative images degrade to alt text
export function renderMarkdown(text, { base = '', remoteImages = false, v = pageV, rawToken = '' } = {}) {
  mdImageBase = base
  mdRemoteImages = remoteImages
  mdRawToken = String(rawToken ?? '')
  mdImageV = String(v ?? '')
  slugger.reset()
  try {
    const parsed = md.parse(text ?? '', { async: false })
    const frag = DOMPurify.sanitize(parsed, { ...MD_SANITIZE, RETURN_DOM_FRAGMENT: true })
    const rawPrefix = mdRawToken ? `/raw/${mdRawToken}/` : ''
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
  }
}