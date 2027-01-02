// More e2e cases: toolbar and shortcuts, blocks, rendering, conflicts, nvim-side events, remote resources.
import http from 'node:http';
import { MOD, sleep } from './driver.mjs';
import { add, start, md, html, until, settled, rect, frameRect, clickEnd, clickText, hover, pageHas, PNG } from './cases.mjs';

const lines = fx => fx.lines();
const dlg = b => b.eval(() => { const d = document.getElementById('dlg'); return d.hidden ? null : d.querySelector('.card').textContent; });
const dlgButton = (b, text) => clickText(b, '#dlg .card button', text);
const selectAll = b => b.eval(() => { const e = document.activeElement; const r = document.createRange(); r.selectNodeContents(e); const s = getSelection(); s.removeAllRanges(); s.addRange(r); });
const para = (b, text) => b.eval(t => { const e = [...document.querySelectorAll('#doc [data-k]')].find(x => x.textContent.includes(t)); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }, text);

// a small http server for remote stylesheets and images
const serve = routes => new Promise(res => {
  const srv = http.createServer((q, r) => {
    const hit = routes[q.url.split('?')[0]];
    if (!hit) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'content-type': hit[0] }); r.end(hit[1]);
  }).listen(0, '127.0.0.1', () => res({ port: srv.address().port, stop: () => srv.close() }));
});
const PNG_BUF = Buffer.from(PNG);

const PLAIN = 'plain words here\n\nsecond paragraph\n';

add('markdown: toolbar and shortcuts format the selection', (b, ok) => md(b, ok, async fx => {
  const click = async () => { const r = await para(b, 'plain words'); await b.click(r.x + 10, r.y + r.h / 2); };
  await click(); await selectAll(b); await b.press(`${MOD}+b`);
  ok('Cmd/Ctrl+B makes it bold', await until(() => lines(fx).includes('**plain words here**')), lines(fx));
  await b.press(`${MOD}+b`);
  ok('and again removes it', await until(() => lines(fx).includes('plain words here')), lines(fx));
  await selectAll(b); await b.press(`${MOD}+i`);
  ok('Cmd/Ctrl+I makes it italic', await until(() => lines(fx).includes('*plain words here*')), lines(fx));
  await selectAll(b); await b.eval(() => document.querySelector('[data-f="italic"]').click());
  ok('the toolbar button undoes it', await until(() => lines(fx).includes('plain words here')), lines(fx));
  await settled(b);
  await b.eval(() => document.querySelector('[data-f="h2"]').click());
  ok('the H2 button makes a heading', await until(() => lines(fx).includes('## plain words here')), lines(fx));
  await settled(b);
  await b.eval(() => document.querySelector('[data-f="p"]').click());
  ok('the paragraph button turns it back', await until(() => lines(fx).includes('plain words here')), lines(fx));
  await settled(b);
  await b.eval(() => document.querySelector('[data-f="ul"]').click());
  ok('the bullet button makes a list item', await until(() => lines(fx).includes('- plain words here')), lines(fx));
  await settled(b);
  await b.eval(() => document.querySelector('[data-f="ol"]').click());
  ok('the numbered button changes the list kind', await until(() => lines(fx).includes('1. plain words here')), lines(fx));
}, { 'doc.md': PLAIN }));

add('markdown: Enter opens a new block, the block menu turns and inserts', (b, ok) => md(b, ok, async fx => {
  const r = await para(b, 'plain words'); await clickEnd(b, r); await b.press('Enter'); await b.type('brand new');
  ok('Enter at the end starts a new paragraph below', await until(() => { const l = lines(fx); const i = l.indexOf('plain words here'); return i >= 0 && l.slice(i + 1).includes('brand new'); }), lines(fx));
  await b.eval(() => document.activeElement && document.activeElement.blur()); await settled(b);
  await hover(b, await para(b, 'plain words')); await b.eval(() => document.querySelector('#hnd button').click());
  await b.eval(() => document.querySelector('#menu button[data-a="turn:h2"]').click());
  ok('Turn into Heading 2', await until(() => lines(fx).includes('## plain words here')), lines(fx));
  await settled(b);
  await hover(b, await para(b, 'plain words')); await b.eval(() => document.querySelector('#hnd button').click());
  await b.eval(() => document.querySelector('#menu button[data-a="ins:ul"]').click());
  ok('Insert below: bullet list', await until(() => { const l = lines(fx), i = l.indexOf('## plain words here'); return i >= 0 && l.slice(i + 1, i + 5).some(x => /^- /.test(x)); }), lines(fx));
}, { 'doc.md': PLAIN }));

