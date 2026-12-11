// Parse and render a full-context unified diff (as produced by
// `git diff` / the backend's /api/diff) into the in-file diff view:
// GitHub-style full-line backgrounds, +/- gutter, and the minimap
// marks for the overview ruler.

import { highlightLines } from './syntax.js'

// Parse a full-context unified diff into the file body: header and
// hunk lines are dropped, the leading +/-/space marker is stripped,
// leaving { kind, text } per file line ('add' | 'del' | 'ctx').
export function diffBody(text) {
  const out = []
  for (const line of text.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@') || /^(diff |index |new file|deleted file|similarity|rename |old mode|new mode|Binary files|\\ No newline)/.test(line)) continue
    let kind = 'ctx'
    if (line.startsWith('+')) kind = 'add'
    else if (line.startsWith('-')) kind = 'del'
    out.push({ kind, text: line.slice(1) })
  }
  // Drop the trailing empty context line from the diff's final newline.
  if (out.length && out[out.length - 1].kind === 'ctx' && out[out.length - 1].text === '') out.pop()
  return out
}

// Render the in-file diff: complete file content with GitHub-style
// full-line backgrounds on changed lines and a +/- gutter. The first
// line of each changed run gets an id so the prev/next buttons can
// scroll to it. Syntax highlighting is applied to the new and the
// old file version separately (ctx+add / ctx+del lines), so deleted
// lines are highlighted too.
export function renderDiff(text, path) {
  const body = diffBody(text)
  const newLines = highlightLines(body.filter((l) => l.kind !== 'del').map((l) => l.text), path)
  const oldLines = highlightLines(body.filter((l) => l.kind !== 'add').map((l) => l.text), path)
  let ni = 0
  let oi = 0
  let block = 0
  let prevKind = 'ctx'
  return body
    .map(({ kind }) => {
      const marker = kind === 'add' ? '+' : kind === 'del' ? '-' : ' '
      let html
      if (kind === 'del') html = oldLines[oi++]
      else if (kind === 'add') html = newLines[ni++]
      else {
        html = newLines[ni++]
        oi++
      }
      let id = ''
      if (kind !== 'ctx' && prevKind === 'ctx') id = ` id="diffblock-${block++}"`
      prevKind = kind
      return `<span class="dline ${kind}"${id}><span class="dgut">${marker}</span>${html}\n</span>`
    })
    .join('')
}

// Overview ruler (VS Code / meld style): colored marks on the right
// edge of the viewer, shown only while a diff is rendered: +/- runs
// positioned by their line index within the diff text, scaled to the
// full diff height.
export function marksForDiff(diffText) {
  const lines = diffBody(diffText)
  const total = lines.length
  const marks = []
  let start = 0
  let kind = null
  const flush = (i) => {
    if (kind) marks.push({ top: start / total, height: (i - start) / total, kind })
    kind = null
  }
  lines.forEach((line, i) => {
    const k = line.kind === 'ctx' ? null : line.kind
    if (k !== kind) {
      flush(i)
      if (k) {
        start = i
        kind = k
      }
    }
  })
  flush(total)
  return marks
}

// Number of diff blocks (contiguous runs of changed lines, +/- mixed)
// in the active diff — drives the prev/next navigation buttons. Must
// match the diffblock-N ids assigned by renderDiff.
export function countDiffBlocks(text) {
  let n = 0
  let prevKind = 'ctx'
  for (const { kind } of diffBody(text)) {
    if (kind !== 'ctx' && prevKind === 'ctx') n++
    prevKind = kind
  }
  return n
}