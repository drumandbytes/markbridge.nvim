# How it works

markbridge is a small HTTP server inside Neovim plus a static page. There is no separate process, no Node and no build step.

```mermaid
sequenceDiagram
  participant B as Browser page
  participant S as Server (inside Neovim)
  participant N as Neovim buffer
  B->>S: GET /state?tick=…
  S->>N: read lines and changedtick
  S-->>B: lines (or "same")
  Note over B: you edit one block
  B->>S: POST /edit {tick, s, e, old, lines}
  S->>N: nvim_buf_set_lines (if tick and old still match)
  S-->>B: ok, or 409 with fresh state
```

## Pieces

| Path | Role |
| --- | --- |
| `lua/markbridge/init.lua` | Config, commands, buffer state, the API handlers, the file watcher, conflict resolution |
| `lua/markbridge/server.lua` | The TCP/HTTP server on `127.0.0.1`: parsing, static files, images, size limits |
| `lua/markbridge/merge.lua` | The three-way merge (pure functions on line lists) |
| `lua/markbridge/health.lua` | `:checkhealth markbridge` |
| `plugin/markbridge.lua` | The `:Markbridge` command |
| `web/core.js` | Markdown to DOM and back: block ranges, escaping, tables, conversions. No UI, no network, so it runs under node in the tests |
| `web/app.js` | The page: polling, editing, toolbar, menus, dialogs, the markdown source panel |
| `web/layout.js` | The pane tree of the HTML view: tabs, splits, drag and drop, dividers. Knows nothing about markbridge |
| `web/app.css` | Styles, with tokens for light and dark |
| `web/mermaid.js` | Loads Mermaid as a module and registers the icon sets |
| `web/theme.js` | Applies the saved theme before first paint |
| `web/index.html` | The page skeleton |
| `vendor/` | markdown-it, KaTeX, highlight.js, Mermaid, github-markdown-css, pinned and checksummed |

## The block model

markdown-it reports the source line range of every block. `core.js` adds those ranges to the rendered elements (`data-s` start, `data-e` end) and decides which blocks are editable (`kind`): top-level and nested paragraphs, `#` headings, list items (a parent item edits only its own lines, before its nested list), tables, closed fenced code, `$$` blocks and top-level HTML blocks (edited as raw source; they render in a script-less sandboxed iframe, so their markup never runs in the page's own origin).

When you edit a block, `core.js` converts just that element's DOM back to markdown (`build`), keeping the line prefix (list marker, quote `>`, indent) of the original. The page then sends the old lines and the new lines for that range. Everything outside the range is never touched. Reference links, autolinks, reference images and footnote references keep their source in a `data-m` attribute, like math, so editing the text around them writes them back unchanged. Constructs that still cannot be rebuilt faithfully (inline footnotes, footnote and definition-list bodies, nested HTML blocks, nested indented code) are not made editable.

### HTML files

`scanHtml` in `core.js` walks the source once and records each element's tag range, adding `data-mb="<index>"` to every start tag before the text goes into the preview iframe. The browser's own parse (implied tags and all) then gives back elements that carry their index. `htmlEditable` picks the outermost elements holding only text and inline markup with an explicit end tag; an edit replaces that element's content range and sends the changed lines through the same `/edit` as markdown. Stylesheets linked from the page are opened with `POST /open` as nvim buffers; `?x=<id>` addresses them on `/state`, `/edit` and `/save`, and `GET /<file>.css` serves the buffer when one is open.

### Panes and the source panel

`layout.js` keeps a tree: a pane is `{ t: 'p', tabs, on }` and a split is `{ t: 's', d: 'row' | 'col', kids, w }`. After every change `tidy` drops empty panes, unwraps a split with one child and merges a split into a parent that splits the same way; `reconcile` drops tabs that no longer exist and homes new ones. The DOM is rebuilt only when the shape of the tree changes. A reparented iframe reloads, so the host passes an `onMount` callback that shows the file again. Tabs move with pointer events, with drop zones on the outer 28% of a pane. The tree is saved in `localStorage`.

In markdown mode the page keeps scrolling with the window, so the source panel is a plain element docked to the right or bottom edge, and the page makes room with a CSS variable. It edits the buffer through the same `/edit` path as a block.

### Safari

WebKit delivers no events to a frame whose sandbox forbids scripts. In Safari the HTML preview is therefore read-only unless `safari_edit` (config) or the toolbar switch (stored in `localStorage`, and it wins over the config) is on. Then the frame gets `sandbox="allow-same-origin allow-scripts"` and `<meta http-equiv="Content-Security-Policy" content="script-src 'none'">` first in the document, so editing works and no script runs. Markdown HTML blocks in Safari get `pointer-events: none` and the wrapper takes the click.

## The protocol

All requests except the static files need the session token in an `X-Token` header, and a `Host` of our own origin. The page's own response sets an `HttpOnly`, `SameSite=Strict` cookie (`mb<port>=<token>`); images, stylesheets and fonts from the file's folder, which the preview frame fetches without being able to send a header, need that cookie instead.

| Request | Does |
| --- | --- |
| `GET /` | The page (needs `?t=<token>`); the file name goes into `<title>` |
| `GET /web/…`, `GET /vendor/…` | Static assets, whitelisted directories only |
| `POST /open`, `POST /remote` | Open a local stylesheet as a hidden-window buffer; fetch a read-only copy of a remote one named in the page |
| `GET /<image or css or font>` | With the cookie: images, stylesheets and fonts from the previewed file's folder; a stylesheet open in nvim is served from the buffer, not the disk |
| `GET /state?tick=&id=&deps=` | The buffer (or `same`), plus filetype, theme, cursor line, `modified`, `disk_changed`; `deps` (comma-separated stylesheet paths) gets back a version per path that changes with the buffer or the file |
| `POST /edit` | Replace `lines[s, e)` with `lines` if `tick`, buffer id and `old` still match; else 409 with the fresh state |
| `POST /cursor` | Move the Neovim cursor to a line |
| `POST /undo`, `POST /refresh` | Neovim undo and redo; re-read the file when the buffer is clean |
| `POST /save` | `:write` (refused for a nameless buffer or a file changed on disk) |
| `POST /image` | Save a pasted image under `images_dir` |
| `GET /merge`, `GET /diff`, `POST /resolve` | The disk-conflict flow |

## Keeping the two sides in step

- The page polls `/state` twice a second with the buffer's `changedtick`; nothing is pushed.
- An edit carries the tick it was made against. If Neovim changed since, the server answers 409 with the fresh buffer. The page then looks for the edited block's old lines in it: found means the edit is re-applied there, not found means the conflict dialog.
- A directory watcher on the file's folder (a file watch would die when a tool replaces the file by rename) runs `:checktime`. A clean buffer reloads; a modified one is flagged.
- For the flagged case markbridge keeps the file as Neovim last read or wrote it per buffer (`BufReadPost`, `BufWritePost`, `FileChangedShellPost`), and `merge.lua` runs a classic diff3 with `vim.diff` hunks: changes from the base to each side, clustered where they overlap. Only clusters where the two sides differ become conflicts.

## Testing

- `npm test`: the conversion logic under jsdom, with unedited round trips for every supported construct.
- `nvim --headless -u NONE -l test/merge_spec.lua`: the merge.
- `nvim --headless -u NONE -l test/server_spec.lua`: the server end to end against a real buffer, with curl.
- `npm run e2e`: about 180 checks per browser in real browsers against a real headless Neovim (Chromium, Firefox, Safari), and `test/e2e/docker.sh` for the same on Linux. See `TESTING.md`.
- `TESTING.md` also has what is still checked by hand.