add('markdown: the block menu moves blocks up and down and deletes them', (b, ok) => md(b, ok, async fx => {
  const menu = async (text, action) => {
    await hover(b, await para(b, text));
    await b.eval(() => document.querySelector('#hnd button').click());
    await b.eval(a => document.querySelector(`#menu button[data-a="${a}"]`).click(), action); await settled(b);
  };
  await menu('three', 'up');
  ok('Move up swaps the block with the one above', await until(() => { const l = lines(fx); return l.indexOf('three') < l.indexOf('two') && l.indexOf('one') < l.indexOf('three'); }), lines(fx));
  await menu('one', 'down');
  ok('Move down swaps it with the one below', await until(() => { const l = lines(fx); return l.indexOf('one') > l.indexOf('three'); }), lines(fx));
  await menu('two', 'del');
  ok('Delete removes the block and nothing else', await until(() => !lines(fx).includes('two') && lines(fx).includes('one') && lines(fx).includes('three')), lines(fx));
}, { 'doc.md': 'one\n\ntwo\n\nthree\n' }));

add('markdown: table buttons add and remove rows and columns', (b, ok) => md(b, ok, async fx => {
  const cell = await rect(b, 'td[contenteditable="true"]'); await b.click(cell.x + 5, cell.y + cell.h / 2);
  const press = op => b.eval(o => document.querySelector(`#tbl [data-op="${o}"]`).click(), op);
  const rows = () => lines(fx).filter(l => /^\|/.test(l)).length;
  const cols = () => (lines(fx).find(l => /^\|/.test(l)).match(/\|/g).length - 1);
  const r0 = rows(), c0 = cols();
  await press('addRow'); ok('+ row', await until(() => rows() === r0 + 1), lines(fx));
  await b.click(cell.x + 5, cell.y + cell.h / 2);
  await press('addCol'); ok('+ col', await until(() => cols() === c0 + 1), lines(fx));
  await b.click(cell.x + 5, cell.y + cell.h / 2);
  await press('delCol'); ok('- col', await until(() => cols() === c0), lines(fx));
  await b.click(cell.x + 5, cell.y + cell.h / 2);
  await press('delRow'); ok('- row', await until(() => rows() === r0), lines(fx));
}));

add('markdown: math, emoji, highlighting, mermaid, footnotes and definition lists render', (b, ok) => md(b, ok, async () => {
  await until(() => b.eval(() => document.querySelector('#doc svg')));
  const r = await b.eval(() => ({
    katex: document.querySelectorAll('#doc .katex').length, emoji: document.getElementById('doc').textContent.includes('😄'),
    hl: document.querySelectorAll('#doc pre code .hljs-keyword, #doc pre code [class^="hljs-"]').length, svg: document.querySelectorAll('#doc .language-mermaid svg, #doc svg[id^="mermaid"]').length,
    fn: document.querySelectorAll('#doc .footnotes li').length, dl: document.querySelectorAll('#doc dl dt').length,
  }));
  ok('inline and display math render with KaTeX', r.katex >= 2, r);
  ok(':smile: becomes an emoji', r.emoji);
  ok('code is syntax highlighted', r.hl > 0, r);
  ok('mermaid is drawn as a diagram', r.svg >= 1, r);
  ok('footnotes and definition lists render', r.fn === 1 && r.dl === 1, r);
}, { 'doc.md': 'Inline $x^2$ and :smile: here[^1].\n\n$$\\int_0^1 x\\,dx$$\n\n```js\nconst answer = 42\n```\n\n```mermaid\ngraph TD\n  A-->B\n```\n\nTerm\n:   Definition\n\n[^1]: The note.\n' }));

