// Syntax highlighting via highlight.js, scoped to this app's needs:
// whole-file highlighting for the viewer/editor underlay and per-line
// highlighting for the diff view.

import hljs from 'highlight.js'
import hljsDark from 'highlight.js/styles/github-dark.css?inline'
import hljsLight from 'highlight.js/styles/github.css?inline'
import { escapeHtml } from './text.js'

// Inject hljs themes scoped per app theme so they don't clash
// (guarded so syntax.js / diff.js remain import-safe outside a browser).
if (typeof document !== 'undefined') {
  const style = document.createElement('style')
  style.textContent =
    hljsDark.replaceAll('.hljs', '[data-theme="dark"] .hljs') +
    '\n' +
    hljsLight.replaceAll('.hljs', '[data-theme="light"] .hljs')
  document.head.appendChild(style)
}

// Syntax-highlight a whole file for the viewer. Unknown languages go
// through highlightAuto, which is too slow for very large inputs: by
// default those are truncated to escaped plain text; the editor
// underlay passes `truncate: false` because it must render the exact
// buffer text or it loses alignment with the textarea.
export function highlight(text, path, { truncate = true } = {}) {
  const ext = path?.split('.').pop()?.toLowerCase()
  try {
    if (ext && hljs.getLanguage(ext)) {
      return hljs.highlight(text, { language: ext }).value
    }
    if (text.length > 200_000) {
      return truncate ? escapeHtml(text.slice(0, 200_000)) + '\n\n…(truncated)' : escapeHtml(text)
    }
    return hljs.highlightAuto(text).value
  } catch {
    // fall back to escaped plain text
    return escapeHtml(text)
  }
}

// Highlight an array of lines as one document (so multi-line
// constructs like block comments highlight correctly), then split
// the result back into per-line HTML. hljs only emits <span> tags;
// spans left open at a line break are closed at the end of the line
// and reopened on the next, so every returned line is balanced.
export function highlightLines(lines, path) {
  const ext = path?.split('.').pop()?.toLowerCase()
  const known = ext && hljs.getLanguage(ext)
  const text = lines.join('\n')
  if (!known && text.length > 200_000) return lines.map(escapeHtml)
  try {
    const html = known
      ? hljs.highlight(text, { language: ext }).value
      : hljs.highlightAuto(text).value
    const out = []
    const open = []
    for (const raw of html.split('\n')) {
      let line = open.join('') + raw
      for (const m of raw.matchAll(/<span[^>]*>|<\/span>/g)) {
        if (m[0] === '</span>') open.pop()
        else open.push(m[0])
      }
      line += '</span>'.repeat(open.length)
      out.push(line)
    }
    return out
  } catch {
    return lines.map(escapeHtml)
  }
}