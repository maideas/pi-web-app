---
title: Mermaid Diagram Rendering Examples
description: >
  Showcase of typical Mermaid diagram types rendered in the chat and
  markdown file viewer (lazy-loaded, theme-aware, and SVG-sanitized).
tags:
  - mermaid
  - diagrams
  - markdown
---

# Mermaid Diagram Rendering Examples

Hover any rendered diagram for the zoom controls (**− / Fit / +**), the **Source / Diagram** toggle, and the copy button. Switch between light, cream, and dark themes in Settings to see diagrams re-theme live. See also [latex-math-demo.md](latex-math-demo.md) and [theme-preview.md](theme-preview.md).

## 1. Flowchart

```mermaid
flowchart TD
  subgraph Input
    MD[Markdown source] --> FM[Extract frontmatter]
  end
  subgraph Pipeline
    FM --> MK[marked + KaTeX math]
    MK --> DP[DOMPurify sanitize]
    DP --> DOM[Mount HTML]
  end
  DOM --> MM{Contains mermaid?}
  MM -->|Yes| LZ[Lazy-load mermaid + SVG scrub]
  MM -->|No| DONE([Done])
  LZ --> DONE
```

## 2. Sequence Diagram

```mermaid
sequenceDiagram
  participant Pi as pi subprocess
  participant Flask as app.py (SSE)
  participant UI as Svelte UI
  participant Mmd as mermaid.js

  Pi->>Flask: text_delta events
  Flask-->>UI: SSE stream
  UI->>UI: renderMarkdown (debounced 100ms)
  alt Diagram already cached
    UI->>Mmd: hydrateMermaid (sync from cache)
    Mmd-->>UI: Sanitized SVG (no flicker)
  else New or edited diagram
    UI->>Mmd: hydrateMermaid (debounced 450ms)
    Mmd-->>UI: Lazy render + sanitize + cache
  end
```

## 3. State Diagram

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Streaming: send prompt
  Streaming --> Streaming: text_delta / tool_call
  Streaming --> Aborted: click abort
  Streaming --> Idle: agent_end
  Aborted --> Idle: settled
```

## 4. Class Diagram

```mermaid
classDiagram
  class MarkdownPipeline {
    +renderMarkdown(text, opts) string
    -extractFrontmatter(src) Object
    -renderMathSlot(tex, display) number
  }
  class MermaidHydrator {
    +hydrateMermaid(root, opts) Promise
    +renderMermaidSvg(src, theme) Promise
    -sanitizeMermaidSvg(svg) string
  }
  class Cache {
    -Map entries
    +get(key) string
    +put(key, val) void
  }
  MarkdownPipeline ..> MermaidHydrator : emits .md-mermaid
  MermaidHydrator --> Cache : caches per theme
```

## 5. Entity-Relationship Diagram

```mermaid
erDiagram
  PROJECT ||--o{ SESSION : contains
  SESSION ||--o{ MESSAGE : has
  MESSAGE ||--o{ ATTACHMENT : includes

  PROJECT {
    string id PK
    string path
    string name
  }
  SESSION {
    string file PK
    string title
    datetime updated_at
  }
  MESSAGE {
    string role
    string content
  }
```

## 6. Gantt Chart

```mermaid
gantt
  title Release Schedule
  dateFormat YYYY-MM-DD
  section Backend
    SSE bridge & RPC      :done,    b1, 2026-01-01, 5d
    Security test suite   :done,    b2, after b1, 4d
  section Frontend
    LaTeX math (KaTeX)    :done,    f1, 2026-01-06, 3d
    Mermaid diagrams      :active,  f2, after f1, 4d
```

## 7. Git Graph

```mermaid
gitGraph
  commit id: "init"
  commit id: "sanitizer"
  branch feature/math
  checkout feature/math
  commit id: "katex"
  commit id: "dos-caps"
  checkout main
  merge feature/math
  branch feature/mermaid
  checkout feature/mermaid
  commit id: "lazy-svg"
  checkout main
  merge feature/mermaid
```

## 8. Pie Chart

```mermaid
pie showData
  title Time Spent in a Typical Session
  "Reading code" : 35
  "Editing files" : 25
  "Running tests" : 20
  "Reviewing diffs" : 20
```

## 9. Mindmap

```mermaid
mindmap
  root((Markdown UI))
    Formatting
      GFM tables
      Alerts
      YAML frontmatter
    Math
      Inline KaTeX
      Display blocks
    Diagrams
      Flowchart
      Sequence
      State & ER
      Gantt & Git
```

## 10. Timeline

```mermaid
timeline
  title Rendering Pipeline Milestones
  Core : marked + highlight.js + DOMPurify
       : GitHub alerts & anchor slugs
  Math : KaTeX two-pass placeholder sanitizer
       : Tokenizer DoS bounds
  Diagrams : Lazy-loaded Mermaid 13
           : SVG scrub + theme cache
```