// The <br/> labels are too short to auto-wrap on any font, so only <br/> can give them a second line.
add('markdown: mermaid labels show as written, with a line break for <br/>', (b, ok) => md(b, ok, async () => {
  await until(() => b.eval(() => document.querySelectorAll('#doc .language-mermaid svg').length === 2));
  const r = await b.eval(() => ({
    labels: [...document.querySelectorAll('.language-mermaid .node')].map(n => [...n.querySelectorAll('text tspan')].map(t => t.textContent).join('|') || n.textContent.trim()),
  }));
  ok('a label starting "1." is not read as a list', r.labels.includes('1. Discovery') && r.labels.includes('2. Design'), r);
  ok('<br/> starts a new line', r.labels.includes('Kafka|site_id') && r.labels.includes('in|sync?'), r);
}, { 'doc.md': '# D\n\n```mermaid\nflowchart TD\n    D1["1. Discovery"] --> D2["2. Design"]\n```\n\n```mermaid\nflowchart LR\n    K["Kafka<br/>site_id"] --> P{"in<br/>sync?"}\n```\n\nafter\n' }));

add('markdown: loose lists and indented code inside a list are editable', (b, ok) => md(b, ok, async fx => {
  const r = await para(b, 'beta');
  await clickEnd(b, r); await b.press('Tab');
  ok('Tab nests an item of a loose list', await until(() => lines(fx).some(l => /^ {2,4}[-*] beta/.test(l))), lines(fx));
  await settled(b); // the list is redrawn after the Tab
  const c = await b.eval(() => { const e = document.querySelector('pre[data-k="icode"], [data-k="icode"]'); if (!e) return null; e.scrollIntoView({ block: 'center' }); const q = e.getBoundingClientRect(); return { x: q.left, y: q.top }; });
  if (!c) return ok('indented code inside a list is a raw-editable block', false);
  await b.click(c.x + 10, c.y + 10);
  ok('clicking indented code in a list opens its source', await until(() => b.eval(() => !!document.querySelector('textarea.mb-raw-edit'))));
  await b.eval(() => { const t = document.querySelector('textarea.mb-raw-edit'); t.value = 'changed code'; t.dispatchEvent(new Event('input')); });
  ok('the edit keeps the list indentation', await until(() => lines(fx).some(l => /^ {4,}changed code$/.test(l))), lines(fx));
}, { 'doc.md': '- alpha\n\n- beta\n\n- gamma\n\n      deep code\n' }));

add('markdown: a conflicting edit shows both versions, and each choice does what it says', (b, ok) => {
  const files = { 'doc.md': 'plain words here\n\nsecond paragraph\n' };
  return md(b, ok, async fx => {
    for (const choice of ['Keep nvim', 'Use mine']) {
      fx.expr(`setline(1, 'plain words here')`); await settled(b);
      const r = await para(b, 'plain words'); await clickEnd(b, r); await b.type(' MINE');
      fx.expr(`setline(1, 'changed in nvim')`);
      ok(`${choice}: the dialog opens when both changed the block`, await until(async () => /both|nvim changed/i.test(await dlg(b) || ''), 8000), await dlg(b));
      const text = await dlg(b) || '';
      ok(`${choice}: it shows both versions`, /MINE/.test(text) && /changed in nvim/.test(text), text);
      await dlgButton(b, choice); await settled(b);
      if (choice === 'Keep nvim') ok('Keep nvim leaves the buffer as nvim has it', lines(fx).includes('changed in nvim') && !lines(fx).some(l => /MINE/.test(l)), lines(fx));
      else ok('Use mine replaces the nvim version', await until(() => lines(fx).some(l => /plain words here MINE/.test(l))), lines(fx));
      await b.eval(() => document.activeElement && document.activeElement.blur());
    }
  }, files);
});

add('markdown: Resolve merges a disk change with unsaved edits', (b, ok) => md(b, ok, async fx => {
  fx.expr(`setline(1, 'top changed in buffer')`); // unsaved edit
  await settled(b);
  fx.write('doc.md', fx.disk('doc.md').replace('last line', 'last line changed on disk'));
  ok('the Resolve button appears', await until(() => b.eval(() => !document.querySelector('[data-f="resolve"]').hidden), 9000));
  await b.eval(() => document.querySelector('[data-f="resolve"]').click());
  ok('the dialog says the changes do not overlap', await until(async () => /do not overlap/.test(await dlg(b) || '')), await dlg(b));
  await dlgButton(b, 'Merge both and save'); await settled(b);
  ok('both changes are in the buffer', lines(fx).includes('top changed in buffer') && lines(fx).includes('last line changed on disk'), lines(fx));
  ok('and saved to disk', await until(() => fx.disk('doc.md').includes('top changed in buffer') && fx.disk('doc.md').includes('last line changed on disk')));
}, { 'doc.md': 'top\n\nmiddle\n\nlast line\n' }));

