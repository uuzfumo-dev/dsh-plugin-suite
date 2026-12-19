# dsh-pdf-snip

A lightweight DeepSeek Harness (DSH) browser plugin that lets you drag-select any region on sidebar **PDF** and **Office-to-PDF** (`.doc`, `.docx`, `.ppt`, `.pptx`) previews and send it directly to the session composer as an **image attachment** plus a **page reference chip** (e.g. `@notes.pdf p.12`).

## Features

- **Toolbar button on PDF & Office previews**: Registered into `sidebar.right.tab.document.actions` (does not conflict with Office's missing-font warning action).
- **Direct canvas region capture**: Crops at the full backing-store resolution of the rendered PDF.js `<canvas>` (Retina / zoom aware), including automatic vertical stitching when a selection spans multiple pages (`p.12-13`).
- **One-step composer delivery**:
  - Attaches the PNG via `conversation.createDrafts` + `conversation.input.for(actx).addAttachments`.
  - Inserts a structured page reference chip (`@filename.pdf p.12`, serialized to `[relative/path.pdf p.12]` for the model) without disturbing existing chips or claimed `/command` tokens.
  - Automatically falls back to copying the PNG to the clipboard when the composer is unavailable, locked, or read-only.
- **Smooth overlay interaction**: Scroll wheel passes through while idle, live page & pixel dimensions badge while dragging, `Esc` or right-click cancels, auto-dismisses when switching tabs or collapsing the sidebar.

## Development

```bash
npm install
npm run check
```
