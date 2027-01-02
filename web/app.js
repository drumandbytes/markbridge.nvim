(() => {
  const C = window.MBCore;
  // taken out of the DOM so no document CSS can select it, and out of the address so no Referer carries it
  const meta = document.querySelector('meta[name=mb-token]');
  const T = meta && meta.content;
  meta?.remove();
  history.replaceState(null, '', location.pathname + location.hash);
  const H = { 'X-Token': T };
  const doc = document.getElementById('doc'), bar = document.getElementById('bar');

  let tick = -1, bufId = -1, lines = [], name = '', cursor = 0, lastCursor = 0;
  let pending = null, inflight = false, queue = Promise.resolve(), fails = 0;
  let ghost = null, rawEdit = null, ft = 'markdown', srcDirty = false;

  // Edits typed but not sent yet: key -> the debounce timer and what it will do.
  const waiting = new Map();
  const drop = key => { const w = waiting.get(key); if (w) { clearTimeout(w.t); waiting.delete(key); } return w; };
  const now = key => drop(key)?.run();
  const later = (key, ms, run) => { drop(key); waiting.set(key, { run, t: setTimeout(now, ms, key) }); };

  const md = window.markdownit({
    html: true,
    highlight: (str, lang) => {
      if (lang && hljs.getLanguage(lang)) { try { return hljs.highlight(str, { language: lang }).value; } catch {} }
      return '';
    },
  });
  C.install(md, { emoji: (window.markdownitEmoji || {}).full || window.markdownitEmoji, katex: window.katex, footnote: window.markdownitFootnote, deflist: window.markdownitDeflist });

  // ---- theme: auto follows the OS; light/dark force it. The choice is kept per browser and the
  // default comes from the nvim config (`theme`), adopted again whenever that config changes.
  const MODES = ['auto', 'light', 'dark'];
  const osDark = matchMedia('(prefers-color-scheme: dark)');
  const keep = {
    get: k => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  };
  let mode = MODES.includes(keep.get('markbridge-theme')) ? keep.get('markbridge-theme') : 'auto';
  const resolved = () => (mode === 'auto' ? (osDark.matches ? 'dark' : 'light') : mode);
  // Mermaid's own dark theme paints dark nodes on a dark page. Use its neutral base theme with the page's tokens,
  // so nodes get a distinct fill and border and text and lines keep their contrast in both themes.
  const mermaidInit = () => {
    if (!window.mermaid) return; // module did not load (old browser, missing file): everything else still works
    const v = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
    mermaid.initialize({
      startOnLoad: false, securityLevel: 'strict', theme: 'base',
      themeVariables: {
        darkMode: resolved() === 'dark', background: v('--paper'), fontFamily: v('--font-ui'),
        primaryColor: v('--on'), primaryTextColor: v('--ink'), primaryBorderColor: v('--ring'),
        secondaryColor: v('--paper-2'), tertiaryColor: v('--paper-2'), lineColor: v('--muted'), textColor: v('--ink'), nodeTextColor: v('--ink'), edgeLabelBackground: v('--paper'),
      },
    });
  };
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  mermaidInit();

  const status = (s, warn) => { bar.textContent = s; bar.className = warn ? 'warn' : ''; };
  let noted = 0;
  const note = s => { status(s, true); noted = Date.now() + 4000; }; // a warning the next poll must not overwrite at once

  const hl = document.createElement('style');
  document.head.append(hl);
  const setHl = async () => {
    const f = resolved() === 'dark' ? 'github-dark' : 'github';
    try { hl.textContent = await (await fetch(`/vendor/highlight/${f}.min.css`)).text(); } catch {}
  };

  function applyTheme(rerender) {
    document.documentElement.dataset.theme = resolved();
    const b = document.querySelector('[data-f="theme"]');
    if (b) b.textContent = { auto: 'Auto', light: 'Light', dark: 'Dark' }[mode];
    mermaidInit();
    setHl();
    if (rerender && !pending && !rawEdit) render(); // diagrams are drawn with the theme's colours
  }
  osDark.addEventListener('change', () => { if (mode === 'auto') applyTheme(true); });
  function setMode(m, remember = true) {
    mode = MODES.includes(m) ? m : 'auto';
    if (remember) keep.set('markbridge-theme', mode);
    applyTheme(true);
  }

  // Page for an HTML block or file: the app's own light/dark choice, github styles, no scripts.
  const frameDoc = (body, bare) => `<!DOCTYPE html><html data-theme="${resolved()}"><head><meta charset="utf-8">`
    + (bare ? '' : `<link rel="stylesheet" href="/vendor/github-markdown.themed.css"><style>body{margin:0;background:transparent}</style>`)
    + `</head><body${bare ? '' : ' class="markdown-body"'}>${body}</body></html>`;

  function sizeFrame(f) {
    const d = f.contentDocument;
    if (d && d.body) f.style.height = d.documentElement.scrollHeight + 'px';
  }

  // Links keep their address, so every ordinary way of following one is cancelled here, in the page and each
  // frame document; only linkClick follows, after asking. Deliberate browser actions (context menu, a drag to
  // the tab bar) are left alone.
  function guard(node) { // an element, not a document: <img name="addEventListener"> replaces a document's method
    const on = (type, fn) => node.addEventListener(type, fn, true);
    const follow = ev => { if (linkClick(ev)) ev.stopPropagation(); };
    on('click', follow);
    on('auxclick', ev => { if (ev.button === 1) follow(ev); });
    on('mousedown', ev => { if (ev.button === 1 && linkAt(ev)) ev.preventDefault(); }); // autoscroll, paste
    on('keydown', ev => { if (ev.key === 'Enter' && /^(a|area)$/.test(ev.target.localName)) follow(ev); });
    on('submit', ev => ev.preventDefault()); // a form without action submits to the page itself
    on('load', ev => { if (/^i?frame$/.test(ev.target.localName) && ev.target !== pv) open(ev.target); }); // frames in a document
  }

  // A frame in a document, once loaded: usable only if the guard is on it. Not a served SVG (its own sandbox), not
  // in Safari (a script-less frame gets no events there), and one inside a shadow root never gets this far.
  function open(f) {
    const root = !SAFARI && f.contentDocument?.documentElement;
    f.toggleAttribute('inert', !root);
    if (!root) return;
    guard(root);
    for (const n of root.querySelectorAll('iframe, frame')) open(n); // they loaded before their parent did
  }

  // Loads an empty page, then moves the parsed nodes in, so nothing waits on an image before the guard is on.
  function load(f, html, ready, csp = '') {
    const src = new DOMParser().parseFromString(html, 'text/html');
    C.box(src);
    f.onload = () => {
      const d = f.contentDocument;
      if (!d) return;
      d.replaceChild(d.importNode(src.documentElement, true), d.documentElement);
      guard(d.documentElement);
      ready(d);
    };
    f.srcdoc = `<!DOCTYPE html><html><head>${csp}</head></html>`;
  }

  function drawFrame(f, src) {
    if (SAFARI) f.style.pointerEvents = 'none'; // no events reach a script-less frame in WebKit: the wrapper takes the click
    load(f, frameDoc(src), d => {
      sizeFrame(f);
      new ResizeObserver(() => sizeFrame(f)).observe(d.documentElement);
      d.documentElement.addEventListener('load', () => sizeFrame(f), true); // images and stylesheets arrive after the frame's own load
      d.documentElement.addEventListener('click', () => {
        const raw = f.closest('.mb-raw');
        if (raw && !getSelection().toString()) editRaw(raw);
      });
    });
  }

  // ---- html files: a page you edit in place, next to its source and stylesheets ---------------------
  // The preview is a script-less sandboxed iframe. Elements whose content is text with inline markup become
  // editable in it; an edit rewrites only that element's content in the source (C.scanHtml keeps the map).
  // Everything the page can't map back faithfully stays read-only there and is edited in the source pane.
  const file = document.getElementById('file');
  const pv = document.createElement('iframe'), pvWrap = document.createElement('div');
  pv.setAttribute('sandbox', 'allow-same-origin'); pv.title = 'Preview'; pvWrap.className = 'vw';
  const vnote = document.createElement('div');
  vnote.className = 'note'; vnote.hidden = true;
  pvWrap.append(vnote, pv);
  let shownSrc = null, viewMap = [], depVer = {}, viewEl = null, viewDoc = null;
  let viewQ = 0, redraw = false; // preview edits not done yet, and a redraw held back for them
  const css = {}; // stylesheet path or URL -> { id, tick, lines, modified, imports } (local) | { remote, text } | { missing }
  let remoteMode = 'ask', safariEdit = false;
  const SAFARI = /^((?!chrome|chromium|android).)*safari/i.test(navigator.userAgent);
  // WebKit delivers no events to a frame whose sandbox forbids scripts, so editing there needs allow-scripts.
  // The meta CSP, first in the document, then blocks every script, inline handler and eval in the user's page.
  const noScripts = '<meta http-equiv="Content-Security-Policy" content="script-src \'none\'">';
  // One editor (note + textarea) per source tab; tab ids are 'src' and 'css:<path or url>'.
  const eds = {};
  const ed = id => eds[id] || (eds[id] = (() => {
    const el = document.createElement('div'), note = document.createElement('div'), ta = document.createElement('textarea');
    el.className = 'ed'; note.className = 'note'; note.hidden = true; ta.spellcheck = false; ta.setAttribute('aria-label', id === 'src' ? 'HTML source' : id.slice(4));
    ta.addEventListener('input', () => onSrcInput(id));
    el.append(note, ta);
    return { el, ta, note };
  })());
  const cid = k => 'css:' + k;
  let L = null;
  const tabList = () => [{ id: 'view', label: 'Preview', title: 'Rendered page' }, { id: 'src', label: name || 'HTML', title: 'HTML source' }].concat(Object.keys(css).map(k => ({
    id: cid(k), mark: css[k].modified,
    label: css[k].remote ? '🔒 ' + k.replace(/^https?:\/\//, '') : k,
    title: css[k].remote ? 'Remote stylesheet (read-only)' : css[k].missing ? 'Not found next to the HTML file' : k,
  })));
  const mkLayout = () => Layout.create({
    root: file, key: 'markbridge-layout-html', main: 'view', tabs: tabList,
    body: id => id === 'view' ? pvWrap : ed(id).el,
    preset: ids => { const rest = ids.filter(t => t !== 'view'); return rest.length ? { t: 's', d: 'row', w: [1, 1], kids: [{ t: 'p', tabs: ['view'], on: 'view' }, { t: 'p', tabs: rest, on: rest[0] }] } : { t: 'p', tabs: ['view'], on: 'view' }; },
    onMount: id => { if (id === 'view') { shownSrc = null; if (ft === 'html') showFile(lines.join('\n')); } },
  });

  const LOCAL = h => !/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(h);
  const cleanHref = h => h.split(/[?#]/)[0];
  const dirty = () => modified || Object.values(css).some(c => c.modified);

  // What each source pane last had in common with the buffer: its own edit is the difference from this, not from `lines`.
  let srcBase = '', mdBase = '';
  // That edit, moved down or up past changes made to the buffer above it meanwhile.
  function paneDiff(base, v) {
    const a = base.split('\n'), d = C.diffLines(a, v.split('\n')), u = d && C.diffLines(a, lines);
    if (u && d.s >= u.e) { const by = u.lines.length - u.old.length; d.s += by; d.e += by; }
    else if (u && !d.old.length && d.s > u.s) { d.s--; d.old = [a[d.s]]; d.lines.unshift(a[d.s]); } // an insertion needs a line the server can check
    return d;
  }

  // Replace a pane's text, keeping the caret on the characters it was between.
  function setPane(ta, text) {
    const v = ta.value, [a, b] = [ta.selectionStart, ta.selectionEnd], n = Math.min(v.length, text.length);
    let p = 0, q = 0;
    while (p < n && v[p] === text[p]) p++;
    while (q < n - p && v[v.length - 1 - q] === text[text.length - 1 - q]) q++;
    const at = x => (x <= p ? x : x >= v.length - q ? x + text.length - v.length : Math.min(x, text.length - q));
    ta.value = text;
    ta.setSelectionRange(at(a), at(b));
  }

  function syncSource() {
    if (waiting.has('src')) return; // never over typed text
    const src = ed('src').ta, text = lines.join('\n');
    if (src.value !== text) setPane(src, text);
    srcBase = text;
  }

  function renderFile() {
    doc.hidden = true; file.hidden = false;
    fh.hidden = fmenu.hidden = true; // its block may have moved
    syncSource();
    if (!L) L = mkLayout();
    L.render();
    showFile(lines.join('\n'));
    drawTabs();
    updateBar(); // the layout, and whether its source is hidden, exists only now
  }

  function showFile(text) {
    if (text === shownSrc) return;
    shownSrc = text;
    viewDoc = null; redraw = false; // edits still held by the old document have stale element numbers
    const { els, aug } = C.scanHtml(text);
    viewMap = els;
    const y = pv.contentWindow ? pv.contentWindow.scrollY : 0;
    vnote.hidden = true;
    pv.setAttribute('sandbox', SAFARI && safariEdit ? 'allow-same-origin allow-scripts' : 'allow-same-origin');
    load(pv, aug, d => {
      wireView(y, text, els);
      discoverCss();
      // the height the old position needs may only come with the stylesheets and images
      d.addEventListener('load', () => { if (d.defaultView.scrollY < y) d.defaultView.scrollTo(0, y); }, { capture: true, signal: scrolled(d) });
    }, SAFARI && safariEdit ? noScripts : '');
  }

  const scrolled = d => { // aborts once the user scrolls for themself
    const c = new AbortController();
    for (const t of ['wheel', 'mousedown', 'keydown']) d.addEventListener(t, () => c.abort(), { once: true });
    return c.signal;
  };

  function toggleSafariEdit() {
    safariEdit = !safariEdit;
    keep.set('markbridge-safari-edit', safariEdit ? '1' : '0');
    shownSrc = null;
    if (ft === 'html') showFile(lines.join('\n'));
    updateBar();
  }

  function wireView(y, src, els) { // what this document was drawn from; lines may have moved on while it loaded
    const d = pv.contentDocument;
    if (!d || !d.body) return;
    viewDoc = d; drawn.set(d, els.length);
    pv.contentWindow.scrollTo(0, y);
    const st = d.createElement('style'); // preview chrome only: never part of the source
    st.textContent = '[contenteditable="true"]{cursor:text;outline-offset:2px}[contenteditable="true"]:hover{outline:1px dashed #4493f8}[contenteditable="true"]:focus{outline:2px solid #4493f8}';
    d.head.append(st);
    if (SAFARI && !safariEdit) {
      vnote.hidden = false;
      vnote.replaceChildren(document.createTextNode('Safari cannot edit the rendered page safely, so it is read-only here. Edit the source pane, use another browser, or '));
      const on = document.createElement('button');
      on.textContent = 'allow editing (scripts stay blocked)';
      on.addEventListener('click', () => toggleSafariEdit());
      vnote.append(on);
      return;
    }
    for (const el of d.querySelectorAll('[data-mb]')) {
      if (!C.htmlEditable(el, els)) continue;
      el.contentEditable = 'true';
      sent.set(el, inner(src, els[+el.dataset.mb]));
    }
    wireEditing(d);
    d.addEventListener('input', ev => {
      const el = ev.target.closest && ev.target.closest('[contenteditable="true"]');
      if (!el) return;
      viewEl = el; srcDirty = true;
      later(el, 400, () => commitView(el));
    });
    d.addEventListener('keydown', ev => {
      if (ev.metaKey || ev.ctrlKey) {
        const k = ev.key.toLowerCase();
        if (k === 's') { ev.preventDefault(); save(); }
        else if (k === 'z') { ev.preventDefault(); nvimUndo(ev.shiftKey ? 'redo' : 'undo'); } // nvim's history, like everywhere else
        else if (k === '/') { ev.preventDefault(); toggleHelp(); }
      } else if (ev.key === 'Enter' && !ev.isComposing && ev.target.isContentEditable) {
        ev.preventDefault(); // a line break, not the <div> the browser would invent
        d.execCommand('insertLineBreak');
      } else if (ev.key === 'Escape') ev.target.blur();
    });
    d.addEventListener('paste', ev => {
      if (!ev.target.isContentEditable) return;
      ev.preventDefault();
      d.execCommand('insertText', false, ev.clipboardData.getData('text/plain'));
    });
    d.addEventListener('click', ev => {
      const el = ev.target.closest && ev.target.closest('[data-mb]');
      if (el && viewMap[+el.dataset.mb] && bufId >= 0) {
        const line = C.lineOf(shownSrc, viewMap[+el.dataset.mb].s) + 1;
        fetch('/cursor', { method: 'POST', headers: H, body: JSON.stringify({ id: bufId, line }) }).catch(() => {});
      }
    });
  }

  const drawn = new WeakMap(); // document -> how many elements it was drawn with
  const sent = new WeakMap(); // element -> its source as drawn or last sent
  const inner = (t, m) => m && t.slice(m.openEnd, m.closeS);
  function commitView(el) {
    viewQ++;
    queue = queue.then(async () => {
      try {
        if (!el.isConnected) return;
        const text = lines.join('\n'), info = viewMap[+el.dataset.mb];
        const old = el.ownerDocument !== viewDoc; // redrawn meanwhile: fine while the element is still the same one
        // On the current page too: it may have been drawn before an edit of this element from the old one arrived.
        if ((old && drawn.get(el.ownerDocument) !== viewMap.length) || (text === shownSrc && sent.get(el) !== inner(text, info))) {
          redraw = true;
          return note('the page was redrawn under your edit: not applied');
        }
        if (old) redraw = true;
        if (text !== shownSrc || !info) return status('the source changed under your edit: not applied', true);
        const ns = C.spliceInner(text, info, C.htmlInner(el, text.slice(info.openEnd, info.closeS)));
        const d = C.diffLines(lines, ns.split('\n'));
        if (!d || !(await send(d.s, d.e, d.old, d.lines))) return;
        sent.set(el, inner(ns, C.scanHtml(ns).els[+el.dataset.mb]));
        if (lines.join('\n') !== ns) return renderFile(); // nvim changed it meanwhile: start from its version
        const re = C.scanHtml(ns);
        const same = re.els.length === viewMap.length; // markup added or removed inside: ranges shift, so redraw
        if (!same) { // renumber what follows, so a waiting edit still finds its element; redraw after the last one
          redraw = true;
          const by = re.els.length - viewMap.length;
          // an edit from the old page: renumber the page drawn since then too
          for (const h of new Set([el, viewDoc?.querySelector(`[data-mb="${el.dataset.mb}"]`)])) {
            if (h) for (const o of h.ownerDocument.querySelectorAll('[data-mb]')) if (!h.contains(o) && h.compareDocumentPosition(o) & 4) o.dataset.mb = +o.dataset.mb + by;
          }
        }
        shownSrc = ns; viewMap = re.els;
        syncSource();
      } finally {
        if (!--viewQ && redraw && ![...waiting.keys()].some(k => k.nodeType)) { shownSrc = null; showFile(lines.join('\n')); }
        if (!waiting.has(viewEl)) srcDirty = false;
      }
    });
  }

  // The source pane: the changed lines only, so nvim's undo and cursor stay put.
  function pushSrc() {
    for (const k of [...waiting.keys()]) if (k.nodeType) now(k); // page edits first: the redraw below would drop them
    const v = ed('src').ta.value, base = srcBase;
    srcBase = v;
    queue = queue.then(async () => {
      const d = paneDiff(base, v);
      if (d) { if (await send(d.s, d.e, d.old, d.lines)) syncSource(); else if (srcBase === v) srcBase = base; }
      showFile(lines.join('\n'));
      if (!waiting.has('src')) srcDirty = false;
    });
  }

  async function pushCss(k) {
    queue = queue.then(async () => {
      const c = css[k], ta = ed(cid(k)).ta;
      if (!c) return;
      try {
        const nl = ta.value.split('\n'), d = C.diffLines(c.lines, nl);
        if (!d) return;
        const post = () => fetch(`/edit?x=${c.id}`, { method: 'POST', headers: H, body: JSON.stringify({ tick: c.tick, id: c.id, s: d.s, e: d.e, old: d.old, lines: d.lines }) });
        let r = await post(), j = await r.json();
        if (!r.ok && j.lines.join('\n') === c.lines.join('\n')) { c.tick = j.tick; r = await post(); j = await r.json(); } // only the tick moved, as :write does
        if (r.ok) { c.lines = nl; c.tick = j.tick; c.modified = j.modified; status('synced ' + new Date().toLocaleTimeString()); }
        else { c.lines = j.lines; c.tick = j.tick; ta.value = c.lines.join('\n'); status('nvim changed the stylesheet first: showing its version', true); }
        getImports(c, k);
        showSaved(); drawTabs();
      } catch { status('reconnecting…', true); }
      finally { if (!waiting.has('css:' + k)) srcDirty = false; }
    });
  }

  function onSrcInput(id) {
    srcDirty = true;
    if (id === 'src') later('src', 300, pushSrc);
    else if (css[id.slice(4)] && css[id.slice(4)].id !== undefined) later(id, 300, () => pushCss(id.slice(4)));
  }

  // ---- markdown source panel: the raw text next to (or under) the page, hidden until asked for -----------
  // The page keeps scrolling with the window, so this docks to an edge and the page makes room.
  const msrc = document.createElement('div');
  msrc.id = 'msrc'; msrc.hidden = true;
  msrc.innerHTML = '<div class="mdiv" title="Drag to resize, double-click to reset"></div><div class="ptabs"><button class="mtab" title="The markdown in your Neovim buffer">Markdown source</button></div><textarea spellcheck="false" aria-label="Markdown source"></textarea>';
  document.body.append(msrc);
  const mta = msrc.querySelector('textarea');
  const mpos = (() => { try { return JSON.parse(keep.get('markbridge-msrc')) || {}; } catch { return {}; } })();
  const mset = () => {
    const on = ft === 'markdown' && !!mpos.dock;
    msrc.hidden = !on;
    msrc.dataset.dock = mpos.dock || 'right';
    document.body.classList.toggle('msrc-right', on && mpos.dock === 'right');
    document.body.classList.toggle('msrc-bottom', on && mpos.dock === 'bottom');
    document.documentElement.style.setProperty('--msw', (mpos.w || 480) + 'px');
    document.documentElement.style.setProperty('--msh', (mpos.h || 300) + 'px');
    keep.set('markbridge-msrc', JSON.stringify(mpos));
    if (on) mdSync();
    updateBar();
  };
  // shortcut: a false conflict dialog can open when a key is typed with a page edit and a panel edit both in flight, or on going
  // pane -> page -> pane within ~0.3 s ("Use mine" then reverts the page edit); skip while an edit is queued if it shows up
  const mdSync = () => {
    if (waiting.has('md')) return; // never over typed text
    const text = lines.join('\n');
    if (mta.value !== text) setPane(mta, text);
    mdBase = text;
  };
  function pushMd() {
    for (const k of [...waiting.keys()]) if (k !== 'md') now(k); // page edits first: the render below would drop them
    const v = mta.value, base = mdBase;
    mdBase = v;
    queue = queue.then(async () => {
      try {
        const d = paneDiff(base, v);
        if (!d) return;
        if (await send(d.s, d.e, d.old, d.lines)) render(); else if (mdBase === v) mdBase = base;
      } finally { if (!waiting.has('md')) srcDirty = false; }
    });
  }
  mta.addEventListener('input', () => { srcDirty = true; later('md', 300, pushMd); });
  Layout.drag(msrc.querySelector('.mdiv'), () => e => {
    if (mpos.dock === 'bottom') mpos.h = Math.round(Math.min(innerHeight - 140, Math.max(120, innerHeight - e.clientY)));
    else mpos.w = Math.round(Math.min(innerWidth - 240, Math.max(240, innerWidth - e.clientX)));
    document.documentElement.style.setProperty('--msw', (mpos.w || 480) + 'px'); document.documentElement.style.setProperty('--msh', (mpos.h || 300) + 'px');
  }, () => keep.set('markbridge-msrc', JSON.stringify(mpos)));
  msrc.querySelector('.mdiv').addEventListener('dblclick', () => { delete mpos.w; delete mpos.h; mset(); });

  // ---- block handle, attribute popover and images in the preview -----------------------------------
  // Every action is a source edit made from the element map (C.scanHtml), sent like any other edit; the preview
  // is then redrawn from the new source. Nothing here touches markup outside the element it acts on.
  const fh = document.createElement('div');
  fh.id = 'fhnd'; fh.hidden = true;
  fh.innerHTML = '<button title="Block actions">⋮⋮</button><div class="menu" hidden></div>';
  document.body.append(fh);
  const fmenu = fh.querySelector('.menu');
  const ap = document.createElement('div');
  ap.id = 'ap'; ap.hidden = true;
  document.body.append(ap);
  let fTarget = -1, focusAfter = null, fHide = null;

  const liveEl = i => pv.contentDocument && pv.contentDocument.querySelector(`[data-mb="${i}"]`);
  const hostOf = el => { // what an action applies to: the editing host if inside one, else the nearest mapped element
    let e = el.closest('[contenteditable="true"]') || el;
    while (e && e.dataset.mb === undefined) e = e.parentElement;
    return e && !/^(html|head|body)$/.test(e.localName) ? e : null;
  };

  function placeHandle(el) {
    const r = el.getBoundingClientRect(), p = pv.getBoundingClientRect();
    // Beside the element when the page has a margin there; otherwise just above its top edge, never on top of it.
    const room = r.left >= 30;
    fh.style.top = p.top + Math.max(room ? r.top : r.top - 22, 0) + 'px';
    fh.style.left = Math.max(p.left + 2, p.left + r.left - (room ? 26 : 0)) + 'px';
    fh.hidden = false;
  }

  function applyHtml(ns, focusAt) {
    queue = queue.then(async () => {
      srcDirty = true;
      try {
        if (shownSrc !== lines.join('\n')) return status('the source changed under your edit: not applied', true);
        const d = C.diffLines(lines, ns.split('\n'));
        if (!d || !(await send(d.s, d.e, d.old, d.lines))) return;
        focusAfter = focusAt == null ? null : focusAt;
        shownSrc = null; showFile(lines.join('\n')); syncSource();
      } finally { srcDirty = false; }
    });
  }

  const SIBLING = (el, dir) => {
    for (let e = dir < 0 ? el.previousElementSibling : el.nextElementSibling; e; e = dir < 0 ? e.previousElementSibling : e.nextElementSibling) {
      const m = e.dataset.mb !== undefined && viewMap[+e.dataset.mb];
      if (m && m.e !== undefined) return m;
    }
    return null;
  };

  function menuFor(i) {
    const info = viewMap[i], el = liveEl(i);
    if (!info || !el) return [];
    const closed = info.e !== undefined, t = info.tag, items = [];
    const text = shownSrc;
    if (closed) {
      const up = SIBLING(el, -1), down = SIBLING(el, 1);
      if (up) items.push(['Move up', () => applyHtml(C.swapRanges(text, up, info))]);
      if (down) items.push(['Move down', () => applyHtml(C.swapRanges(text, info, down))]);
      items.push(['Duplicate', () => { const r = C.insertAfter(text, info.e, text.slice(info.s, info.e), info.s); applyHtml(r.src, r.at); }]);
      items.push(['Delete', () => applyHtml(C.removeRange(text, info.s, info.e))]);
      items.push(['Insert paragraph below', () => { const r = C.insertAfter(text, info.e, '<p>New paragraph</p>', info.s); applyHtml(r.src, r.at); }]);
      items.push(['Insert image below…', () => openAttrs({ kind: 'newimg', idx: i })]);
    }
    if (t === 'li' && closed) items.push(['Add list item below', () => { const r = C.insertAfter(text, info.e, '<li></li>', info.s); applyHtml(r.src, r.at); }]);
    if (t === 'tr' && closed) items.push(['Add row below', () => { const r = C.insertAfter(text, info.e, C.blankRow(text.slice(info.s, info.e)), info.s); applyHtml(r.src, r.at); }]);
    if (t === 'td' || t === 'th') {
      const ti = viewMap.findIndex(m => m.tag === 'table' && m.s < info.s && m.e > info.s), col = el.cellIndex;
      const col2 = (op) => { const ns = C.tableColumn(text, viewMap, ti, col, op); if (ns) applyHtml(ns); else status('this table has merged or irregular cells: edit it in the source', true); };
      if (ti >= 0) { items.push(['Add column after', () => col2('add')]); items.push(['Delete column', () => col2('del')]); }
    }
    if (t === 'a') items.push(['Edit link…', () => openAttrs({ kind: 'attrs', idx: i })]);
    if (t === 'img') items.push(['Edit image…', () => openAttrs({ kind: 'attrs', idx: i })]);
    // also reachable by double click
    for (const inner of [...el.querySelectorAll('a[data-mb], img[data-mb]')].slice(0, 6)) {
      const label = inner.localName === 'a' ? 'Edit link “' + (inner.textContent.trim().slice(0, 22) || inner.getAttribute('href') || '') + '”…' : 'Edit image “' + (inner.getAttribute('alt') || inner.getAttribute('src') || '').slice(0, 22) + '”…';
      items.push([label, () => openAttrs({ kind: 'attrs', idx: +inner.dataset.mb })]);
    }
    return items;
  }

  fh.querySelector('button').addEventListener('click', async () => {
    const el = liveEl(fTarget);
    await sendAll(); // the menu's actions are built from the source as it is now
    if (!dlg.hidden || fh.hidden) return; // sending them opened a conflict dialog, or the page changed
    if (el) fTarget = +el.dataset.mb; // an edit above it may have renumbered it
    if (!fmenu.hidden) { fmenu.hidden = true; return; }
    const items = menuFor(fTarget);
    fmenu.replaceChildren(...items.map(([label, run]) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.addEventListener('click', () => { fmenu.hidden = true; fh.hidden = true; run(); });
      return b;
    }));
    fmenu.hidden = !items.length;
  });
  document.addEventListener('mousedown', ev => { if (!fh.contains(ev.target)) fmenu.hidden = true; if (!ap.contains(ev.target)) ap.hidden = true; });
  fh.addEventListener('mouseenter', () => clearTimeout(fHide));

  const FIELDS = { a: [['href', 'Link URL'], ['title', 'Title']], img: [['src', 'Image URL or path'], ['alt', 'Alt text'], ['title', 'Title']] };

  // Popover for a link or image: edit its attributes, add an image after an element, or link the selected text.
  function openAttrs(m) {
    const info = viewMap[m.idx], el = liveEl(m.idx);
    const tag = m.kind === 'newimg' ? 'img' : m.kind === 'newlink' ? 'a' : info && info.tag;
    if (!FIELDS[tag] || !el) return;
    const vals = m.kind === 'attrs' ? Object.fromEntries(FIELDS[tag].map(([n]) => [n, el.getAttribute(n) || ''])) : {};
    ap.replaceChildren();
    const inputs = {};
    for (const [n, label] of FIELDS[tag]) {
      const l = document.createElement('label'), i = document.createElement('input');
      l.textContent = label; i.value = vals[n] || ''; i.spellcheck = false;
      l.append(i); ap.append(l); inputs[n] = i;
    }
    const row = document.createElement('div');
    row.className = 'row';
    const mk = (txt, fn, primary) => { const b = document.createElement('button'); b.textContent = txt; if (primary) b.className = 'primary'; b.addEventListener('click', fn); row.append(b); return b; };
    if (tag === 'img') {
      const f = document.createElement('input');
      f.type = 'file'; f.accept = 'image/png,image/jpeg,image/gif,image/webp'; f.hidden = true;
      f.addEventListener('change', async () => { if (f.files[0]) { const p = await uploadImage(f.files[0]); if (p) inputs.src.value = p; } });
      row.append(f);
      mk('Upload…', () => f.click());
    }
    const apply = () => {
      ap.hidden = true;
      const text = shownSrc;
      if (m.kind === 'newimg') {
        if (!inputs.src.value) return;
        const r = C.insertAfter(text, info.e, `<img src="${enc(inputs.src.value)}" alt="${enc(inputs.alt.value)}"${inputs.title.value ? ` title="${enc(inputs.title.value)}"` : ''}>`, info.s);
        return applyHtml(r.src, null);
      }
      if (m.kind === 'newlink') {
        if (!inputs.href.value) return;
        const w = pv.contentWindow, sel = w.getSelection();
        sel.removeAllRanges(); sel.addRange(m.range);
        pv.contentDocument.execCommand('createLink', false, inputs.href.value);
        return;
      }
      let ns = text, cur = info;
      for (const [n] of FIELDS[tag]) {
        const v = inputs[n].value;
        if (v === (vals[n] || '')) continue;
        const before = ns.length;
        ns = C.setAttr(ns, cur, n, v === '' && n !== 'alt' ? null : v);
        cur = { ...cur, openEnd: cur.openEnd + ns.length - before };
      }
      if (ns !== text) applyHtml(ns, null);
    };
    mk('Cancel', () => { ap.hidden = true; });
    mk('Apply', apply, true);
    ap.append(row);
    ap.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); apply(); } else if (ev.key === 'Escape') ap.hidden = true; });
    const r = el.getBoundingClientRect(), p = pv.getBoundingClientRect();
    ap.style.top = Math.min(p.top + r.bottom + 6, innerHeight - 220) + 'px';
    ap.style.left = Math.min(Math.max(p.left + r.left, 8), innerWidth - 340) + 'px';
    ap.hidden = false;
    (inputs.href || inputs.src).focus();
  }
  const enc = v => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;');

  async function uploadImage(file) {
    if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) return status('only png, jpeg, gif and webp images can be saved', true), null;
    try {
      const r = await fetch('/image', { method: 'POST', headers: { ...H, 'Content-Type': file.type }, body: file });
      if (!r.ok) return status('could not save the image', true), null;
      const j = await r.json();
      status('image saved to ' + j.path);
      return j.path;
    } catch { return status('could not save the image', true), null; }
  }

  function wireEditing(d) {
    d.addEventListener('mousemove', ev => {
      clearTimeout(fHide);
      if (!fmenu.hidden || !ap.hidden) return;
      const el = hostOf(ev.target);
      if (el) { fTarget = +el.dataset.mb; placeHandle(el); }
    });
    d.addEventListener('mouseleave', () => { fHide = setTimeout(() => { if (fmenu.hidden) fh.hidden = true; }, 400); });
    d.addEventListener('scroll', () => { fh.hidden = true; fmenu.hidden = true; ap.hidden = true; });
    d.addEventListener('dblclick', ev => {
      const el = ev.target.closest && ev.target.closest('a[data-mb], img[data-mb]');
      if (el) openAttrs({ kind: 'attrs', idx: +el.dataset.mb });
    });
    d.addEventListener('keydown', ev => {
      if (!((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') || !ev.target.isContentEditable) return;
      const sel = pv.contentWindow.getSelection();
      if (!sel.rangeCount || sel.isCollapsed) return;
      ev.preventDefault();
      openAttrs({ kind: 'newlink', idx: +ev.target.closest('[data-mb]').dataset.mb, range: sel.getRangeAt(0).cloneRange() });
    });
    const insertImg = async file => {
      const path = await uploadImage(file);
      if (path) d.execCommand('insertHTML', false, `<img src="${enc(path)}" alt="">`);
    };
    d.addEventListener('paste', ev => { // images first, then plain text (the generic paste handler)
      const img = ev.target.isContentEditable && [...ev.clipboardData.files].find(f => f.type.startsWith('image/'));
      if (img) { ev.preventDefault(); ev.stopImmediatePropagation(); insertImg(img); }
    }, true);
    d.addEventListener('dragover', ev => { if ([...ev.dataTransfer.types].includes('Files')) ev.preventDefault(); });
    d.addEventListener('drop', ev => {
      const img = [...ev.dataTransfer.files].find(f => f.type.startsWith('image/'));
      if (!img) return;
      ev.preventDefault();
      const pos = d.caretRangeFromPoint ? d.caretRangeFromPoint(ev.clientX, ev.clientY) : null;
      if (!pos || !(pos.startContainer.parentElement || pos.startContainer).closest('[contenteditable="true"]')) return status('drop the image inside a paragraph or cell', true);
      const sel = pv.contentWindow.getSelection(); sel.removeAllRanges(); sel.addRange(pos);
      insertImg(img);
    });
    if (focusAfter != null) { // a block the user just added: put the caret in it
      const i = viewMap.findIndex(m => m.s === focusAfter), el = i >= 0 && liveEl(i);
      focusAfter = null;
      if (el && el.isContentEditable) {
        el.focus();
        const sel = pv.contentWindow.getSelection(); sel.selectAllChildren(el); sel.collapseToEnd();
        el.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  // ---- stylesheets linked from the page -------------------------------------------------------------
  function discoverCss() {
    const d = pv.contentDocument;
    if (!d) return;
    for (const l of d.querySelectorAll('link[rel~="stylesheet"][href]')) {
      const raw = l.getAttribute('href');
      if (LOCAL(raw)) openCss(cleanHref(raw).replace(/^\/+/, ''), 0);
      else if (!css[raw]) { css[raw] = { remote: true }; if (remoteMode === 'auto') loadRemote(raw); }
    }
    drawTabs();
  }

  async function openCss(rel, depth) {
    if (css[rel] || !rel) return;
    css[rel] = { missing: true, pending: true };
    try {
      const r = await fetch('/open', { method: 'POST', headers: H, body: JSON.stringify({ path: rel }) });
      if (!r.ok) { css[rel] = { missing: true }; return drawTabs(); }
      const j = await r.json();
      css[rel] = { id: j.id, tick: j.tick, lines: j.lines, modified: j.modified, imports: [] };
      ed(cid(rel)).ta.value = j.lines.join('\n');
      getImports(css[rel], rel, depth);
      drawTabs();
    } catch { delete css[rel]; }
  }

  // @import of another local file: it gets a tab and counts for the live reload of the file importing it.
  function getImports(c, rel, depth = 0) {
    const found = [];
    for (const m of c.lines.join('\n').matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/g)) {
      if (!LOCAL(m[1])) continue;
      try { found.push(decodeURIComponent(new URL(cleanHref(m[1]), 'http://x/' + rel).pathname.slice(1))); } catch {}
    }
    c.imports = found;
    if (depth < 3) for (const f of found) openCss(f, depth + 1);
  }

  const withImports = (rel, seen = new Set()) => {
    if (seen.has(rel)) return seen;
    seen.add(rel);
    for (const i of (css[rel] && css[rel].imports) || []) withImports(i, seen);
    return seen;
  };
  const cssDeps = () => Object.keys(css).filter(k => css[k].id !== undefined);

  // nvim says which stylesheets changed (unsaved buffer edits count); the linked ones are re-fetched.
  function swapStyles(deps) {
    const d = pv.contentDocument;
    if (!d) return;
    for (const l of d.querySelectorAll('link[rel~="stylesheet"][href]')) {
      if (!LOCAL(l.getAttribute('href'))) continue;
      const base = cleanHref(l.getAttribute('href')), key = base.replace(/^\/+/, '');
      if (!css[key] || css[key].id === undefined) continue;
      const v = [...withImports(key)].map(k => deps[k]).join('|');
      if (depVer[base] != null && depVer[base] !== v) l.href = base + '?v=' + encodeURIComponent(v);
      depVer[base] = v;
    }
  }

  function fillEd(k) {
    const c = css[k], { ta, note } = ed(cid(k));
    ta.readOnly = !(c.id !== undefined);
    note.hidden = c.id !== undefined;
    if (c.id !== undefined) return;
    if (c.remote) {
      if (c.text != null && ta.value !== c.text) ta.value = c.text;
      note.replaceChildren(document.createTextNode('Remote stylesheet: read-only. Your browser loads it from ' + k + '; edit it where it lives. '));
      if (c.text == null && remoteMode === 'never') note.append(document.createTextNode('Fetching copies is turned off (remote_css = "never").'));
      else if (c.text == null) {
        const b = document.createElement('button');
        b.textContent = 'Load a read-only copy (Neovim fetches it with curl)';
        b.addEventListener('click', () => loadRemote(k));
        note.append(b);
      }
    } else if (c.missing) note.textContent = 'This file was not found next to the HTML file.';
  }

  function drawTabs() {
    for (const k of Object.keys(css)) fillEd(k);
    if (L) L.render();
  }

  async function loadRemote(k) {
    const c = css[k];
    try {
      const r = await fetch('/remote', { method: 'POST', headers: H, body: JSON.stringify({ url: k }) });
      const j = await r.json();
      if (!r.ok) return status(j.error || 'could not fetch', true);
      c.text = j.text;
      fillEd(k);
    } catch { status('could not fetch', true); }
  }

  // Newer stylesheet text from nvim, when it changed there (and the user isn't typing in it).
  async function pullCss(k, force) {
    const c = css[k];
    const r = await fetch(`/state?x=${c.id}&tick=${force ? -1 : c.tick}&id=${c.id}`, { headers: H });
    const j = await r.json();
    if (j.same || css[k] !== c) return;
    c.lines = j.lines; c.tick = j.tick; c.modified = j.modified;
    const ta = ed(cid(k)).ta;
    if (force || document.activeElement !== ta) ta.value = c.lines.join('\n');
    getImports(c, k);
    drawTabs();
  }

  function render() {
    doc.hidden = ft === 'html'; file.hidden = ft !== 'html';
    mset();
    if (ft === 'html') return renderFile();
    const fm = C.frontmatterEnd(lines);
    const src = lines.map((l, i) => (i < fm ? '' : l)).join('\n'); // blank, not drop: keeps line numbers aligned
    const parsed = document.createElement('template'); // inert until inserted
    parsed.innerHTML = (fm ? frontmatterHtml() : '') + md.render(src);
    C.defuse(parsed.content);
    C.box(parsed.content);
    doc.replaceChildren(parsed.content);
    C.taskify(document, doc);
    for (const el of doc.querySelectorAll('[data-s]')) {
      const k = C.kind(el, lines);
      if (!k) continue;
      el.dataset.k = k;
      if (k === 'html') { el.classList.add('mb-raw'); el.title = 'Click to edit the HTML'; drawFrame(el.firstChild, el.firstChild.dataset.src); continue; }
      if (k === 'icode') el.dataset.ind = C.indentBase(el, lines);
      if (k === 'fence' || k === 'math' || k === 'icode') { el.classList.add('mb-raw'); el.title = 'Click to edit the source'; continue; }
      if (k === 'table') {
        C.tableAlign(el, lines.slice(+el.dataset.s, +el.dataset.e));
        for (const c of el.querySelectorAll('th, td')) c.contentEditable = 'true';
      }
      else {
        el.contentEditable = 'true';
        // Nested lists are their own editing hosts, not part of the parent item's text.
        for (const n of el.children) if (/^[UO]L$/.test(n.tagName)) n.contentEditable = 'false';
      }
    }
    window.mermaid?.run({ querySelector: '.language-mermaid' }).catch(() => {});
    ghost = null;
    rawEdit = null;
  }

  guard(document.body);

  function frontmatterHtml() {
    const rows = C.frontmatterFields(lines).map(f => f.editable
      ? `<label><span>${md.utils.escapeHtml(f.key)}</span><input data-i="${f.i}" data-key="${md.utils.escapeHtml(f.key)}" value="${md.utils.escapeHtml(f.value)}"></label>`
      : `<div class="ro">${md.utils.escapeHtml(lines[f.i])}</div>`);
    return `<div class="mb-fm" title="Frontmatter">${rows.join('')}</div>`;
  }

  const blockOf = node => {
    const el = node.nodeType === 1 ? node : node.parentElement;
    return el && el.closest('[data-k]');
  };

  const flush = el => { drop('doc'); queue = queue.then(() => commit(el)); };

  // Resolves true when nvim applied the edit. If nvim changed first: reload, re-apply when the block
  // is unchanged ('rebased'), else show both versions.
  async function send(s, e, old, nl, retry = true) {
    inflight = true;
    try {
      const r = await fetch('/edit', { method: 'POST', headers: H, body: JSON.stringify({ tick, id: bufId, s, e, old, lines: nl }) });
      const j = await r.json();
      if (r.ok) {
        lines.splice(s, e - s, ...nl);
        tick = j.tick;
        mdSync(); // the source panel follows edits made in the page
        if (Date.now() > noted) status('synced ' + new Date().toLocaleTimeString());
        return true;
      }
      // only the tick moved, as :write does: same text, so the edit still fits
      if (retry && j.tick !== tick && j.id === bufId && j.lines.join('\n') === lines.join('\n')) { tick = j.tick; return await send(s, e, old, nl, false); }
      tick = j.tick; bufId = j.id; lines = j.lines; pending = null; rawEdit = null;
      const at = retry && old.length ? C.findBlock(lines, old, s) : -1;
      inflight = false;
      if (at >= 0) {
        const ok = await send(at, at + old.length, old, nl, false);
        render();
        if (ok) status('your edit was merged with changes made in nvim');
        return ok ? 'rebased' : false;
      }
      render();
      conflictDialog(s, e, nl);
    } catch { status('reconnecting…', true); }
    finally { inflight = false; }
    return false;
  }

  async function commit(el) {
    if (!el.isConnected) return;
    const k = el.dataset.k, [s, e] = C.ownSpan(el, lines), old = lines.slice(s, e), nl = C.build(el, lines, k);
    if (!nl || JSON.stringify(nl) === JSON.stringify(old)) { if (pending === el) pending = null; return; }
    if ((await send(s, e, old, nl)) === true) {
      const d = nl.length - (e - s);
      for (const o of doc.querySelectorAll('[data-s]')) {
        if (o === el) o.dataset.e = (el.querySelector('ul, ol') ? +o.dataset.e : e) + d;
        else if (+o.dataset.s >= e) { o.dataset.s = +o.dataset.s + d; o.dataset.e = +o.dataset.e + d; }
        else if (o.contains(el)) o.dataset.e = +o.dataset.e + d;
      }
    }
    if (pending === el && !waiting.has('doc')) pending = null;
  }

  // Re-render from the buffer after a structural edit, then put the caret in the block at `line`.
  function focusLine(line, atEnd, select) {
    render();
    const el = [...doc.querySelectorAll('[data-k]')].find(x => +x.dataset.s === line);
    if (!el) return;
    if (el.classList.contains('mb-raw')) return editRaw(el);
    const target = el.dataset.k === 'table' ? el.querySelector('th, td') : el;
    target.focus();
    const sel = getSelection();
    sel.selectAllChildren(target);
    sel.collapse(target, atEnd ? target.childNodes.length : 0);
    if (select) sel.selectAllChildren(target);
  }

  // Enter: split the block at the caret, or open an empty block below when the caret is at the end.
  function enter(el) {
    const k = el.dataset.k, top = el.dataset.l === '0';
    if (k === 'hs') return;
    if (k === 'table' || (k !== 'li' && !top)) return;
    const [s, e] = C.span(el, lines), oe = C.ownSpan(el, lines)[1], old = lines.slice(s, oe);
    const sel = getSelection();
    if (!sel.rangeCount) return;
    const r = sel.getRangeAt(0);
    const before = document.createRange(); before.selectNodeContents(el); before.setEnd(r.startContainer, r.startOffset);
    const after = document.createRange(); after.selectNodeContents(el); after.setStart(r.endContainer, r.endOffset);
    const nest = [...el.children].find(c => /^[UO]L$/.test(c.tagName));
    if (nest) after.setEndBefore(nest);
    const b = C.fragmentToMd(before.cloneContents()), a = C.fragmentToMd(after.cloneContents());
    if (!b) return;
    const pfx = old[0].match(C.PREFIX)[0];
    if (!a) {
      const g = document.createElement(k === 'li' ? 'li' : 'p');
      Object.assign(g.dataset, { ghost: '1', k: k === 'li' ? 'li' : 'p', s: e, e, pfx: k === 'li' ? pfx : '' });
      g.contentEditable = 'true';
      el.after(g);
      ghost = g;
      g.focus();
      return;
    }
    drop('doc'); pending = null;
    const bl = b.split('\n'), al = a.split('\n');
    let nl, target;
    if (k === 'li') { nl = [pfx + b, pfx + a]; target = s + 1; }
    else if (k === 'h') { nl = [old[0].match(/^ {0,3}#{1,6}[ \t]+/)[0] + b.replace(/\s*\n\s*/g, ' '), '', ...al]; target = s + 2; }
    else { nl = [...bl, '', ...al]; target = s + bl.length + 1; }
    queue = queue.then(async () => { if (await send(s, oe, old, nl)) focusLine(target, false); });
  }

  async function commitGhost(g) {
    if (!g.isConnected) return;
    const text = C.clean(C.inl(g, false));
    if (!text) return;
    const at = +g.dataset.s, li = g.dataset.k === 'li';
    const q = g.dataset.q || '';
    const nl = li ? text.split('\n').map((l, i) => (i ? C.contPrefix(g.dataset.pfx) : g.dataset.pfx) + l) : [q.trimEnd(), ...text.split('\n').map(l => q + l)];
    ghost = null;
    if (await send(at, at, [], nl)) { render(); focusLine(li ? at : at + 1, true); } // render drops the ghost, so blur can't write it twice
  }

  let composing = false; // IME: wait for compositionend before committing
  doc.addEventListener('compositionstart', () => { composing = true; });
  doc.addEventListener('compositionend', ev => { composing = false; ev.target.dispatchEvent(new Event('input', { bubbles: true })); });

  doc.addEventListener('input', ev => {
    if (composing) return;
    if (ev.target.matches && ev.target.matches('.mb-fm input')) return fmInput(ev.target);
    const g = ev.target.closest && ev.target.closest('[data-ghost]');
    if (g) { if (g.textContent.trim()) later(g, 500, () => queue = queue.then(() => commitGhost(g))); return; }
    const el = blockOf(ev.target); if (!el) return;
    if (pending && pending !== el) flush(pending);
    pending = el; later('doc', 500, () => flush(el));
  });

  // Firefox doesn't toggle a checkbox inside editable text, so every browser gets the same explicit toggle.
  doc.addEventListener('click', ev => {
    const cb = ev.target;
    if (!(cb.type === 'checkbox' && blockOf(cb))) return;
    ev.preventDefault(); // the browser would put the old state back after this handler
    setTimeout(() => { cb.checked = !cb.checked; cb.dispatchEvent(new Event('input', { bubbles: true })); }, 0);
  });

  doc.addEventListener('change', ev => {
    if (ev.target.type !== 'checkbox') return;
    if (!blockOf(ev.target)) { ev.target.checked = !ev.target.checked; return; }
    ev.target.dispatchEvent(new Event('input', { bubbles: true }));
  });

  // Empty new list item: Tab nests, Shift+Tab/Enter outdents; at top level it turns into a paragraph after the list.
  function ghostShift(g, dir) {
    const pfx = C.shiftPrefix(lines, +g.dataset.s, g.dataset.pfx, dir);
    if (pfx != null) {
      g.dataset.pfx = pfx;
      g.style.marginLeft = Math.max(0, (parseFloat(g.style.marginLeft) || 0) + dir * 1.5) + 'em';
      return;
    }
    if (dir > 0) return;
    let outer = g.parentElement;
    while (outer.parentElement && outer.parentElement.closest('ul, ol')) outer = outer.parentElement.closest('ul, ol');
    if (!outer || !/^[UO]L$/.test(outer.tagName) || outer.dataset.s === undefined) return;
    const p = document.createElement('p'), end = C.span(outer, lines)[1];
    Object.assign(p.dataset, { ghost: '1', k: 'p', s: end, e: end, pfx: '', q: g.dataset.pfx.match(/^(?:[ \t]*>[ \t]?)*/)[0] });
    p.contentEditable = 'true';
    outer.after(p);
    ghost = p;
    p.focus(); // the empty ghost removes itself on blur
    if (g.isConnected) g.remove();
  }

  doc.addEventListener('keydown', ev => {
    const el = blockOf(ev.target);
    if (!el) return;
    if (el.dataset.ghost && el.dataset.k === 'li' && !el.textContent.trim() && !ev.isComposing
      && (ev.key === 'Tab' || (ev.key === 'Enter' && !ev.shiftKey))) {
      ev.preventDefault();
      return ghostShift(el, ev.key === 'Tab' && !ev.shiftKey ? 1 : -1);
    }
    const item = el.dataset.k === 'li' ? el : C.looseItem(el); // a loose item's first paragraph stands for its item
    if (ev.key === 'Tab' && item && !el.dataset.ghost && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
      ev.preventDefault();
      const dir = ev.shiftKey ? -1 : 1;
      settle().then(() => {
        const c = C.indentItem(item, lines, dir);
        if (!c) return status(dir > 0 ? 'nothing above to nest under' : 'already at the top level', true);
        structural({ ...c, old: lines.slice(c.s, c.e) }, { line: c.s, atEnd: true });
      });
      return;
    }
    const cell = ev.target.closest && ev.target.closest('th, td');
    if ((ev.metaKey || ev.ctrlKey) && !cell && ['p', 'h', 'li'].includes(el.dataset.k) && shortcut(ev, el)) { ev.preventDefault(); return; }
    if (cell && (ev.key === 'Enter' || ev.key === 'Tab')) { // move between cells, not into new lines
      ev.preventDefault();
      const cells = [...el.querySelectorAll('th, td')], i = cells.indexOf(cell), n = el.rows[0].cells.length;
      if (ev.key === 'Tab' && !ev.shiftKey && i === cells.length - 1) return tableOp('addRow', cell); // Tab past the end adds a row
      const next = ev.key === 'Tab' ? cells[i + (ev.shiftKey ? -1 : 1)] : cells[i + n];
      if (next) { next.focus(); getSelection().selectAllChildren(next); }
      return;
    }
    if (ev.key === 'Enter' && !ev.isComposing) {
      ev.preventDefault();
      if (!ev.shiftKey && !cell) enter(el);
      else if (ev.shiftKey && !cell) document.execCommand('insertLineBreak');
    }
  });

  async function insertImage(file) {
    status('saving image…');
    try {
      const r = await fetch('/image', { method: 'POST', headers: { ...H, 'Content-Type': file.type }, body: file });
      if (!r.ok) return status('could not save the image', true);
      const j = await r.json();
      document.execCommand('insertHTML', false, `<img src="${md.utils.escapeHtml(j.path)}" alt="">`);
      status('image saved to ' + j.path);
    } catch { status('could not save the image', true); }
  }

  doc.addEventListener('paste', ev => {
    if (!blockOf(ev.target) && !ev.target.closest('[data-ghost]')) return;
    const img = [...ev.clipboardData.files].find(f => /^image\/(png|jpeg|gif|webp)$/.test(f.type));
    if (img) { ev.preventDefault(); return insertImage(img); }
    ev.preventDefault();
    document.execCommand('insertText', false, ev.clipboardData.getData('text/plain').replace(/\s*\n\s*/g, ' '));
  });

  doc.addEventListener('dragover', ev => { if ([...ev.dataTransfer.types].includes('Files')) ev.preventDefault(); });
  doc.addEventListener('drop', ev => {
    const img = [...ev.dataTransfer.files].find(f => /^image\/(png|jpeg|gif|webp)$/.test(f.type));
    if (!img) return;
    ev.preventDefault();
    const pos = document.caretRangeFromPoint ? document.caretRangeFromPoint(ev.clientX, ev.clientY) : null;
    if (!pos || !blockOf(pos.startContainer)) return status('drop the image inside a paragraph', true);
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(pos);
    insertImage(img);
  });

  doc.addEventListener('focusout', ev => {
    now('doc');
    const g = ev.target.closest && ev.target.closest('[data-ghost]');
    if (g) { if (g.textContent.trim()) queue = queue.then(() => commitGhost(g)); else g.remove(); }
  });


  // Structural edits must see up-to-date lines.
  async function settle() {
    now('doc');
    await queue;
  }

  // Save, undo and refresh: nothing typed may stay behind in a timer.
  async function sendAll() {
    for (const key of [...waiting.keys()]) now(key);
    await queue;
  }

  async function structural(edit, focus) {
    await settle();
    pending = null;
    if (!(await send(edit.s, edit.e, edit.old || lines.slice(edit.s, edit.e), edit.lines))) return;
    render();
    if (focus != null) focusLine(focus.line, focus.atEnd, focus.select);
  }

  // ---- dialogs: edit conflicts and file-changed-on-disk -------------------------------------
  const dlg = document.getElementById('dlg'), card = dlg.querySelector('.card');
  const esc = t => md.utils.escapeHtml(t);
  const closeDlg = () => { dlg.hidden = true; card.innerHTML = ''; };
  dlg.addEventListener('click', ev => { if (ev.target === dlg) closeDlg(); });
  function openDlg(title, bodyHtml, buttons) {
    card.innerHTML = `<button class="close" title="Close (Esc)">×</button><h2>${esc(title)}</h2>${bodyHtml}<div class="row"></div>`;
    card.querySelector('.close').addEventListener('click', closeDlg);
    const row = card.querySelector('.row');
    for (const b of buttons) {
      const el = document.createElement('button');
      el.textContent = b.label;
      if (b.primary) el.className = 'primary';
      el.addEventListener('click', async () => { if (await b.run() !== false) closeDlg(); });
      row.append(el);
    }
    dlg.hidden = false;
  }

  // nvim and the page both changed this block: show both and let you pick.
  function conflictDialog(s, e, mine) {
    const now = lines.slice(s, Math.max(e, s));
    openDlg('nvim changed this block too',
      `<p>Your edit could not be applied automatically.</p><div class="cols"><div><b>Your version</b><pre>${esc(mine.join('\n'))}</pre></div><div><b>In nvim now</b><pre>${esc(now.join('\n'))}</pre></div></div>`,
      [
        { label: 'Keep nvim’s version', primary: true, run: () => {} },
        { label: s < e ? 'Use mine (replaces the nvim version)' : 'Insert mine', run: () => structural({ s: Math.min(s, lines.length), e: Math.min(e, lines.length), lines: mine }) },
        { label: 'Copy mine', run: async () => { try { await navigator.clipboard.writeText(mine.join('\n')); status('copied'); } catch { status('could not copy', true); } return false; } },
      ]);
  }

  // File changed on disk with unsaved edits: three-way merge against what nvim last read.
  async function diskDialog() {
    let m = null;
    try { m = await (await fetch('/merge', { headers: H })).json(); } catch {}
    if (m && !m.no_base) return mergeDialog(m);
    return plainDiskDialog();
  }

  const resolveWith = (body, done) => async () => {
    try {
      const r = await fetch('/resolve', { method: 'POST', headers: H, body: JSON.stringify({ id: bufId, ...body }) });
      const j = await r.json();
      if (!r.ok) { status(j.error || 'could not resolve', true); return false; }
      modified = j.modified; diskChanged = false; showSaved(); tick = -1;
      status(done);
    } catch { status('reconnecting…', true); return false; }
  };

  function mergeDialog(m) {
    const k = m.conflicts.length;
    const summary = `<p>It changed while you have unsaved edits. Compared with the version Neovim last read: you changed ${m.mine} place${m.mine === 1 ? '' : 's'}, the file changed in ${m.theirs}. `
      + (k ? `${k} of them ${k === 1 ? 'overlaps' : 'overlap'}.` : 'They do not overlap, so both sets of changes combine.') + '</p>';
    const conf = m.conflicts.map((c, i) => `<div class="conf"><b>Conflict ${i + 1} of ${k}</b>
      <div class="cols"><div>Yours<pre>${esc(c.mine.join('\n')) || ' '}</pre></div><div>On disk<pre>${esc(c.theirs.join('\n')) || ' '}</pre></div></div>
      <label><input type="radio" name="c${i}" value="mine" checked> Keep mine</label>
      <label><input type="radio" name="c${i}" value="theirs"> Take the file’s</label>
      <label><input type="radio" name="c${i}" value="both"> Both (mine first)</label></div>`).join('');
    openDlg(`${m.name} changed on disk`, summary + conf, [
      { label: k ? 'Apply merge and save' : 'Merge both and save', primary: true,
        run: () => resolveWith({ choice: 'merge', picks: m.conflicts.map((_, i) => (card.querySelector(`input[name="c${i}"]:checked`) || {}).value || 'mine') }, 'merged and saved')() },
      { label: 'Keep my version (overwrite the file)', run: resolveWith({ choice: 'keep' }, 'saved your version over the file') },
      { label: 'Use the file’s version (discard my edits)', run: resolveWith({ choice: 'disk' }, 'loaded the file’s version') },
      { label: 'Cancel', run: () => {} },
    ]);
  }

  // No common ancestor known: a plain comparison and a choice of one side.
  async function plainDiskDialog() {
    let d = { diff: '', name: name };
    try { d = await (await fetch('/diff', { headers: H })).json(); } catch {}
    const rows = (d.diff || '').split('\n').filter(l => !l.startsWith('@@') && l !== '').map(l => `<div class="${l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : ''}">${esc(l)}</div>`).join('');
    openDlg(`${d.name || 'The file'} changed on disk`,
      `<p>It changed while you have unsaved edits.</p><b>Differences</b> <small>(<span class="del">−</span> only in your buffer, <span class="add">+</span> only on disk)</small><pre class="diff">${rows || 'No line differences.'}</pre>`,
      [
        { label: 'Keep my version (overwrite the file)', run: resolveWith({ choice: 'keep' }, 'saved your version over the file') },
        { label: 'Use the file’s version (discard my edits)', run: resolveWith({ choice: 'disk' }, 'loaded the file’s version') },
        { label: 'Cancel', primary: true, run: () => {} },
      ]);
  }

  // ---- links: a plain click stays an edit, Cmd/Ctrl+click follows -----------------------------------
  // It walks the event's path, not target.closest: a <form> field named "closest" must not hide a link.
  // A link drawn by <use> is not in the event's path, so look in what it draws. The prototypes are called
  // directly: a document can replace these methods by naming an element after them. A <use> that draws several
  // links counts as the first.
  const drawnLink = use => {
    const id = (use.getAttribute('href') ?? use.getAttribute('xlink:href') ?? '').slice(1);
    const t = Document.prototype.getElementById.call(use.ownerDocument, id);
    return t && (Element.prototype.closest.call(t, 'a') || Element.prototype.querySelector.call(t, 'a'));
  };
  const linkAt = ev => {
    for (let a of ev.composedPath()) {
      if (a.localName === 'use') a = drawnLink(a) || a;
      if (a.localName !== 'a' && a.localName !== 'area' && a.namespaceURI !== 'http://www.w3.org/1998/Math/MathML') continue;
      // animVal: <set> and <animate> change where an SVG link leads
      const href = (a.href?.animVal || a.getAttribute('href')) ?? a.getAttribute('xlink:href');
      if (href != null) return { a, href };
    }
    return null;
  };
  // True when the event was a follow, so nothing else acts on it.
  function linkClick(ev) {
    const l = linkAt(ev);
    if (!l) {
      if (ev.composedPath().some(n => n.localName === 'use')) ev.preventDefault(); // it may draw a link drawnLink can't find
      return false;
    }
    ev.preventDefault();
    const { a, href } = l, d = a.ownerDocument;
    // only a plain click edits: every other way the browser would follow a link asks
    const mod = ev.type === 'keydown' || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button === 1 || !ev.detail;
    if (href.startsWith('#')) { // no question: it only scrolls. A plain click in editable or raw-block content edits instead
      if (!mod && (a.isContentEditable || (d !== document && d !== pv.contentDocument))) return false;
      jump(d, href.slice(1));
      return true;
    }
    if (!mod) return false;
    follow(href);
    return true;
  }

  function jump(d, frag) {
    let id = frag;
    try { id = decodeURIComponent(frag); } catch {}
    const slug = h => h.textContent.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
    if (!id) return (d === pv.contentDocument ? pv.contentWindow : window).scrollTo(0, 0);
    for (const root of d === document ? [doc] : [d, doc]) { // a raw HTML block can point at a markdown heading
      const q = CSS.escape(id), used = new Set();
      const byId = root.querySelector(`[id="${q}"], a[name="${q}"]`);
      // GitHub numbers repeated headings: setup, setup-1, setup-2
      const el = byId || [...root.querySelectorAll('h1,h2,h3,h4,h5,h6')].find(h => {
        const base = slug(h);
        let s = base;
        for (let n = 1; used.has(s); n++) s = `${base}-${n}`;
        used.add(s);
        return s === id;
      });
      if (el) return el.scrollIntoView({ block: 'start' });
    }
    note('no heading or id #' + id);
  }

  // The question about a link is a modal <dialog> inside a closed shadow root: in the top layer, and out of reach
  // of the document's CSS. The host's inline !important beats any rule that names it; `all` leaves direction out.
  const ASKED = 'markbridge-links'; // what opens without asking, see C.trusted
  const trustList = () => { try { const v = JSON.parse(keep.get(ASKED)); return Array.isArray(v) ? v : []; } catch { return []; } };
  const askHost = document.createElement('div');
  askHost.style.cssText = 'all: initial !important; direction: ltr !important; display: block !important';
  const shade = askHost.attachShadow({ mode: 'closed' });
  // no var(): custom properties cross into a shadow root. The path reads in stored order, whatever bidi marks it holds.
  shade.innerHTML = `<style>
    dialog { box-sizing: border-box; width: min(560px, calc(100vw - 32px)); max-height: calc(100vh - 32px); overflow: auto; padding: 20px; border: 1px solid GrayText; border-radius: 10px; background: Canvas; color: CanvasText; font: 14px/1.5 system-ui, sans-serif; }
    dialog::backdrop { background: rgb(0 0 0 / .4); }
    h2 { margin: 0 0 8px; font-size: 16px; }
    pre, .t { unicode-bidi: bidi-override; direction: ltr; overflow-wrap: anywhere; font: 13px/1.5 monospace; }
    pre { white-space: pre-wrap; margin: 0 0 12px; max-height: 40vh; overflow: auto; }
    fieldset { margin: 0; padding: 8px 0 0; border: 0; border-top: 1px solid GrayText; }
    label { display: block; cursor: pointer; }
    .row { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
    button { font: inherit; padding: 4px 14px; }
  </style><dialog aria-labelledby="q"></dialog>`;
  document.documentElement.append(askHost);
  document.documentElement.style.setProperty('zoom', '1', 'important'); // zoom multiplies into the dialog, whatever the host sets
  const box = shade.querySelector('dialog');
  box.addEventListener('keydown', ev => ev.stopPropagation()); // Escape closes this one, not a conflict dialog behind it

  // Runs `open` now if the target is trusted, else after the user presses Open.
  function ask(kind, target, open) {
    if (C.trusted(trustList(), kind, target)) return open();
    if (box.open) return;
    const scope = C.trustScope(kind, target);
    const choice = (value, label, on) => `<label><input type="radio" name="trust" value="${esc(value)}"${on ? ' checked' : ''}> ${label}</label>`;
    box.style.colorScheme = resolved();
    box.innerHTML = `<h2 id="q">${kind === 'web' ? 'Open link in a new tab?' : 'Open file in Neovim?'}</h2><pre>${esc(target)}</pre>`
      + '<fieldset disabled><legend>Do not ask again</legend>' + choice('', 'keep asking', true)
      + choice(`${kind}:${target}`, `for this ${kind === 'web' ? 'URL' : 'file'}`)
      + (scope ? choice(scope.entry, `${scope.label} <span class="t">${esc(scope.of)}</span>`) : '')
      + choice('all', 'for all links and files, at your own risk')
      + '</fieldset><div class="row"><button class="cancel">Cancel</button><button class="go" disabled>Open</button></div>';
    const go = box.querySelector('.go');
    box.querySelector('.cancel').addEventListener('click', () => box.close());
    go.addEventListener('click', () => {
      const v = box.querySelector('input:checked').value;
      if (v) keep.set(ASKED, JSON.stringify([...trustList(), v]));
      box.close();
      open(); // inside the click, so no popup blocker stops the new tab
    });
    box.showModal();
    const choices = box.querySelector('fieldset'); // of this question: a later one replaces it
    box.querySelector('.cancel').focus(); // Enter right after the Cmd+click cancels
    // the second click of a double click must not land on Open, or pick "all links" unnoticed
    setTimeout(() => { go.disabled = false; choices.disabled = false; }, 600);
  }
  const relink = document.getElementById('relink');
  relink.addEventListener('click', () => { keep.set(ASKED, '[]'); relink.textContent = 'Done: every link asks again'; });

  // never replace an open dialog: a conflict dialog holds the only copy of your edit
  const refuse = why => (dlg.hidden ? openDlg('Link not opened', `<p class="target">${esc(why)}</p>`, [{ label: 'OK', primary: true, run: () => {} }]) : note(why));
  async function postFollow(body) {
    try {
      const r = await fetch('/follow', { method: 'POST', headers: H, body: JSON.stringify(body) });
      const j = await r.json();
      if (r.ok) return j;
      refuse(j.error || 'could not open');
    } catch { refuse('Neovim did not answer'); }
  }

  async function follow(raw) {
    const href = raw.replace(/[\t\n\r]/g, '').trim(); // the URL parser drops these, so check what it will see
    if (!LOCAL(href)) {
      let u;
      try { u = new URL(href); } catch {}
      if (!u || !/^(https?|mailto):$/.test(u.protocol)) return refuse(`Only web, mail and local links open from here: ${href}`);
      return ask('web', u.href, () => { window.open(u.href, '_blank', 'noopener,noreferrer'); });
    }
    const id = bufId; // the file the link is in: nvim may switch while we wait
    // unsent edits must reach nvim before it switches files, or they land in the new one
    await settle();
    for (let i = 0; srcDirty || waiting.size || inflight; i++) {
      if (i === 100) return refuse('Your last edit has not reached Neovim yet, try the link again');
      await new Promise(r => setTimeout(r, 50));
    }
    const j = await postFollow({ id, href });
    if (j) ask('local', j.path, () => { postFollow({ id, href, path: j.path }); }); // the path Neovim resolved, not the href
  }

  // ---- fenced code, mermaid, display math: click to edit the source -----------------------
  function editRaw(el) {
    if (rawEdit || !el.isConnected) return;
    const [s, e] = C.span(el, lines);
    let cur = { s, e, old: lines.slice(s, e) };
    const ta = document.createElement('textarea');
    ta.className = 'mb-raw-edit';
    ta.spellcheck = false;
    const base = +el.dataset.ind || 0;
    ta.value = C.rawBody(cur.old, base);
    const fit = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 4 + 'px'; };
    const live = el.dataset.raw === 'html' ? el.firstChild : null;
    if (!live) el.hidden = true;
    el.after(ta);
    rawEdit = ta;
    fit();
    ta.focus();
    const push = () => {
      queue = queue.then(async () => {
        const nl = C.buildRaw(cur.old, ta.value, base);
        if (JSON.stringify(nl) === JSON.stringify(cur.old)) return;
        if (await send(cur.s, cur.e, cur.old, nl)) cur = { s: cur.s, e: cur.s + nl.length, old: nl };
      });
    };
    ta.addEventListener('input', () => {
      fit(); later(ta, 500, push);
      if (live) drawFrame(live, ta.value);
    });
    ta.addEventListener('keydown', ev => { if (ev.key === 'Escape') ta.blur(); });
    ta.addEventListener('blur', () => {
      now(ta);
      queue = queue.then(() => { if (rawEdit === ta) { rawEdit = null; render(); } });
    });
  }

  doc.addEventListener('click', ev => {
    if (ev.target.closest('#tbl')) return;
    const raw = ev.target.closest('.mb-raw');
    if (raw && !getSelection().toString()) editRaw(raw);
    const el = ev.target.closest('[data-s]');
    if (el && bufId >= 0) fetch('/cursor', { method: 'POST', headers: H, body: JSON.stringify({ id: bufId, line: +el.dataset.s + 1 }) }).catch(() => {});
  });

  // ---- frontmatter fields ------------------------------------------------------------------
  function fmInput(input) {
    later(input, 500, () => {
      const key = input.dataset.key;
      now('doc'); // a paragraph edit goes first: a merge with nvim redraws the page and would drop it
      queue = queue.then(async () => {
        const same = C.frontmatterFields(lines).filter(f => f.key === key
          && (f.editable || lines[f.i] === input.dataset.wrote)); // a bracketed value reads as a list
        const i = (same.find(f => f.i === +input.dataset.i) || same[0])?.i; // nvim may have moved it
        if (i === undefined) return note(`the field "${key}" is gone in nvim: not applied`);
        const nl = `${key}: ${C.yamlScalar(input.value, lines[i].slice(key.length + 1).trim())}`;
        if (lines[i] === nl || await send(i, i + 1, [lines[i]], [nl])) input.dataset.wrote = nl;
      });
    });
  }

  // ---- formatting: shortcuts and toolbar share one entry point ---------------------------------
  // Names: bold italic strike code link p h1..h6 ul ol task.
  function format(name, el) {
    const k = el.dataset.k;
    const touch = () => el.dispatchEvent(new Event('input', { bubbles: true }));
    if (/^(p|h[1-6]|ul|ol|task)$/.test(name)) {
      const c = C.convertBlock(el, lines, k, name);
      if (!c) return status('this block cannot change type (nested list items can only become other list types)', true);
      drop('doc'); pending = null;
      const lead = c.lines.findIndex(l => l.trim() !== '');
      structural({ ...c, old: lines.slice(c.s, c.e) }, { line: c.s + lead, atEnd: true });
    } else if (name === 'bold') { document.execCommand('bold'); touch(); }
    else if (name === 'italic') { document.execCommand('italic'); touch(); }
    else if (name === 'strike') { document.execCommand('strikeThrough'); touch(); }
    else if (name === 'code') {
      const sel = getSelection();
      if (sel.rangeCount && !sel.isCollapsed) {
        const r = sel.getRangeAt(0), code = document.createElement('code');
        code.append(r.extractContents());
        r.insertNode(code);
        touch();
      }
    } else if (name === 'link') {
      const url = prompt('Link URL');
      if (url) { document.execCommand('createLink', false, url); touch(); }
    }
  }

  // Cmd/Ctrl+Alt+0..6 paragraph/heading, +Shift+7/8/9 lists, +E code, +K link, +Shift+X strike.
  function shortcut(ev, el) {
    const d = /^Digit(\d)$/.exec(ev.code);
    let name = null;
    if (ev.altKey && d && +d[1] <= 6) name = +d[1] ? 'h' + d[1] : 'p';
    else if (ev.shiftKey && d && ['7', '8', '9'].includes(d[1])) name = { 7: 'ol', 8: 'ul', 9: 'task' }[d[1]];
    else if (!ev.altKey) {
      const key = ev.key.toLowerCase();
      if (key === 'b' && !ev.shiftKey) name = 'bold'; // browsers differ on the native shortcut inside contenteditable
      else if (key === 'i' && !ev.shiftKey) name = 'italic';
      else if (key === 'e' && !ev.shiftKey) name = 'code';
      else if (key === 'k' && !ev.shiftKey) name = 'link';
      else if (key === 'x' && ev.shiftKey) name = 'strike';
    }
    if (!name) return false;
    format(name, el);
    return true;
  }

  // ---- top bar: formatting, undo, refresh, help ------------------------------------------------
  const BTN = [
    ['bold', '<b>B</b>', 'Bold (Cmd/Ctrl+B)'], ['italic', '<i>I</i>', 'Italic (Cmd/Ctrl+I)'], ['strike', '<s>S</s>', 'Strikethrough (Cmd/Ctrl+Shift+X)'],
    ['code', '&lt;/&gt;', 'Inline code (Cmd/Ctrl+E)'], ['link', 'Link', 'Link (Cmd/Ctrl+K)'], '|',
    ['p', '¶', 'Paragraph (Cmd/Ctrl+Alt+0)'], ['h1', 'H1', 'Heading 1 (Cmd/Ctrl+Alt+1)'], ['h2', 'H2', 'Heading 2'], ['h3', 'H3', 'Heading 3'], '|',
    ['ul', '•', 'Bullet list (Cmd/Ctrl+Shift+8)'], ['ol', '1.', 'Numbered list (Cmd/Ctrl+Shift+7)'], ['task', '☑', 'Task list (Cmd/Ctrl+Shift+9)'], '|',
    ['lrow', '▥', 'Source beside the page'], ['lcol', '▤', 'Source under the page'], ['lhide', '◧', 'Show or hide the source'], ['lreset', '⟲', 'Reset the layout'], ['sedit', '✎', 'Safari: allow or block editing the rendered HTML page'], '|',
    ['undo', '↶', 'Undo in nvim (Cmd/Ctrl+Z)'], ['redo', '↷', 'Redo in nvim (Cmd/Ctrl+Shift+Z)'], ['save', 'Save', 'Write the file (Cmd/Ctrl+S)'], ['resolve', 'Resolve', 'The file changed on disk: compare and choose'], ['refresh', '↻', 'Reload from nvim and from disk'], ['theme', 'Auto', 'Theme: auto, light or dark'], ['help', '?', 'Help and shortcuts (Cmd/Ctrl+/)'],
  ];
  const top = document.getElementById('top');
  top.insertAdjacentHTML('afterbegin', BTN.map(b => b === '|' ? '<i class="sep"></i>' : `<button data-f="${b[0]}" title="${b[2]}">${b[1]}</button>`).join(''));
  applyTheme(false);
  const activeBlock = () => { const n = document.activeElement; return n && n.closest ? n.closest('[data-k]') : null; };

  top.addEventListener('mousedown', ev => ev.preventDefault()); // keep the text selection
  top.addEventListener('click', async ev => {
    const f = ev.target.closest('[data-f]') && ev.target.closest('[data-f]').dataset.f;
    if (!f) return;
    if (f === 'help') return toggleHelp();
    if (/^l(row|col|hide|reset)$/.test(f) && ft === 'markdown') {
      if (f === 'lhide') { if (mpos.dock) delete mpos.dock; else mpos.dock = 'right'; }
      else if (f === 'lreset') { delete mpos.w; delete mpos.h; delete mpos.dock; }
      else mpos.dock = f === 'lrow' ? 'right' : 'bottom';
      return mset();
    }
    if (/^l(row|col|hide|reset)$/.test(f)) {
      if (L) { if (f === 'lhide') L.setHidden(!L.hidden); else L.layout({ lrow: 'row', lcol: 'col', lreset: 'reset' }[f]); }
      return updateBar();
    }
    if (f === 'sedit') return toggleSafariEdit();
    if (f === 'theme') return setMode(MODES[(MODES.indexOf(mode) + 1) % MODES.length]);
    if (f === 'refresh') return refresh();
    if (f === 'save') return save();
    if (f === 'resolve') return diskDialog();
    if (f === 'undo' || f === 'redo') return nvimUndo(f);
    const el = activeBlock();
    if (!el || el.dataset.k === 'table') return status('click into a paragraph, heading or list item first', true);
    format(f, el);
  });

  let modified = false, diskChanged = false;
  const showSaved = () => {
    const b = top.querySelector('[data-f="save"]');
    b.disabled = !dirty();
    b.classList.toggle('on', dirty());
    top.querySelector('[data-f="resolve"]').hidden = !diskChanged;
    document.title = (dirty() ? '• ' : '') + name + ' · markbridge';
  };

  // Writes the buffer with :write. Edits only change the buffer, so this is the page's save.
  async function save() {
    await sendAll();
    if (!dlg.hidden) return note('not saved: answer the dialog first'); // an edit just met a conflict
    try {
      const r = await fetch('/save', { method: 'POST', headers: H, body: JSON.stringify({ id: bufId }) });
      const j = await r.json();
      if (r.ok) {
        modified = j.modified;
        for (const c of Object.values(css)) { // stylesheets opened by the page are saved with it
          if (!c.modified) continue;
          const cr = await fetch(`/save?x=${c.id}`, { method: 'POST', headers: H, body: JSON.stringify({ id: c.id }) });
          if (cr.ok) c.modified = (await cr.json()).modified;
        }
        showSaved(); drawTabs(); status('saved ' + new Date().toLocaleTimeString());
      }
      else if (r.status === 409) diskDialog();
      else status(j.error || 'could not save', true);
    } catch { status('reconnecting…', true); }
  }

  async function nvimUndo(which) {
    await sendAll();
    if (!dlg.hidden) return note('not undone: answer the dialog first'); // or it would undo nvim's own change
    try { await fetch('/undo', { method: 'POST', headers: H, body: JSON.stringify({ id: bufId, redo: which === 'redo' }) }); tick = -1; } catch { status('reconnecting…', true); }
  }

  // Reload from nvim and tell it to re-read the file when the buffer has no unsaved edits.
  async function refresh() {
    await sendAll();
    try { await fetch('/refresh', { method: 'POST', headers: H, body: '{}' }); tick = -1; status('refreshed'); } catch { status('reconnecting…', true); }
  }

  const help = document.getElementById('help');
  const toggleHelp = () => { help.hidden = !help.hidden; relink.textContent = 'Ask again for every link'; };
  help.addEventListener('click', ev => { if (ev.target === help || ev.target.closest('.close')) help.hidden = true; });
  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && !help.hidden) help.hidden = true;
    if (ev.key === 'Escape' && !dlg.hidden) closeDlg();
    if ((ev.metaKey || ev.ctrlKey) && ev.key === '/') { ev.preventDefault(); toggleHelp(); }
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 's') { ev.preventDefault(); save(); }
    // Undo is nvim's: each browser edit is one nvim undo step, so the two stay in step.
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'z' && !(ev.target.closest && ev.target.closest('textarea, input'))) {
      ev.preventDefault();
      nvimUndo(ev.shiftKey ? 'redo' : 'undo');
    }
  });

  // Reflect the caret's formatting on the buttons; text tools need a focused block.
  const TEXT_TOOLS = /^(bold|italic|strike|code|link|p|h[1-6]|ul|ol|task)$/;
  function updateBar() {
    const el = activeBlock();
    for (const b of top.querySelectorAll('[data-f]')) {
      const f = b.dataset.f;
      if (f === 'sedit') b.hidden = !(SAFARI && ft === 'html');
      b.disabled = f === 'save' ? !dirty() : TEXT_TOOLS.test(f) && (!el || el.dataset.k === 'table');
      let on = f === 'sedit' ? safariEdit : f === 'save' ? dirty() : f === 'lhide' && (ft === 'html' ? !!(L && L.hidden) : !!mpos.dock);
      if (el) {
        if (f === 'bold' || f === 'italic') on = document.queryCommandState(f);
        else if (f === 'strike') on = document.queryCommandState('strikeThrough');
        else if (/^h[1-6]$/.test(f)) on = el.tagName === f.toUpperCase();
        else if (f === 'p') on = el.tagName === 'P';
        else if (f === 'ul' || f === 'ol') on = !!el.closest(f === 'ul' ? 'ul' : 'ol');
      }
      b.classList.toggle('on', on);
    }
  }
  document.addEventListener('selectionchange', updateBar);
  document.addEventListener('focusout', () => setTimeout(updateBar, 0));
  updateBar();

  // ---- block handle: move, delete, turn into, insert below ---------------------------------
  const hnd = document.createElement('div');
  hnd.id = 'hnd';
  hnd.hidden = true;
  hnd.innerHTML = '<button title="Block actions">⋮⋮</button><div id="menu" hidden></div>';
  document.body.append(hnd);
  const menu = hnd.querySelector('#menu');
  let target = null;

  const topBlocks = () => [...doc.children].filter(c => c.dataset && c.dataset.s !== undefined);
  const rangeOf = el => C.span(el, lines);

  doc.addEventListener('mousemove', ev => {
    if (!menu.hidden) return;
    const el = ev.target.closest && ev.target.closest('#doc > [data-s]');
    if (!el) return;
    target = el;
    const r = el.getBoundingClientRect();
    hnd.hidden = false;
    hnd.style.top = r.top + scrollY + 'px';
    hnd.style.left = r.left + scrollX - 34 + 'px';
  });
  document.addEventListener('mousedown', ev => { if (!hnd.contains(ev.target)) { menu.hidden = true; } });
  document.addEventListener('mousemove', ev => {
    if (menu.hidden && !doc.contains(ev.target) && !hnd.contains(ev.target)) hnd.hidden = true;
  });

  const INSERT = [['Paragraph', 'p'], ['Heading', 'h2'], ['Bullet list', 'ul'], ['Numbered list', 'ol'], ['Task list', 'task'], ['Quote', 'quote'], ['Code block', 'code'], ['Mermaid diagram', 'mermaid'], ['Math block', 'math'], ['Table', 'table'], ['Divider', 'hr']];
  const TURN = [['Paragraph', 'p'], ['Heading 1', 'h1'], ['Heading 2', 'h2'], ['Heading 3', 'h3'], ['Bullet list', 'ul'], ['Numbered list', 'ol'], ['Task list', 'task']];

  hnd.querySelector('button').addEventListener('click', () => {
    if (!target) return;
    const k = target.dataset.k, items = [['Move up', 'up'], ['Move down', 'down'], ['Delete', 'del']];
    const part = (title, list, p) => `<h6>${title}</h6>` + list.map(([n, v]) => `<button data-a="${p}:${v}">${n}</button>`).join('');
    menu.innerHTML = items.map(([n, v]) => `<button data-a="${v}">${n}</button>`).join('')
      + ((k === 'p' || k === 'h') && target.dataset.l === '0' ? part('Turn into', TURN, 'turn') : '')
      + part('Insert below', INSERT, 'ins');
    menu.hidden = false;
    // Opens downwards, slides up when the block is low on the page.
    const r = hnd.getBoundingClientRect();
    menu.style.top = Math.max(Math.min(24, innerHeight - r.top - menu.offsetHeight - 8), 52 - r.top) + 'px';
  });

  menu.addEventListener('click', ev => {
    const a = ev.target.dataset && ev.target.dataset.a;
    if (!a || !target) return;
    menu.hidden = true;
    const el = target, [s, e] = rangeOf(el), [act, arg] = a.split(':');
    const tops = topBlocks(), i = tops.indexOf(el);
    if (act === 'del') return structural(C.deleteBlock(lines, [s, e]));
    if (act === 'up' || act === 'down') {
      const other = tops[i + (act === 'up' ? -1 : 1)];
      if (!other) return;
      const [a1, b1] = act === 'up' ? [[s, e], rangeOf(other)] : [rangeOf(other), [s, e]];
      return structural(C.swapBlocks(lines, a1, b1));
    }
    if (act === 'turn') {
      const c = C.convertBlock(el, lines, el.dataset.k, arg);
      if (c) structural({ ...c, old: lines.slice(c.s, c.e) }, { line: c.s, atEnd: true });
      return;
    }
    if (act === 'ins') {
      const tpl = C.TEMPLATES[arg];
      structural({ s: e, e, old: [], lines: ['', ...tpl] }, { line: e + 1, atEnd: false, select: true });
    }
  });

  // Row/column buttons under the table being edited. mousedown is cancelled so the cell keeps focus.
  const tb = document.createElement('div');
  tb.id = 'tbl';
  tb.hidden = true;
  tb.innerHTML = '<button data-op="addRow">+ row</button><button data-op="addCol">+ col</button><button data-op="delRow">- row</button><button data-op="delCol">- col</button>';
  document.body.append(tb);
  const cellIn = () => { const n = document.activeElement; return n && n.closest && n.closest('td, th') && n.closest('[data-k="table"]') ? n.closest('td, th') : null; };
  function placeToolbar() {
    const c = cellIn();
    tb.hidden = !c;
    if (!c) return;
    const r = c.closest('table').getBoundingClientRect();
    tb.style.top = r.top + scrollY - tb.offsetHeight - 2 + 'px'; // above the table: below it would cover the next block
    tb.style.left = r.right + scrollX - tb.offsetWidth + 'px';
  }
  function tableOp(op, cell) {
    const el = cell.closest('table'), row = cell.parentElement.rowIndex, col = cell.cellIndex;
    const next = op === 'addRow' ? C.tableOps.addRow(el, row)
      : op === 'delRow' ? C.tableOps.delRow(el, row)
      : op === 'addCol' ? C.tableOps.addCol(el, col)
      : C.tableOps.delCol(el, col);
    if (!next) return;
    next.focus();
    pending = el;
    flush(el);
    placeToolbar();
  }
  tb.addEventListener('mousedown', ev => ev.preventDefault());
  tb.addEventListener('click', ev => {
    const op = ev.target.dataset && ev.target.dataset.op, c = cellIn();
    if (op && c) tableOp(op, c);
  });
  document.addEventListener('focusin', placeToolbar);
  document.addEventListener('focusout', () => setTimeout(placeToolbar, 0));

  function scrollTo(line) {
    if (ft === 'html') {
      const off = shownSrc ? shownSrc.split('\n').slice(0, line).join('\n').length : 0;
      let best = -1;
      viewMap.forEach((m, i) => { if (m.s <= off && (best < 0 || m.s >= viewMap[best].s)) best = i; });
      const el = best >= 0 && pv.contentDocument && pv.contentDocument.querySelector(`[data-mb="${best}"]`);
      if (el) el.scrollIntoView({ behavior: reduceMotion.matches ? 'auto' : 'smooth', block: 'center' });
      return;
    }
    let best = null;
    for (const el of doc.querySelectorAll('[data-s]')) if (+el.dataset.s <= line - 1) best = el; else break;
    if (best) best.scrollIntoView({ behavior: reduceMotion.matches ? 'auto' : 'smooth', block: 'center' });
  }

  let serverTheme; // in memory too: storage may be blocked or fail to write
  async function poll() {
    let delay = 500;
    if (!pending && !inflight && !ghost && !rawEdit && !waiting.size && !srcDirty) {
      try {
        const hrefs = ft === 'html' ? cssDeps().map(encodeURIComponent) : [];
        const r = await fetch(`/state?tick=${tick}&id=${bufId}${hrefs.length ? '&deps=' + hrefs.join(',') : ''}`, { headers: H });
        if (r.status === 410) return status('buffer closed in nvim: preview stopped', true);
        if (r.status === 403) return status('token rejected: open the URL from :Markbridge url', true);
        const j = await r.json();
        fails = 0;
        if (j.remote_css) remoteMode = j.remote_css;
        { const o = keep.get('markbridge-safari-edit'); safariEdit = o === null ? !!j.safari_edit : o === '1'; }
        if (j.theme && j.theme !== serverTheme) {
          serverTheme = j.theme;
          if (j.theme !== keep.get('markbridge-server-theme')) { keep.set('markbridge-server-theme', j.theme); setMode(j.theme); }
        }
        if (!j.same && !pending && !rawEdit && !waiting.size && !srcDirty) {
          if (j.id !== bufId) { for (const k of Object.keys(css)) { delete css[k]; delete eds[cid(k)]; } shownSrc = null; depVer = {}; }
          tick = j.tick; bufId = j.id; lines = j.lines; name = j.name; ft = j.ft === 'html' ? 'html' : 'markdown';
          const keep = document.activeElement && document.activeElement.isContentEditable ? null : window.scrollY;
          render();
          if (keep != null) window.scrollTo(0, keep);
          showSaved();
        }
        if (j.deps) swapStyles(j.deps);
        if (ft === 'html' && !srcDirty) for (const k of cssDeps()) await pullCss(k, false).catch(() => {});
        if (typeof j.modified === 'boolean' && j.modified !== modified) { modified = j.modified; showSaved(); }
        if (!!j.disk_changed !== diskChanged) { diskChanged = !!j.disk_changed; showSaved(); }
        if (j.disk_changed) status('file changed on disk: Resolve', true);
        else if (!pending && Date.now() > noted) status('synced');
        if (j.cursor && j.cursor !== lastCursor) { lastCursor = j.cursor; if (!document.activeElement.isContentEditable) scrollTo(j.cursor); }
      } catch {
        fails++;
        status(fails > 10 ? 'nvim preview stopped. Restart it and open the new URL' : 'reconnecting…', true);
        delay = Math.min(500 * 2 ** Math.min(fails, 4), 8000);
      }
    }
    setTimeout(poll, delay);
  }
  showSaved();
  poll();
})();