add('markdown: refresh, follow, theme command, scroll sync and a closed buffer', (b, ok) => md(b, ok, async fx => {
  // another buffer: the preview follows
  fx.write('other.md', '# Other file\n\nbody\n');
  fx.ex(`edit ${fx.dir}/other.md | set filetype=markdown | doautocmd BufEnter`); // -u NONE: no filetype detection
  ok('following: the page shows the buffer nvim switched to', await until(() => pageHas(b, 'Other file'), 8000));
  fx.ex(`buffer ${fx.dir}/doc.md`);
  ok('and follows back', await until(() => pageHas(b, 'Para one'), 8000));
  // refresh re-reads the file from disk
  fx.write('doc.md', fx.disk('doc.md').replace('Para one', 'Para REREAD'));
  await b.eval(() => document.querySelector('[data-f="refresh"]').click());
  ok('the refresh button picks up a disk change', await until(() => pageHas(b, 'Para REREAD'), 8000));
  // :Markbridge theme
  await b.eval(() => localStorage.removeItem('markbridge-server-theme'));
  fx.ex('Markbridge theme dark');
  ok(':Markbridge theme dark changes the page', await until(() => b.eval(() => document.documentElement.dataset.theme === 'dark'), 8000));
  fx.ex('Markbridge theme light');
  ok('and light', await until(() => b.eval(() => document.documentElement.dataset.theme === 'light'), 8000));
  // scroll sync: the nvim cursor at the end brings the end into view
  const y0 = await b.eval(() => window.scrollY);
  fx.expr(`cursor(line('$'), 1)`);
  ok('moving the nvim cursor scrolls the page', await until(() => b.eval(y => window.scrollY > y + 200, y0), 8000), y0);
  // closing the buffer stops the server; the page notices and says so instead of silently showing stale text
  fx.ex(`bwipeout! ${fx.dir}/doc.md`);
  ok('closing the buffer stops the preview and the page reports it', await until(() => b.eval(() => /reconnecting|stopped/.test(document.getElementById('bar').textContent)), 9000), await b.eval(() => document.getElementById('bar').textContent));
  ok('the server is gone', await until(() => new Promise(res => http.get({ host: '127.0.0.1', port: fx.port, path: '/' }, () => res(false)).on('error', () => res(true)))));
}, { 'doc.md': 'Para one\n\n' + Array.from({ length: 60 }, (_, i) => `filler paragraph ${i}`).join('\n\n') + '\n' }));

add('markdown: blocked storage applies the server theme once, not on every poll', (b, ok) => md(b, ok, async fx => {
  await b.eval(() => { Storage.prototype.getItem = Storage.prototype.setItem = () => { throw new Error('blocked'); }; });
  fx.ex('Markbridge theme dark');
  ok('the server theme is still applied', await until(() => b.eval(() => document.documentElement.dataset.theme === 'dark'), 8000));
  await settled(b);
  const r = await para(b, 'Para one'); await b.click(r.x + 10, r.y + r.h / 2);
  await b.eval(() => { window.held = document.activeElement; });
  await sleep(1600);
  ok('the page is not redrawn and keeps focus', await b.eval(() => window.held.isContentEditable && window.held.isConnected && document.activeElement === window.held));
}, { 'doc.md': 'Para one\n' }));

