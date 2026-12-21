# web — browser UI for the pi agent bridge

Svelte 5 + Vite frontend served by [`app.py`](../app.py) (Flask). It connects
to the Flask backend via SSE (`/events`) and REST endpoints to chat with a
`pi --mode rpc` subprocess: send prompts (with image/text attachments),
switch models and thinking levels, browse and resume sessions, watch
token/cost/context stats, browse/preview/create/download/delete project files,
and inspect per-file git diffs as an in-file diff view with changed
lines highlighted, and edit text files in a syntax-highlighted edit
mode (transparent textarea over an hljs-rendered underlay) with
optimistic concurrency against agent-side edits. The projects list
and the directory browser panes expand on hover to reveal cut-off
entries (capped at 80% of the window height).

## Develop

    npm install
    npm run dev      # Vite dev server with HMR (needs app.py on :5000)

## Build

    npm run build    # outputs to dist/, served by app.py at /

## Source layout

Everything lives in one component, [`src/App.svelte`](src/App.svelte),
plus pure helper modules under [`src/lib/`](src/lib) that hold no
component state:

- [`text.js`](src/lib/text.js) — `escapeHtml`, `decodeEntities`,
  `truncate`, `fmtSize`
- [`paths.js`](src/lib/paths.js) — project-relative path/URL helpers
  (`encPath`, `rawUrl`, `decodeHref`, `normalizePath`)
- [`syntax.js`](src/lib/syntax.js) — highlight.js theme injection and
  whole-file (`highlight`) / per-line (`highlightLines`) highlighting
- [`diff.js`](src/lib/diff.js) — unified-diff parsing and the in-file
  diff view + overview ruler marks
- [`markdown.js`](src/lib/markdown.js) — the shared chat/viewer markdown
  pipeline (marked renderers, KaTeX LaTeX math, YAML frontmatter,
  DOMPurify deny-lists, image policy, `renderMarkdown`);
  security-sensitive — see the "Browser facts" section of
  [AGENTS.md](../AGENTS.md) before touching its sanitizer configuration
- [`mermaid.js`](src/lib/mermaid.js) — lazy-loaded, theme-aware,
  SVG-sanitized Mermaid diagram hydrator (`hydrateMermaid`,
  `renderMermaidSvg`, `applyMermaidZoom`, `stepMermaidZoom`; also builds
  the per-diagram hover toolbar with zoom controls, Source/Diagram
  toggle, and copy button) shared by chat messages and the markdown
  viewer
