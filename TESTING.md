# Testing

## Automated

`npm test` covers the markdown/DOM conversion (unedited round trips for
every supported construct, edits, escaping, tables, quotes, lists, tasks, emoji, math) and
`test/server_spec.lua` covers auth, state, edits, conflicts, undo, file-watcher reload,
protection of unsaved buffers, and retargeting. Both run in CI.

### Browsers

`npm run e2e` drives real browsers with real mouse and keyboard input against a real
headless Neovim, and checks the buffer and the files on disk. It covers editing, the block
menu, tables, lists, conflicts and Resolve, images, remote and local stylesheets, HTML
files, the pane layout, the markdown source panel, following links and the Safari editing
switch. It runs about 440 checks per browser. CI runs it for Chromium and Firefox on Linux (`e2e`, two parts each) and for Safari on macOS (`e2e-safari`, three parts), all part of the required check; Brave stays local. A newer push to a pull request cancels the run in progress.

```sh
npm ci
npm run e2e                           # every browser that is installed
npm run e2e -- firefox --only layout  # one browser, cases whose name contains "layout"
npm run e2e -- safari --part 2/3      # every third case, starting at the second, as CI runs it
```

Each run ends with the 15 slowest cases. Chromium and Firefox start one browser per job (`--jobs`, by default half the CPUs, at most 4) and give every case a fresh private context, with its own storage and tabs. Safari has no private contexts over WebDriver and one keyboard focus: it runs one case at a time, each in a new automation session. A run fails if it ran no cases, and with `--part` also if the browser is not installed.

- **Chromium:** Brave or Chrome is found in the usual places; set `BRAVE` to point at another.
- **Firefox:** set `FIREFOX` to a binary, or install a throwaway one and set `FIREFOX_DIR`:
  `npx @puppeteer/browsers install firefox@stable --path DIR`.
- **Safari:** run `sudo safaridriver --enable` once and tick *Allow remote automation* in
  Safari's Develop menu. Quit Safari and `pkill safaridriver` before a run if a previous
  one was interrupted: a stale session loses localStorage and fails the "remembered" cases.
  Keep the screen unlocked and leave the window alone: with no keyboard focus, typing and saving
  fail. A run with a locked screen stops and says so. A run also warns when Safari loses `localStorage`
  between script calls; its failures are then not to be trusted.
  If the first session of a run fails because safaridriver timed out while connecting to Safari,
  the run starts one new driver and tries once more, and prints a `::warning::` line. Test cases
  are never retried. With `CI` set, safaridriver runs with `--diagnose`, and a failed `e2e-safari`
  job uploads `~/Library/Logs/com.apple.WebDriver/` as `safaridriver-logs-<part>`. `npm test`
  checks this start-up against a stand-in driver named by `SAFARIDRIVER`, without opening Safari.
- `E2E_DEBUG=1` shows Neovim's output.
  `--shots DIR` saves a screenshot per case.

### Writing a case

Wait for the thing you need, not for a time:

- `until(fn)` polls until `fn` is truthy.
- `settled(b)` waits until a poll of the page finds nothing new: every edit has reached nvim and the page is drawn from its buffer. It cannot finish while a raw-source editor or an empty new block is open.
- A fixed `sleep` is only for checking that something does *not* happen (a click opens no tab), or for a pause that is part of the scenario.
- A case that fails now and then gets its cause fixed, not a longer timeout or a retry.

### Linux

`test/e2e/docker.sh [browser ...]` builds an image (Debian, Chromium, Firefox ESR, Neovim
from the release tarball), copies the repo in, and runs the unit tests, both Lua specs and
the browser suite (default: Chromium and Firefox). It needs Docker; on macOS, Colima works
and `colima start --cpu 4` makes it much faster than the default single CPU.

A rare miss in the file-watcher check (about 1 in 1000 in a container, 0 in 1500 runs on macOS)
most likely comes from Neovim's own modification-time check on Linux, not from markbridge: a manual
`:checktime` did not recover the missed change. The spec waits
300 ms after its own `:write` to avoid it.

## By hand

`contenteditable` behaves differently per browser, so before a release run this checklist
in Chrome, Safari and Firefox against a sample file
with a heading, a two-line paragraph, a list with a task item, a blockquote, a table, a
mermaid block and some math:

- [ ] Type in a paragraph, a heading, a list item, a quote, a table cell: buffer updates in about 0.5 s
- [ ] Cmd/Ctrl+B and I produce `**` and `*`; paste inserts plain text
- [ ] Enter in the middle of a paragraph splits it; at the end of a list item opens a new item; at the end of a paragraph opens an empty block that is written on the first keystroke
- [ ] Tab / Enter move between table cells; Shift+Tab goes back
- [ ] Table buttons (+/- row, +/- col) and Tab in the last cell change the table; column alignment stays with its column
- [ ] Click a code block, a mermaid diagram and a `$$` block: the source opens, edits reach nvim, Esc re-renders
- [ ] Frontmatter field edits reach nvim; list-valued fields stay read-only
- [ ] Block handle: move up/down, delete, turn into, insert below (all kinds), each one undo step in nvim
- [ ] Conflicts: edit a block in the page while nvim changes another (merged), then the same one (dialog, all three buttons); change the file on disk with unsaved edits in a different place (merges cleanly) and in the same place (conflict: mine / theirs / both), then keep mine / use the file's
- [ ] Save: button and Cmd/Ctrl+S write the file, the tab dot clears; refused (with a message) when the file changed on disk
- [ ] Top bar: B/I/S/code/link on a selection, ¶/H1-H3, lists, undo/redo (also Cmd/Ctrl+Z), refresh, help panel (Esc closes)
- [ ] The opened URL is `markbridge.localhost:<port>` and loads in each browser (Safari included); tab shows the file name and the favicon
- [ ] Theme: Auto follows the OS both ways, Light and Dark force it, the choice survives a reload, `:Markbridge theme X` is adopted by an open page, mermaid and code colours follow
- [ ] Shortcuts: Cmd/Ctrl+Alt+1..6 and 0, Shift+7/8/9, E, K, Shift+X
- [ ] Paste a screenshot into a paragraph: file appears under assets/, image shows, markdown link written
- [ ] Click a block: the nvim cursor moves to its first line
- [ ] Clicking a checkbox toggles `[ ]` / `[x]`
- [ ] Cmd/Ctrl+click a web, local and `#heading` link: dialog with the full target, Cancel opens nothing, a plain click edits
- [ ] HTML file (`:Markbridge` on an .html buffer with a linked local stylesheet, an `@import`, and an https stylesheet): text edits in the preview reach the source and leave other lines alone; Enter makes `<br>`; paste is plain; CSS tabs appear, edits there restyle the preview; edit the CSS in nvim (unsaved) and the preview follows; the remote tab is locked and *Load a read-only copy* works; Save writes both files
- [ ] A raw `<img onerror=…>` or `javascript:` link in a markdown paragraph does nothing (check the console for a CSP message)
- [ ] IME composition (for example Japanese or Chinese input) does not split or commit mid-composition; Cmd/Ctrl+S while still composing saves without the uncommitted text, which reaches nvim afterwards
- [ ] Backspace at the start and end of a block does not merge or delete neighbours
- [ ] Edit in nvim while the page is open: the page follows; edit on the page and in nvim at once: the page reports "nvim changed first"
- [ ] `:checktime` flow: change the file from another process; the page updates. Repeat with unsaved nvim edits: nvim keeps them and the page shows a notice
- [ ] Restart nvim with the page open: the page says it is reconnecting, then stopped
- [ ] HTML view panes: drag the source tab to an edge of the preview (splits), to another pane's tab bar (moves), drag a divider, hide and show the source, reset; reload keeps the layout
- [ ] Markdown source panel: beside, under, hide, resize by dragging the edge, double-click resets; typing in it reaches nvim and the page re-renders
- [ ] Safari links: Cmd+click a web link and press Open (the new tab must not be blocked), then with "do not ask again" on, Cmd+click opens it straight away
- [ ] Safari links: Cmd+click a local link and a `#anchor`; Escape closes the question
- [ ] Safari links: Shift, Option and middle click and Enter on a focused link all ask
- [ ] Safari links, rendered HTML page with editing both off and on, and a raw HTML block: try Cmd+click and plain click on a link; note anything that opens without asking
- [ ] Safari: the rendered HTML page is read-only with a note by default; the pencil button allows editing, survives a reload, and a `<script>` in the page still does nothing

### Nothing typed is lost

Press the key or button straight after the last character, without waiting. Then check the file on
disk (save) or the buffer (undo, refresh). Run it in Safari too.

- [ ] Safari: type a bracketed frontmatter value, pause, continue: the text stays in that field
- [ ] Cmd/Ctrl+S in a paragraph, a table cell and a new block opened with Enter
- [ ] Cmd/Ctrl+S in the markdown source panel, a code block, a frontmatter field
- [ ] Cmd/Ctrl+S in an HTML file: the rendered page (Safari: with editing allowed), the source tab, a stylesheet tab
- [ ] Type in the source panel and click undo: the words go, and redo brings them back
- [ ] Type in the source panel and click refresh: the words stay
- [ ] Edit the comment on `draft: true # wip`: it stays a comment
- [ ] HTML preview: Shift+Enter or Enter in a heading, then type in a list item, save: both stay
- [ ] Type in a paragraph, then in the source panel, save: both stay
- [ ] Two frontmatter fields one after the other: both stay; `One: x # y` in a title is written in quotes
- [ ] The hide-source button lights up and goes out; in Safari the pencil button is lit while editing is allowed
- [ ] Cmd/Ctrl+S, then keep typing in a stylesheet, the source panel and a new block (Enter): all stays
- [ ] A frontmatter value in quotes shows its quotes after a redraw; typing after the closing quote keeps them as literal text