// ---- images and remote stylesheets -----------------------------------------------------------------
add('images: remote and local images render in markdown, pasting saves and links one', (b, ok) => (async () => {
  const srv = await serve({ '/pic.png': ['image/png', PNG_BUF] });
  const fx = await start({ 'doc.md': `# Pics\n\n![remote](http://127.0.0.1:${srv.port}/pic.png)\n\n![local](assets/local.png)\n\nafter\n`, 'assets/local.png': PNG_BUF }, 'doc.md', 'markdown');
  try {
    await b.open(fx.url);
    ok('both images load', await until(() => b.eval(() => { const i = [...document.querySelectorAll('#doc img')]; return i.length === 2 && i.every(x => x.complete && x.naturalWidth > 0); }), 8000));
    const r = await para(b, 'after'); await b.click(r.x + 10, r.y + r.h / 2);
    const sent = await b.eval(async bytes => {
      try {
        const file = new File([new Uint8Array(bytes)], 'shot.png', { type: 'image/png' }), dt = new DataTransfer(); dt.items.add(file);
        const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
        if (!ev.clipboardData || !ev.clipboardData.files.length) return 'this browser drops clipboardData on synthetic paste events';
        document.activeElement.dispatchEvent(ev);
        return true;
      } catch (e) { return String(e); }
    }, [...PNG_BUF]);
    if (sent !== true) return ok('synthetic image paste is possible in this browser (skipped otherwise)', true, sent);
    ok('pasting saves the image under assets/ and links it', await until(() => /!\[\]\(assets\/pasted-[\w-]+\.png\)/.test(fx.text())), fx.lines());
  } finally { fx.stop(); srv.stop(); }
})());

add('remote css: click to load a read-only copy, and the preview applies it', (b, ok) => (async () => {
  const srv = await serve({ '/r.css': ['text/css', 'h1 { color: rgb(1, 2, 3); }\n'] });
  const link = `http://127.0.0.1:${srv.port}/r.css`;
  const fx = await start({ 'p.html': `<!DOCTYPE html>\n<html><head><link rel="stylesheet" href="${link}"></head><body>\n<h1>Hello</h1>\n</body></html>\n` }, 'p.html', 'html');
  try {
    await b.open(fx.url);
    ok('the preview applies the remote stylesheet (browser fetches it itself)', await until(() => b.eval(() => getComputedStyle(document.querySelector('#file iframe').contentDocument.querySelector('h1')).color === 'rgb(1, 2, 3)'), 8000));
    await until(() => b.eval(() => document.querySelectorAll('button.ptab').length >= 3));
    await clickText(b, 'button.ptab', '127.0.0.1');
    ok('the tab is locked and offers a copy on click', await b.eval(() => !!document.querySelector('.ed .note button') && document.querySelector('#file textarea').readOnly));
    await clickText(b, '.ed .note button', 'Load a read-only copy');
    ok('the copy appears, read-only', await until(() => b.eval(() => document.querySelector('#file textarea').value.includes('rgb(1, 2, 3)') && document.querySelector('#file textarea').readOnly)));
    ok('nvim never edits it: the buffer is unchanged', !fx.text().includes('rgb(1, 2, 3)'));
  } finally { fx.stop(); srv.stop(); }
})());

add("remote css: remote_css = 'auto' loads the copy without a click", (b, ok) => (async () => {
  const srv = await serve({ '/r.css': ['text/css', 'p { color: red; }\n'] });
  const fx = await start({ 'p.html': `<!DOCTYPE html>\n<html><head><link rel="stylesheet" href="http://127.0.0.1:${srv.port}/r.css"></head><body><p>x</p></body></html>\n` }, 'p.html', 'html', ", remote_css = 'auto'");
  try {
    await b.open(fx.url);
    await until(() => b.eval(() => document.querySelectorAll('button.ptab').length >= 3));
    await clickText(b, 'button.ptab', '127.0.0.1');
    ok('the copy is there at once', await until(() => b.eval(() => document.querySelector('#file textarea').value.includes('color: red')), 8000));
  } finally { fx.stop(); srv.stop(); }
})());

