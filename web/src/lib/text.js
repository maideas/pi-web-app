// Small pure text/formatting helpers shared by the markdown pipeline,
// the diff view, and the app component.

// Escape text for interpolation into HTML (markdown renderers, code
// hints, attributes).
export function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (m) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[m]))
}

// Heading text reaches the markdown renderer as HTML, so entities
// (&amp;, &#39;) must be decoded before slugging or '&' headings get
// the wrong anchor id.
export function decodeEntities(html) {
  const el = document.createElement('textarea')
  el.innerHTML = html
  return el.value
}

// Collapse whitespace and cut to n chars with an ellipsis — used for
// message-navigator previews and tool-argument summaries.
export function truncate(text, n = 80) {
  const t = (text ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n) + '…' : t
}

// Human-readable byte size for the file browser and tool summaries.
export function fmtSize(s) {
  if (s == null) return ''
  if (s < 1024) return `${s} B`
  if (s < 1024 * 1024) return `${(s / 1024).toFixed(1)} KB`
  return `${(s / 1024 / 1024).toFixed(1)} MB`
}