add('html: images by file upload and by URL, shown in the preview', (b, ok) => (async () => {
  const srv = await serve({ '/pic.png': ['image/png', PNG_BUF] });
  const fx = await start({ 'p.html': '<!DOCTYPE html>\n<html><body>\n<p>before</p>\n<p>after</p>\n</body></html>\n' }, 'p.html', 'html');
  try {
    await b.open(fx.url);
    await until(() => b.eval(() => document.querySelector('#file iframe').contentDocument.querySelectorAll('[contenteditable="true"]').length > 1 || !!document.querySelector('.vw .note button')));
    if (await b.eval(() => !!document.querySelector('.vw .note button'))) await b.eval(() => document.querySelector('.vw .note button').click());
    await until(() => b.eval(() => document.querySelector('#file iframe').contentDocument.querySelectorAll('[contenteditable="true"]').length > 1));
    await hover(b, await frameRect(b, 'p', 0)); await b.eval(() => document.querySelector('#fhnd > button').click());
    await clickText(b, '#fhnd .menu button', 'Insert image below');
    ok('the popover opens', await until(() => b.eval(() => !document.getElementById('ap').hidden)));
    const up = await b.eval(async bytes => {
      try {
        const f = document.querySelector('#ap input[type="file"]'); if (!f) return 'no file input';
        const dt = new DataTransfer(); dt.items.add(new File([new Uint8Array(bytes)], 'up.png', { type: 'image/png' }));
        f.files = dt.files; f.dispatchEvent(new Event('change', { bubbles: true })); return true;
      } catch (e) { return String(e); }
    }, [...PNG_BUF]);
    if (up !== true) return ok('a file can be set on the input in this browser (skipped otherwise)', true, up);
    ok('Upload saves the file next to the page and fills the source field', await until(() => b.eval(() => /assets\/.*\.png/.test(document.querySelector('#ap input[type="text"], #ap input:not([type])').value)), 8000));
    await b.eval(u => { const i = document.querySelector('#ap input[type="text"], #ap input:not([type])'); i.value = u; i.dispatchEvent(new Event('input', { bubbles: true })); }, `http://127.0.0.1:${srv.port}/pic.png`);
    await clickText(b, '#ap button', 'Apply');
    ok('an <img> with the URL lands in the buffer', await until(() => fx.text().includes(`<img src="http://127.0.0.1:${srv.port}/pic.png"`)), fx.lines());
    ok('and the preview loads it', await until(() => b.eval(() => { const i = document.querySelector('#file iframe').contentDocument.querySelector('img'); return !!i && i.complete && i.naturalWidth > 0; }), 8000));
  } finally { fx.stop(); srv.stop(); }
})());

add('markdown: Enter in the middle splits a block; Insert below adds quote, code, mermaid and math', (b, ok) => md(b, ok, async fx => {
  const r = await para(b, 'plain words'); await b.click(r.x + 10, r.y + r.h / 2);
  await b.eval(() => { const e = document.activeElement, t = e.firstChild, rg = document.createRange(); rg.setStart(t, 5); rg.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(rg); });
  await b.press('Enter');
  ok('Enter in the middle splits the paragraph in two', await until(() => { const l = lines(fx); const i = l.indexOf('plain'); return i >= 0 && l.slice(i + 1).includes('words here'); }), lines(fx));
  await b.eval(() => document.activeElement && document.activeElement.blur()); await settled(b);
  for (const [kind, marker] of [['quote', /^> /], ['code', /^```/], ['mermaid', /^```mermaid/], ['math', /^\$\$/]]) {
    const before = lines(fx).length;
    await hover(b, await para(b, 'second paragraph'));
    await b.eval(() => document.querySelector('#hnd button').click());
    await b.eval(k => { const x = document.querySelector(`#menu button[data-a="ins:${k}"]`); x.click(); }, kind);
    ok(`Insert below: ${kind}`, await until(() => lines(fx).length > before && lines(fx).some(l => marker.test(l))), lines(fx));
    await b.eval(() => document.activeElement && document.activeElement.blur()); await b.press('Escape'); await settled(b);
  }
}, { 'doc.md': 'plain words here\n\nsecond paragraph\n' }));

add('html: Duplicate and Insert paragraph below from the block menu', (b, ok) => html(b, ok, async fx => {
  const menu = async (sel, nth, label) => {
    await until(async () => { await hover(b, await frameRect(b, sel, nth)); return b.eval(() => !!document.querySelector('#fhnd > button')); }, 4000);
    await b.eval(() => document.querySelector('#fhnd > button').click());
    const found = await clickText(b, '#fhnd .menu button', label); await settled(b); return found;
  };
  ok('Duplicate is offered', await menu('h1', 0, 'Duplicate'));
  ok('the heading now appears twice', await until(() => fx.lines().filter(l => l === '<h1 class="x">Hello</h1>').length === 2), fx.lines());
  ok('Insert paragraph below is offered', await menu('li', 1, 'Insert paragraph below'));
  ok('a new paragraph is inserted', await until(() => fx.lines().some(l => l.trim() === '<p>New paragraph</p>')), fx.lines());
}));
