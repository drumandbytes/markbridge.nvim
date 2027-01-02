// Browser-independent e2e cases. Each one starts its own nvim fixture, drives the page with the driver API
// (real mouse and keyboard), and checks the nvim buffer or the files on disk. Run with test/e2e/run.mjs.
import http from 'node:http';
import { fixture } from './fixture.mjs';
import { MOD, sleep } from './driver.mjs';

export const MD = `---
title: Test
---
# Heading

Para one with *emph*.

- item a
- item b

| a | b |
| --- | --- |
| 1 | 2 |

- [ ] todo

\`\`\`js
let x = 1
\`\`\`

<div align="center"><b>boxed</b></div>

Setext
======

See [the ref][r] and <https://x.io> and a note[^1].

    indented code

Term
:   Definition

[r]: https://example.com
[^1]: The footnote.
`;

export const HTML = `<!DOCTYPE html>
<html><head>
<link rel="stylesheet" href="a.css">
<link rel="stylesheet" href="https://example.invalid/remote.css">
<style>.x{color:green}</style>
</head><body>
<h1 class="x">Hello</h1>
<p>Some <b>bold</b> text &copy; here.</p>
<ul>
  <li>one</li>
  <li>two</li>
</ul>
<table>
  <tr><th>A</th><th>B</th></tr>
  <tr><td>1</td><td>2</td></tr>
</table>
<div><p>deep</p>mixed block</div>
<p>See <a href="https://old.example" title="t">the link</a> now.</p>
<script>document.title = "ran"</script>
</body></html>
`;
export const FILES = { 'p.html': HTML, 'a.css': '@import "base.css";\nh1{color:red}\n', 'base.css': 'p{font-size:20px}\n' };
export const PNG = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 252, 207, 192, 240, 31, 0, 5, 0, 1, 255, 137, 153, 61, 29, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130];

// E2E_SLOW=3 stretches every wait: a container with one CPU runs the browser and nvim about as fast as a tired laptop
export const SLOW = Number(process.env.E2E_SLOW) || 1;
export const until = async (fn, ms = 5000) => { ms *= SLOW; const t = Date.now(); for (;;) { try { const v = await fn(); if (v) return v; } catch {} if (Date.now() - t > ms) return false; await sleep(80); } };

// ---- helpers over the driver -------------------------------------------------------------------
// Resolves once a poll that starts from now on finds nothing new. The page polls only when no edit is typed,
// queued or in flight, so by then all of them reached nvim and the page is drawn from its latest buffer.
export const settled = async (b, ms = 5000) => {
  const done = await b.eval(async limit => {
    if (!window.mbPolls) {
      const real = window.fetch;
      window.mbPolls = new Set();
      window.fetch = (u, o) => {
        const asked = real(u, o);
        if (String(u).startsWith('/state?tick=')) {
          const waiting = [...window.mbPolls];
          asked.then(r => r.clone().json()).then(j => { if (j.same) for (const w of waiting) { window.mbPolls.delete(w); w(); } }, () => {});
        }
        return asked;
      };
    }
    return new Promise(res => {
      const w = () => res(true);
      window.mbPolls.add(w);
      setTimeout(() => { window.mbPolls.delete(w); res(false); }, limit);
    });
  }, ms * SLOW);
  if (!done) throw new Error(`the page did not settle within ${ms * SLOW}ms`);
};
export const rect = (b, sel) => b.eval(s => { const e = document.querySelector(s); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }, sel);
// The frame reloads after an edit; retry until the element exists in the new document.
export const frameRect = async (b, sel, nth = 0) => {
  const r = await until(() => b.eval((s, n) => {
    const f = document.querySelector('#file iframe'), fr = f.getBoundingClientRect();
    const e = f.contentDocument.querySelectorAll(s)[n]; if (!e) return null;
    e.scrollIntoView({ block: 'center' });
    const r = e.getBoundingClientRect();
    return { x: fr.left + r.left, y: fr.top + r.top, w: r.width, h: r.height };
  }, sel, nth));
  if (!r) throw new Error(`frameRect: no ${sel}[${nth}] in the preview frame`);
  return r;
};
export const clickEnd = async (b, r) => { await b.click(r.x + r.w - 4, r.y + r.h / 2); await b.press('End'); };
export const toEnd = b => b.eval(() => { const t = document.querySelector('#file textarea'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); });
export const hover = async (b, r) => { await b.move(r.x + r.w / 2 - 3, r.y + r.h / 2 - 3); await b.move(r.x + r.w / 2, r.y + r.h / 2);  };
export const clickText = (b, sel, text) => b.eval((s, t) => { const e = [...document.querySelectorAll(s)].find(x => x.textContent.includes(t)); if (!e) return false; e.click(); return true; }, sel, text);
export const pageHas = (b, text) => b.eval(t => document.body.innerText.includes(t) || (document.querySelector('#file iframe') && document.querySelector('#file iframe').contentDocument.body.innerText.includes(t)), text);
const inFrame = (b, fn) => b.eval(fn); // fn carries its own iframe lookup (page functions can't close over the runner)

export async function start(files, open, ft, config) {
  const fx = await fixture(files, { open, ft, config });
  return fx;
}

// ---- cases ---------------------------------------------------------------------------------------
export const cases = [];
export const add = (name, fn, opts = {}) => cases.push({ name, fn, ...opts });

export async function md(b, ok, fn, files = { 'doc.md': MD }) {
  const fx = await start(files, 'doc.md', 'markdown');
  try { await b.open(fx.url); await until(() => b.eval(() => !!document.querySelector('#doc [data-s]'))); await fn(fx); } finally { fx.stop(); }
}

add('markdown: renders every construct and marks the editable blocks', (b, ok) => md(b, ok, async fx => {
  const r = await b.eval(() => ({
    kinds: [...document.querySelectorAll('#doc [data-k]')].map(e => e.dataset.k),
    footnotes: document.querySelectorAll('.footnotes').length, dl: document.querySelectorAll('dl').length,
    refLink: !!document.querySelector('a[data-m="[the ref][r]"]'), auto: !!document.querySelector('a[data-m="<https://x.io>"]'),
    fm: document.querySelectorAll('.mb-fm input').length,
  }));
  for (const k of ['h', 'p', 'li', 'table', 'fence', 'html', 'hs', 'icode']) ok(`kind ${k} is editable`, r.kinds.includes(k), r.kinds);
  ok('footnotes and definition lists render', r.footnotes === 1 && r.dl === 1, r);
  ok('reference link and autolink keep their source', r.refLink && r.auto, r);
  ok('frontmatter field is an input', r.fm === 1, r);
}));

add('markdown: type in a paragraph, heading, list item, table cell', (b, ok) => md(b, ok, async fx => {
  await clickEnd(b, await rect(b, 'p[data-k="p"]')); await b.type(' MORE');
  ok('paragraph edit reaches nvim', await until(() => fx.text().includes('Para one with *emph*. MORE')), fx.lines());
  await clickEnd(b, await rect(b, 'h1[data-k="h"]')); await b.type(' X');
  ok('heading edit keeps its marker', await until(() => fx.lines().includes('# Heading X')), fx.lines());
  await clickEnd(b, await rect(b, 'li[data-k="li"]')); await b.type('!');
  ok('list item edit keeps its marker', await until(() => fx.lines().includes('- item a!')), fx.lines());
  await clickEnd(b, await rect(b, 'td[contenteditable="true"]')); await b.type('9');
  ok('table cell edit re-pads the row', await until(() => fx.lines().some(l => /^\| 19\s+\| 2\s+\|$/.test(l))), fx.lines());
  ok('everything else is untouched', fx.lines().includes('| a   | b   |') || fx.lines().some(l => /^\| a\s+\| b\s+\|$/.test(l)));
}));

add('markdown: Tab nests a list item, the checkbox toggles', (b, ok) => md(b, ok, async fx => {
  await clickText(b, 'li[data-k="li"]', 'item b');
  const r = await b.eval(() => { const e = [...document.querySelectorAll('li[data-k="li"]')].find(x => x.textContent.includes('item b')).getBoundingClientRect(); return { x: e.left, y: e.top, w: e.width, h: e.height }; });
  await clickEnd(b, r); await b.press('Tab');
  ok('Tab indents under the previous item', await until(() => fx.lines().includes('  - item b')), fx.lines());
  await settled(b); // the list is redrawn after the Tab
  const c = await rect(b, 'input[type="checkbox"]'); await b.click(c.x + c.w / 2, c.y + c.h / 2);
  ok('checkbox toggles [ ] to [x]', await until(() => fx.lines().includes('- [x] todo')), fx.lines());
}));

add('markdown: code, HTML block, setext heading and reference paragraph', (b, ok) => md(b, ok, async fx => {
  let r = await rect(b, 'pre[data-k="fence"]'); await b.click(r.x + 10, r.y + 10);
  ok('clicking code opens its source', await until(() => b.eval(() => !!document.querySelector('textarea.mb-raw-edit'))));
  await b.eval(() => { const t = document.querySelector('textarea.mb-raw-edit'); t.value = 'let y = 2'; t.dispatchEvent(new Event('input')); });
  ok('code edit reaches nvim inside its fence', await until(() => { const l = fx.lines(), i = l.indexOf('```js'); return i >= 0 && l[i + 1] === 'let y = 2' && l[i + 2] === '```'; }), fx.lines());
  await b.press('Escape'); await b.eval(() => document.querySelector('textarea.mb-raw-edit') && document.querySelector('textarea.mb-raw-edit').blur());
  await until(() => b.eval(() => !document.querySelector('textarea.mb-raw-edit')));

  await until(() => b.eval(() => { const f = document.querySelector('[data-raw="html"] iframe'); return f && f.contentDocument && f.contentDocument.readyState === 'complete' && f.contentDocument.body && f.contentDocument.body.textContent.includes('boxed'); }));
  r = await rect(b, '[data-raw="html"]'); await b.click(r.x + 5, r.y + r.h / 2);
  ok('clicking an HTML block opens its source', await until(() => b.eval(() => !!document.querySelector('textarea.mb-raw-edit'))));
  await b.eval(() => { const t = document.querySelector('textarea.mb-raw-edit'); t.value = '<div align="center"><i>edited</i></div>'; t.dispatchEvent(new Event('input')); });
  ok('HTML block edit reaches nvim', await until(() => fx.lines().includes('<div align="center"><i>edited</i></div>')), fx.lines());
  await b.eval(() => document.querySelector('textarea.mb-raw-edit') && document.querySelector('textarea.mb-raw-edit').blur());
  await until(() => b.eval(() => !document.querySelector('textarea.mb-raw-edit')));

  await clickEnd(b, await rect(b, 'h1[data-k="hs"]')); await b.type(' X');
  ok('setext heading keeps its underline', await until(() => { const l = fx.lines(), i = l.indexOf('Setext X'); return i >= 0 && l[i + 1] === '======'; }), fx.lines());

  const p = await b.eval(() => { const e = [...document.querySelectorAll('p[data-k="p"]')].find(x => x.textContent.includes('the ref')).getBoundingClientRect(); return { x: e.left, y: e.top, w: e.width, h: e.height }; });
  await clickEnd(b, p); await b.type(' tail');
  ok('paragraph with reference link, autolink and footnote keeps them verbatim',
    await until(() => fx.lines().includes('See [the ref][r] and <https://x.io> and a note[^1]. tail')), fx.lines().filter(l => l.startsWith('See')));
}));

add('markdown: frontmatter, block menu, undo, save', (b, ok) => md(b, ok, async fx => {
  await b.eval(() => { const i = document.querySelector('.mb-fm input'); i.value = 'Changed'; i.dispatchEvent(new Event('input', { bubbles: true })); });
  ok('frontmatter field reaches nvim', await until(() => fx.lines().includes('title: Changed')), fx.lines());
  await clickEnd(b, await rect(b, 'p[data-k="p"]')); await b.type(' Z');
  ok('edit made', await until(() => fx.text().includes('emph*. Z')));
  await b.eval(() => document.querySelector('[data-f="undo"]').click());
  ok('page undo is nvim undo', await until(() => !fx.text().includes('emph*. Z')), fx.lines());
  await b.eval(() => document.activeElement && document.activeElement.blur());
  await until(() => b.eval(() => document.querySelector('p[data-k="p"]').textContent.endsWith('emph.'))); await settled(b); // the page redraws after an undo; let it
  const r = await rect(b, 'p[data-k="p"]'); await hover(b, r);
  await b.eval(() => document.querySelector('#hnd button').click());
  ok('block menu opens', await b.eval(() => !document.querySelector('#menu').hidden));
  await clickText(b, '#menu button', 'Delete');
  ok('Delete removes the block', await until(() => !fx.text().includes('Para one')), fx.lines());
  await b.eval(() => document.querySelector('[data-f="save"]').click());
  ok('Save writes the file', await until(() => !fx.disk('doc.md').includes('Para one') && fx.disk('doc.md').includes('title: Changed')));
  ok('modified dot clears', await until(() => b.eval(() => !document.title.startsWith('•'))));
}));

add('markdown: nvim edits, file changes on disk, theme, help, reload', (b, ok) => md(b, ok, async fx => {
  const n = fx.lines().findIndex(l => l.startsWith('Para one')) + 1;
  fx.expr(`setline(${n}, 'From nvim')`);
  ok('nvim edit appears in the page', await until(() => pageHas(b, 'From nvim')));
  fx.ex('write');
  fx.write('doc.md', fx.disk('doc.md').replace('From nvim', 'From disk'));
  ok('a file change on disk reloads a clean buffer and the page', await until(() => pageHas(b, 'From disk'), 8000));
  const t0 = await b.eval(() => document.documentElement.dataset.theme);
  await b.eval(() => document.querySelector('[data-f="theme"]').click());
  const t1 = await b.eval(() => document.documentElement.dataset.theme);
  await b.eval(() => document.querySelector('[data-f="theme"]').click());
  const t2 = await b.eval(() => document.documentElement.dataset.theme);
  ok('theme button cycles to light and dark', ['light', 'dark'].includes(t1) && ['light', 'dark'].includes(t2) && t1 !== t2, [t0, t1, t2]);
  await b.press(`${MOD}+/`);
  ok('Cmd/Ctrl+/ opens the help panel', await until(() => b.eval(() => !document.getElementById('help').hidden)));
  await b.press('Escape');
  ok('Esc closes it', await until(() => b.eval(() => document.getElementById('help').hidden)));
  await b.reload();
  ok('the page works after a reload', await until(() => b.eval(() => document.querySelectorAll('#doc [data-k]').length > 3)));
}));

add('harness: a browser session starts with no storage left by another', async (b, ok) => {
  const fx = await start({ 'doc.md': 'x\n' }, 'doc.md', 'markdown');
  let other;
  try {
    await b.open(fx.url);
    await b.eval(() => { localStorage.setItem('mb-leak', '1'); sessionStorage.setItem('mb-leak', '1'); document.cookie = 'mbleak=1; max-age=600'; });
    other = await b.sibling();
    await other.open(fx.url);
    const left = await other.eval(() => [localStorage.getItem('mb-leak'), sessionStorage.getItem('mb-leak'), document.cookie.includes('mbleak')]);
    ok('nothing carries over', JSON.stringify(left) === '[null,null,false]', left);
  } finally { await other?.close(); fx.stop(); }
}, { skip: ['safari'] }); // safaridriver allows one session at a time, and each is its own

// ---- security ------------------------------------------------------------------------------------
export const get = (fx, path, headers = {}) => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: fx.port, path, headers }, r => { let d = ''; r.on('data', c => (d += c)); r.on('end', () => res({ status: r.statusCode, headers: r.headers, body: d })); }).on('error', rej);
});
export const post = (fx, path, body, token = fx.token) => new Promise((res, rej) => {
  const q = http.request({ host: '127.0.0.1', port: fx.port, path, method: 'POST', headers: { 'X-Token': token, 'Content-Type': 'application/json' } }, r => { let d = ''; r.on('data', c => (d += c)); r.on('end', () => res({ status: r.statusCode, body: d })); });
  q.on('error', rej); q.end(JSON.stringify(body));
});

add('security: raw HTML in a document cannot run script', (b, ok) => md(b, ok, async fx => {
  ok('payload rendered into the page', await until(() => b.eval(() => !!document.getElementById('jl'))));
  await b.eval(() => document.getElementById('jl').click());
  await sleep(500);
  ok('onerror / javascript: / HTML-block payloads did not execute', await b.eval(() => window.pwned === undefined), await b.eval(() => String(window.pwned)));
  const r = await get(fx, `/?t=${fx.token}`);
  ok('page has a CSP that only allows its own scripts', /script-src 'self'/.test(r.headers['content-security-policy'] || '') && /connect-src 'self'/.test(r.headers['content-security-policy'] || ''), r.headers);
  ok('nosniff, no-referrer and frame protection headers', r.headers['x-content-type-options'] === 'nosniff' && r.headers['referrer-policy'] === 'no-referrer' && r.headers['x-frame-options'] === 'DENY', r.headers);
  if (b.consoleLogs) ok('legitimate features raised no CSP violations (the payload is blocked, that one is expected)', !b.logs.some(l => /Content.Security.Policy|Refused to/i.test(l) && !/inline event handler|onerror|javascript:|inline script|event handler/i.test(l)), b.logs.filter(l => /Security Policy|Refused/i.test(l)));
}, { 'doc.md': MD + '\nxss <img src=x onerror="window.pwned=1"> and <a id="jl" href="javascript:window.pwned=2">j</a>\n\n<div><img src=x onerror="window.pwned=3"></div>\n' }));

add('security: token, Host and traversal guards', (b, ok) => md(b, ok, async fx => {
  ok('page without a token is refused', (await get(fx, '/')).status === 403);
  ok('state without a token is refused', (await get(fx, '/state')).status === 403);
  ok('a foreign Host header is refused (DNS rebinding)', (await get(fx, `/?t=${fx.token}`, { Host: 'evil.example' })).status === 403);
  ok('static traversal is refused', (await get(fx, '/vendor/../lua/markbridge/init.lua')).status !== 200);
  ok('/open needs a token', (await post(fx, '/open', { path: 'a.css' }, 'deadbeef')).status === 403);
  ok('/remote refuses a URL that is not in the file', (await post(fx, '/remote', { url: 'https://example.com/x.css' })).status === 400);
}));

// ---- HTML files ----------------------------------------------------------------------------------
export async function html(b, ok, fn, config) {
  const cfg = (config || '') + (b.name === 'safari' && !/safari_edit/.test(config || '') ? ', safari_edit = true' : ''); // Safari edits the page only with it
  const fx = await start(FILES, 'p.html', 'html', cfg);
  try {
    await b.open(fx.url);
    await until(() => b.eval(() => { const f = document.querySelector('#file iframe'); return f && f.contentDocument && f.contentDocument.querySelectorAll('[data-mb]').length > 2; }));
    await until(() => b.eval(() => document.querySelectorAll('button.ptab').length >= 5)); // stylesheets open asynchronously
    await settled(b); // and the first poll records their versions
    await fn(fx);
  } finally { fx.stop(); }
}
export const hline = (fx, re) => fx.lines().find(l => re.test(l));

add('html: preview is sandboxed, editable parts are marked, stylesheets open as tabs', (b, ok) => html(b, ok, async fx => {
  const r = await b.eval(() => {
    const f = document.querySelector('#file iframe'), d = f.contentDocument;
    return {
      editable: [...d.querySelectorAll('[contenteditable="true"]')].map(e => e.localName), scriptRan: d.title === 'ran', sandbox: f.getAttribute('sandbox'),
      h1: getComputedStyle(d.querySelector('h1')).color, pSize: getComputedStyle(d.querySelector('p')).fontSize,
      tabs: [...document.querySelectorAll('button.ptab')].map(x => x.textContent),
    };
  });
  ok('text blocks, items and cells are editable; mixed containers are not', JSON.stringify(r.editable) === JSON.stringify(['h1', 'p', 'li', 'li', 'th', 'th', 'td', 'td', 'p', 'p']), r.editable);
  ok('scripts in the file do not run', !r.scriptRan);
  ok('the iframe is sandboxed without allow-scripts (Safari with safari_edit: allow-scripts plus a script-blocking CSP)', r.sandbox === (b.name === 'safari' ? 'allow-same-origin allow-scripts' : 'allow-same-origin'), r.sandbox);
  ok('inline <style> wins over a linked rule (cascade is the browser\'s)', r.h1 === 'rgb(0, 128, 0)', r.h1);
  ok('@import from a linked stylesheet applies', r.pSize === '20px', r.pSize);
  ok('tabs: preview, html, a.css, the remote one (locked) and the imported file', r.tabs.length === 5 && r.tabs[0] === 'Preview' && r.tabs.some(t => t.startsWith('🔒')) && r.tabs.includes('base.css'), r.tabs);
  ok('stylesheets are listed buffers in nvim', Number(fx.expr(`len(filter(range(1, bufnr('$')), 'buflisted(v:val)'))`)) === 3);
}));

add('html: edit text in the preview', (b, ok) => html(b, ok, async fx => {
  await clickEnd(b, await frameRect(b, 'p', 0)); await b.type(' NEW & <ok>');
  ok('only that element changed; text is escaped', await until(() => hline(fx, /<p>Some/) === '<p>Some <b>bold</b> text © here. NEW &amp; &lt;ok&gt;</p>'), fx.lines());
  ok('every other line is byte for byte unchanged', fx.lines().includes('<h1 class="x">Hello</h1>') && fx.lines().includes('<div><p>deep</p>mixed block</div>') && fx.lines().includes('  <li>one</li>'));
  await b.press('Enter'); await b.type('after');
  ok('Enter is a <br>, not a <div>', await until(() => /NEW &amp; &lt;ok&gt;<br>after<\/p>/.test(fx.text())), fx.lines());
  await settled(b); // let the edit above settle: it moves nvim's cursor to its own line
  await b.click(...(await (async () => { const r = await frameRect(b, 'h1'); return [r.x + 5, r.y + r.h / 2]; })()));
  ok('clicking an element moves the nvim cursor to its line', await until(() => Number(fx.expr("line('.')")) === fx.lines().findIndex(l => l.startsWith('<h1')) + 1), { cursor: fx.expr("line('.')"), h1: fx.lines().findIndex(l => l.startsWith('<h1')) + 1 });
}));

add('html: source pane and nvim edits', (b, ok) => html(b, ok, async fx => {
  const t = await rect(b, '#file textarea'); await b.click(t.x + 30, t.y + 30);
  await toEnd(b); await b.type('<p id="x">typed</p>');
  ok('typing in the source patches the buffer', await until(() => fx.text().includes('<p id="x">typed</p>')));
  ok('and the preview redraws', await until(() => b.eval(() => !!document.querySelector('#file iframe').contentDocument.getElementById('x'))), await b.eval(() => document.querySelector('#file iframe').contentDocument.documentElement.outerHTML.slice(0, 200)));
  fx.expr(`setline(1, '<!DOCTYPE html><!-- nvim -->')`);
  ok('an nvim edit shows in the source pane', await until(() => b.eval(() => document.querySelector('#file textarea').value.includes('<!-- nvim -->'))));
}));

add('html: stylesheet tabs, live reload, save', (b, ok) => html(b, ok, async fx => {
  fx.ex(`edit ${fx.dir}/base.css | call setline(1, 'p{font-size:33px}')`);
  ok('an unsaved nvim edit of an @imported file restyles the preview', await until(() => b.eval(() => getComputedStyle(document.querySelector('#file iframe').contentDocument.querySelector('p')).fontSize === '33px'), 8000));
  await clickText(b, 'button.ptab', 'a.css');
  ok('the css tab shows the file', await until(() => b.eval(() => document.querySelector('#file textarea').value.startsWith('@import'))));
  const t = await rect(b, '#file textarea'); await b.click(t.x + 20, t.y + 20); await toEnd(b); await b.type('h2{color:blue}');
  ok('typing in the css tab edits its nvim buffer', await until(() => fx.expr(`join(getbufline('${fx.dir}/a.css', 1, '$'), "\\n")`).includes('h2{color:blue}')));
  await clickText(b, 'button.ptab', 'example.invalid');
  const rem = await b.eval(() => ({ ro: document.querySelector('#file textarea').readOnly, note: document.querySelector('.ed .note').textContent, btn: !!document.querySelector('.ed .note button') }));
  ok('a remote stylesheet is read-only with a warning and a click-to-load button', rem.ro && /read-only/.test(rem.note) && rem.btn, rem);
  await b.eval(() => document.querySelector('[data-f="save"]').click());
  ok('Save writes the css you changed', await until(() => fx.disk('a.css').includes('h2{color:blue}')));
}));

add('html: block menu - list item, table column, move, delete', (b, ok) => html(b, ok, async fx => {
  const menu = async (sel, nth, label) => {
    const fr = await frameRect(b, sel, nth);
    // a table's centre sits in a cell: its corner is the table itself
    await hover(b, sel === 'table' ? { ...fr, w: 2, h: 2 } : fr); await b.eval(() => document.querySelector('#fhnd > button').click());
    const found = await clickText(b, '#fhnd .menu button', label); await settled(b);
    return found;
  };
  ok('Add list item below', await menu('li', 0, 'Add list item below'));
  await b.type('three');
  ok('the new item sits after the first and holds the typed text', await until(() => { const l = fx.lines(), i = l.indexOf('  <li>one</li>'); return i >= 0 && l[i + 1] === '  <li>three</li>'; }), fx.lines());
  ok('Add column after', await menu('td', 0, 'Add column after'));
  ok('a cell was added to every row', await until(() => fx.lines().includes('  <tr><th>A</th><th></th><th>B</th></tr>') && fx.lines().includes('  <tr><td>1</td><td></td><td>2</td></tr>')), fx.lines());
  ok('Move up', await menu('table', 0, 'Move up'));
  ok('the table swapped with the list', await until(() => { const l = fx.lines(); return l.indexOf('<table>') < l.indexOf('<ul>') && l.indexOf('<table>') > 0; }), fx.lines());
  ok('Delete', await menu('li', 0, 'Delete'));
  ok('the item and only the item is gone', await until(() => !fx.lines().includes('  <li>one</li>') && fx.lines().includes('  <li>two</li>')), fx.lines());
}));

add('html: edit link and image attributes, insert an image', (b, ok) => html(b, ok, async fx => {
  const a = await frameRect(b, 'a'); await b.click(a.x + 5, a.y + a.h / 2, 2);
  ok('double click on a link opens its popover', await until(() => b.eval(() => !document.getElementById('ap').hidden)));
  await b.eval(() => { const i = document.querySelectorAll('#ap input'); i[0].value = 'https://new.example/x?a=1&b=2'; i[1].value = ''; });
  await b.eval(() => [...document.querySelectorAll('#ap .row button')].find(x => x.textContent === 'Apply').click());
  ok('href is set with & escaped, an emptied title is removed, other markup stays',
    await until(() => hline(fx, /the link/) === '<p>See <a href="https://new.example/x?a=1&amp;b=2">the link</a> now.</p>'), hline(fx, /the link/));
  await until(() => b.eval(() => !!document.querySelector('#file iframe')?.contentDocument?.querySelector('h1'))); // the frame reloads after an edit
  await hover(b, await frameRect(b, 'h1')); await b.eval(() => document.querySelector('#fhnd > button').click());
  await clickText(b, '#fhnd .menu button', 'Insert image below');
  await until(() => b.eval(() => !document.getElementById('ap').hidden));
  await b.eval(() => { const i = document.querySelectorAll('#ap input:not([type="file"])'); i[0].value = 'https://example.com/pic.png'; i[1].value = 'A "picture"'; });
  await b.eval(() => [...document.querySelectorAll('#ap .row button')].find(x => x.textContent === 'Apply').click());
  ok('an image is inserted after the heading with escaped alt text', await until(() => fx.lines().includes('<img src="https://example.com/pic.png" alt="A &quot;picture&quot;">')), fx.lines());
}));

add('html: pasting an image saves it next to the file and embeds it', async (b, ok) => {
  await html(b, ok, async fx => {
    await clickEnd(b, await frameRect(b, 'p', 0));
    const sent = await b.eval(bytes => {
      try {
        const d = document.querySelector('#file iframe').contentDocument, host = d.querySelector('p[contenteditable="true"]');
        const dt = new DataTransfer();
        dt.items.add(new File([new Uint8Array(bytes)], 'shot.png', { type: 'image/png' }));
        const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
        if (!ev.clipboardData || !ev.clipboardData.files.length) return 'this browser cannot build a paste event with files';
        host.dispatchEvent(ev);
        return true;
      } catch (e) { return String(e); }
    }, PNG);
    if (sent !== true) return ok('synthetic paste is possible in this browser (skipped otherwise)', true, sent);
    ok('the image lands in assets/ and an <img> is written', await until(() => /<img src="assets\/pasted-[\w-]+\.png" alt="">/.test(fx.text())), fx.lines());
  });
});

add('html: remote_css = never refuses fetching', async (b, ok) => {
  await html(b, ok, async fx => {
    ok('/remote is refused', (await post(fx, '/remote', { url: 'https://example.invalid/remote.css' })).status === 403);
    await clickText(b, 'button.ptab', 'example.invalid');
    ok('the tab says fetching is off and offers no button', await b.eval(() => /turned off/.test(document.querySelector('.ed .note').textContent) && !document.querySelector('.ed .note button')));
  }, ", remote_css = 'never'");
});

// WCAG contrast of two computed colours
const contrast = (a, c) => {
  const lum = s => { const unit = s.startsWith('color(srgb') ? 1 : 255; const [r, g, bl] = s.match(/[\d.]+/g).slice(0, 3).map(v => { v /= unit; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * bl; };
  const [x, y] = [lum(a), lum(c)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05);
};

// Clicks the theme button until the page is in `mode`; a click that changes the colours waits for every diagram to be drawn anew.
const setTheme = async (b, mode) => {
  const theme = () => b.eval(() => document.documentElement.dataset.theme);
  for (let i = 0, was = await theme(); i < 3 && was !== mode; i++, was = await theme()) {
    await b.eval(() => { for (const e of document.querySelectorAll('.language-mermaid svg')) e.dataset.old = '1'; document.querySelector('[data-f="theme"]').click(); });
    if (await theme() !== was) await until(() => b.eval(() => !document.querySelector('.language-mermaid svg[data-old]') && [...document.querySelectorAll('.language-mermaid')].every(e => e.querySelector('svg'))));
  }
};

add('markdown: $$math$$ in diagram labels is typeset and readable in both themes', (b, ok) => md(b, ok, async () => {
  const read = () => b.eval(() => {
    const svg = document.querySelector('.language-mermaid svg'); const node = svg && svg.querySelector('.node [role="math"] path'); const edge = svg && svg.querySelector('.edgeLabel [role="math"] path');
    if (!node || !edge) return null;
    const fill = e => getComputedStyle(e).fill;
    return { text: svg.textContent, node: fill(node), box: fill(node.closest('.node').querySelector('rect')), edge: fill(edge), edgeBox: fill(edge.closest('.edgeLabel').querySelector('rect')), w: node.getBoundingClientRect().width };
  });
  ok('the TeX in a node and on an edge is drawn as math', await until(read, 15000), await b.eval(() => document.querySelector('.language-mermaid').textContent));
  for (const mode of ['light', 'dark']) {
    await setTheme(b, mode);
    const m = await until(read);
    if (!m) { ok(`${mode}: math rendered`, false); continue; }
    ok(`${mode}: no raw TeX left`, !m.text.includes('$$') && m.w > 0, m);
    ok(`${mode}: math contrast >= 7 in a node`, contrast(m.node, m.box) >= 7, m);
    ok(`${mode}: math contrast >= 4.5 on an edge`, contrast(m.edge, m.edgeBox) >= 4.5, m);
  }
}, { 'doc.md': '# D\n\n```mermaid\nflowchart TD\n  A["$$x^2$$"] -->|"$$y_1$$"| B["plain"]\n```\n\nafter\n' }));

add('markdown: mermaid stays readable but not glaring in both themes', (b, ok) => md(b, ok, async () => {
  await until(() => b.eval(() => !!document.querySelector('.language-mermaid svg')), 15000);
  for (const mode of ['light', 'dark']) {
    await setTheme(b, mode);
    const m = await b.eval(() => {
      const svg = document.querySelector('.language-mermaid svg'); if (!svg) return null;
      let bg = 'rgb(255,255,255)'; for (let e = svg; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c !== 'rgba(0, 0, 0, 0)') { bg = c; break; } }
      const f = s => getComputedStyle(svg.querySelector(s));
      return { bg, text: f('.node text').fill, node: f('.node rect, .node polygon, .node path').fill, edge: f('.edgePath path, .flowchart-link').stroke };
    });
    if (!m) { ok(`${mode}: diagram rendered`, false); continue; }
    ok(`${mode}: text contrast >= 7`, contrast(m.text, m.node) >= 7, m);
    ok(`${mode}: node is distinct from its background`, contrast(m.node, m.bg) >= 1.05, m);
    ok(`${mode}: lines contrast >= 3`, contrast(m.edge, m.bg) >= 3, m);
    ok(`${mode}: not glaring (text <= 17:1 against the node)`, contrast(m.text, m.node) <= 17, m);
  }
  const heavy = await b.eval(() => performance.getEntriesByType('resource').map(e => e.name).filter(n => /math-engine|layout-elk|plugin-hand-drawn|plugin-html-labels|\/vendor\/icons\//.test(n)));
  ok('a plain flowchart downloads no optional plugins or icons', heavy.length === 0, heavy);
}, { 'doc.md': '# D\n\n```mermaid\ngraph TD\n  A[Start] --> B{Choice}\n  B -->|yes| C[Done]\n```\n\nafter\n' }));

// one mermaid block per diagram, then wait until each is drawn
const diagrams = (...d) => ({ 'doc.md': '# D\n\n' + d.map(x => '```mermaid\n' + x + '\n```\n').join('\n') + '\nafter\n' });
const drawn = (b, n) => until(() => b.eval(k => document.querySelectorAll('#doc .language-mermaid svg').length >= k, n), 20000);
const fetched = (b, re) => b.eval(s => performance.getEntriesByType('resource').some(e => new RegExp(s).test(e.name)), re);

add('markdown: hand-drawn look and ELK layout render', (b, ok) => md(b, ok, async () => {
  ok('both diagrams are drawn', await drawn(b, 2));
  const r = await b.eval(() => [...document.querySelectorAll('#doc .language-mermaid svg')].map(s => ({
    nodes: s.querySelectorAll('.node').length, rects: s.querySelectorAll('.node rect').length, paths: s.querySelectorAll('.node path').length,
  })));
  ok('look: handDrawn draws the nodes as sketched paths', r[0].nodes === 2 && r[0].rects === 0 && r[0].paths >= 4, r);
  ok('layout: elk draws every node', r[1].nodes === 4, r);
  ok('and it is ELK that laid them out', await fetched(b, 'layout-elk'), r);
}, diagrams('---\nconfig:\n  look: handDrawn\n---\nflowchart LR\n  A[one] --> B[two]', '---\nconfig:\n  layout: elk\n---\nflowchart LR\n  A --> B\n  A --> C\n  B --> D\n  C --> D')));

add('markdown: Font Awesome icons in diagram labels come from our own server', (b, ok) => md(b, ok, async () => {
  ok('the diagram is drawn', await drawn(b, 1));
  const read = () => b.eval(() => {
    const n = [...document.querySelectorAll('#doc .language-mermaid .node')];
    const w = n.map(e => [...e.querySelectorAll('svg path')].reduce((m, p) => Math.max(m, p.getBoundingClientRect().width), 0));
    return w.length === 12 && w.every(x => x > 0) && { w, text: n.map(e => e.textContent.trim()) };
  });
  const r = await until(read, 15000);
  ok('every icon is drawn beside its text, and no code is printed', r && r.text.join() === 'car,hub,home,user,bird,mail,none,odd,again,money,ring,half', r || await b.eval(() => document.querySelector('.language-mermaid').innerHTML.slice(-600)));
  const shown = await b.eval(async () => {
    const d = async (set, name) => (await (await fetch(`/vendor/icons/${set}.json`)).json()).icons[name].body.match(/ d="([^"]+)"/)[1];
    const has = (label, path) => [...document.querySelectorAll('#doc .language-mermaid .node')].find(e => e.textContent.trim() === label).innerHTML.includes(path);
    const unknown = await d('fa6-regular', 'circle-question');
    return { again: has('again', await d('fa6-solid', 'arrows-rotate')), money: has('money', await d('fa6-solid', 'money-bill-1')), ring: has('ring', await d('fa6-regular', 'circle')), half: has('half', await d('fa6-regular', 'star-half-stroke')), none: has('none', unknown), odd: has('odd', unknown) };
  });
  ok('an older name such as fa-refresh draws its icon', shown.again, shown);
  ok('and so does a Font Awesome 4 name such as fa-money', shown.money, shown);
  ok('fa-circle-thin is a ring and fa-star-half-o a half-filled star', shown.ring && shown.half, shown);
  ok('an unknown name draws a question mark, even one that every object has', shown.none && shown.odd, shown);
  for (const set of ['fa6-solid', 'fa6-regular', 'fa-solid', 'fa6-brands', 'fa-names']) ok(`${set} is fetched from the plugin`, await fetched(b, `/vendor/icons/${set}\\.json`));
}, diagrams('flowchart LR\n  A["fa:fa-car car"] --> B["fab:fa-github hub"] --> C["fa:fa-home home"] --> D["far:fa-user user"] --> E["fa:fa-twitter bird"] --> F["fa:fa-envelope-o mail"] --> G["fa:fa-no-such-icon none"] --> H["fa:fa-constructor odd"] --> I["fa:fa-refresh again"] --> J["fa:fa-money money"] --> K["fa:fa-circle-thin ring"] --> L["fa:fa-star-half-o half"]')));

add('markdown: icons that failed to load are fetched again by the next diagram', (b, ok) => md(b, ok, async () => {
  ok('the module is loaded', await until(() => b.eval(() => !!window.mermaid)));
  const r = await b.eval(async () => {
    const real = window.fetch;
    let failed = 0;
    window.fetch = (...a) => (String(a[0]).includes('/vendor/icons/') && !failed++ ? Promise.reject(new Error('offline')) : real(...a));
    const draw = async id => (await window.mermaid.render(id, 'flowchart LR\n  A["fa:fa-car car"]').catch(() => ({ svg: '' }))).svg;
    await draw('first');
    const svg = await draw('second');
    window.fetch = real;
    const car = (await (await fetch('/vendor/icons/fa6-solid.json')).json()).icons.car.body.match(/ d="([^"]+)"/)[1];
    return { failed, drawn: svg.includes(car) };
  });
  ok('the first request failed', r.failed > 0, r);
  ok('the next diagram draws the icon', r.drawn, r);
}, { 'doc.md': '# D\n\nPara one.\n' }));

add('markdown: the page still works when the Mermaid module does not load', (b, ok) => md(b, ok, async fx => {
  if (b.name !== 'brave') return; // only the Chromium driver intercepts requests
  await b.block('/web/mermaid.js');
  await b.reload();
  ok('a paragraph renders', await until(() => pageHas(b, 'Para one.')));
  ok('without the module', await b.eval(() => !window.mermaid));
  await clickEnd(b, await rect(b, '#doc p'));
  await b.type(' Edited.');
  await b.press('Escape');
  ok('and can be edited', await until(() => fx.lines().join('\n').includes('Para one. Edited.')), fx.lines());
}, { 'doc.md': '# D\n\nPara one.\n\n```mermaid\ngraph TD\n  A --> B\n```\n' }));

const BAD = '<img src=x onerror=window.pwned=1>';
const flow = `flowchart LR\n  A["${BAD}<b>bold</b>"] -->|"${BAD}"| B["plain"]`;
const hostile = [
  `%%{init: {"htmlLabels": true}}%%\n${flow}`,
  `%%{init: {"html": {"labels": true}}}%%\n${flow}`,
  `%%{init: {"flowchart": {"htmlLabels": true}}}%%\n${flow}`,
  `%%{initialize: {"securityLevel": "loose", "secure": [], "htmlLabels": true}}%%\n${flow}`,
  `---\nconfig:\n  htmlLabels: true\n  html:\n    labels: true\n  flowchart:\n    htmlLabels: true\n---\n${flow}`,
  `---\nconfig:\n  securityLevel: loose\n  secure: []\n  html:\n    labels: true\n---\n${flow}`,
  `%%{init: {"html": {"labels": true}}}%%\nclassDiagram\n  class A["${BAD}"]`,
];
add('markdown: a diagram cannot turn HTML labels on', (b, ok) => md(b, ok, async () => {
  ok('the hostile diagrams are drawn', await drawn(b, hostile.length), await b.eval(() => document.querySelectorAll('#doc .language-mermaid svg').length));
  const r = await b.eval(() => ({ html: document.querySelectorAll('.language-mermaid foreignObject, .language-mermaid img, .language-mermaid b').length, pwned: !!window.pwned }));
  ok('no HTML element comes out of a label', r.html === 0 && !r.pwned, r);
}, diagrams(...hostile)));

add('markdown: click callbacks and script links in a diagram do nothing', (b, ok) => md(b, ok, async () => {
  ok('the diagram is drawn', await drawn(b, 1));
  await b.eval(() => { window.hits = 0; window.hit = () => { window.hits++; }; window.alert = window.hit; });
  for (const id of ['one', 'two', 'three']) {
    const r = await b.eval(t => { const e = [...document.querySelectorAll('.language-mermaid .node')].find(n => n.textContent.includes(t)); e.scrollIntoView({ block: 'center' }); const c = e.getBoundingClientRect(); return { x: c.left + c.width / 2, y: c.top + c.height / 2 }; }, id);
    await b.click(r.x, r.y); await sleep(200);
    await b.press('Escape'); // the click also opens the block's source
    await sleep(300);
  }
  const r = await b.eval(() => ({ hits: window.hits, js: [...document.querySelectorAll('.language-mermaid a')].map(a => a.getAttribute('href') || a.getAttribute('xlink:href') || '').filter(h => /script:/i.test(h)) }));
  ok('nothing was called and no javascript: link exists', r.hits === 0 && r.js.length === 0, r);
}, diagrams('flowchart LR\n  A[one] --> B[two] --> C[three]\n  click A call hit()\n  click B hit "tip"\n  click C href "javascript:window.hit()"')));

// ---- pane layout -----------------------------------------------------------------------------------
export const panes = b => b.eval(() => [...document.querySelectorAll('#file .pane')].map(p => ({ tabs: [...p.querySelectorAll('.ptab')].map(t => t.textContent), on: (p.querySelector('.ptab.on') || {}).textContent, ...(r => ({ x: r.left, y: r.top, w: r.width, h: r.height }))(p.getBoundingClientRect()) })));
export const tabAt = (b, text) => b.eval(t => { const e = [...document.querySelectorAll('.ptab')].find(x => x.textContent.includes(t)); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, text);

add('html layout: split, stack, drag tabs between panes, resize, hide, remember', (b, ok) => html(b, ok, async fx => {
  await b.eval(() => localStorage.clear()); await b.reload(); await settled(b);
  await until(() => b.eval(() => document.querySelectorAll('button.ptab').length >= 5));
  let p = await panes(b);
  ok('default: preview left, source and stylesheets right', p.length === 2 && p[0].tabs.join() === 'Preview' && p[1].tabs.length === 4 && p[0].x < p[1].x, p);
  await b.eval(() => document.querySelector('[data-f="lcol"]').click());
  p = await panes(b);
  ok('the stacked button puts the preview above the source', p.length === 2 && p[0].y < p[1].y && Math.abs(p[0].x - p[1].x) < 2, p);
  await b.eval(() => document.querySelector('[data-f="lrow"]').click());
  const t = await tabAt(b, 'a.css'); p = await panes(b);
  await b.drag(t.x, t.y, p[0].x + p[0].w / 2, p[0].y + p[0].h - 20);
  p = await panes(b);
  ok('dropping a tab on a pane edge splits it', p.length === 3 && p.some(q => q.tabs.join() === 'a.css'), p);
  const css = p.find(q => q.tabs.join() === 'a.css'), pv = p.find(q => q.tabs.join() === 'Preview');
  ok('the new pane sits below the preview', css.y > pv.y && Math.abs(css.x - pv.x) < 2, [css, pv]);
  ok('the moved tab shows its file in its own pane', await b.eval(() => [...document.querySelectorAll('#file textarea')].some(t => t.value.startsWith('@import'))));
  p = await panes(b);
  const right = p.find(q => q.tabs.length > 2), last = await tabAt(b, right.tabs[right.tabs.length - 1]), first = await tabAt(b, right.tabs[0]);
  await b.drag(last.x, last.y, first.x - 20, first.y);
  const after = (await panes(b)).find(q => q.tabs.length === right.tabs.length);
  ok('dragging a tab before the first reorders the strip', after.tabs[0] === right.tabs[right.tabs.length - 1], [right.tabs, after.tabs]);
  const before = (await panes(b)).find(q => q.tabs.join() === 'Preview').w;
  const dv = await b.eval(() => { const d = document.querySelector('.lsplit.row > .ldiv'); const r = d.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await b.drag(dv.x, dv.y, dv.x + 150, dv.y);
  const wider = (await panes(b)).find(q => q.tabs.join() === 'Preview').w;
  ok('dragging a divider resizes the panes', wider > before + 100, [before, wider]);
  // drop the lone stylesheet tab back among the others: the empty pane goes away
  const c2 = await tabAt(b, 'a.css'), dest = (await panes(b)).find(q => q.tabs.length > 2);
  await b.drag(c2.x, c2.y, dest.x + dest.w / 2, dest.y + 12);
  p = await panes(b);
  ok('an emptied pane is removed', p.length === 2, p);
  await b.eval(() => document.querySelector('[data-f="lcol"]').click());
  await b.reload(); await settled(b); await until(() => b.eval(() => document.querySelectorAll('button.ptab').length >= 5));
  p = await panes(b);
  ok('the layout is remembered after a reload', p.length === 2 && p[0].y < p[1].y, p);
  await b.eval(() => document.querySelector('[data-f="lhide"]').click());
  p = await panes(b);
  ok('hiding leaves only the preview, full width', p.length === 1 && p[0].tabs.join() === 'Preview' && p[0].w > 900, p);
  ok('and the preview still works while hidden', await b.eval(() => document.querySelector('#file iframe').contentDocument.querySelectorAll('[contenteditable="true"]').length > 2));
  await b.eval(() => document.querySelector('[data-f="lhide"]').click());
  ok('showing it again restores the panes', (await panes(b)).length === 2);
  await b.eval(() => document.querySelector('[data-f="lreset"]').click());
  p = await panes(b);
  ok('reset restores the default side-by-side layout', p.length === 2 && p[0].x < p[1].x && p[1].tabs.length === 4, p);
  ok('nothing was lost on the way: the buffer is untouched', fx.lines().some(l => l.includes('<h1 class="x">Hello</h1>')));
}));

add('markdown: source panel beside or under the page, hidden by default', (b, ok) => md(b, ok, async fx => {
  await b.eval(() => localStorage.clear());
  ok('hidden by default', await b.eval(() => document.getElementById('msrc').hidden));
  await b.eval(() => document.querySelector('[data-f="lrow"]').click());
  const ta = () => b.eval(() => { const t = document.querySelector('#msrc textarea'); const r = t.getBoundingClientRect(); return { v: t.value, x: r.left, y: r.top, w: r.width, h: r.height }; });
  let t = await ta();
  ok('beside the page it shows the buffer', t.v === fx.text() && t.x > 500 && t.h > 300, { x: t.x, h: t.h });
  ok('the page makes room for it', await b.eval(() => document.getElementById('doc').getBoundingClientRect().right <= document.getElementById('msrc').getBoundingClientRect().left + 1));
  await b.click(t.x + 30, t.y + 30); await b.eval(() => { const x = document.querySelector('#msrc textarea'); x.focus(); x.setSelectionRange(x.value.length, x.value.length); });
  await b.type('\n\nTyped in the source.');
  ok('typing in the source edits the nvim buffer', await until(() => fx.text().includes('Typed in the source.')), fx.lines().slice(-3));
  ok('and the page shows it', await until(() => b.eval(() => document.getElementById('doc').textContent.includes('Typed in the source.'))));
  fx.ex('call setline(1, "---") | call append(line("$"), "from nvim")');
  ok('an nvim edit shows in the source', await until(() => b.eval(() => document.querySelector('#msrc textarea').value.includes('from nvim'))));
  await b.eval(() => document.querySelector('[data-f="lcol"]').click());
  t = await ta();
  ok('under the page it spans the width at the bottom', t.x < 5 && t.w > 1000 && t.y > 300, t);
  await b.reload(); await settled(b); await until(() => b.eval(() => document.querySelectorAll('#doc [data-k]').length > 3));
  ok('the choice is remembered after a reload', await b.eval(() => !document.getElementById('msrc').hidden && document.getElementById('msrc').dataset.dock === 'bottom'));
  await b.eval(() => document.querySelector('[data-f="lhide"]').click());
  ok('hiding gives the page its room back', await b.eval(() => document.getElementById('msrc').hidden && getComputedStyle(document.body).paddingBottom === '0px'));
}));

add('html: safari_edit = true: Safari edits the page, scripts still cannot run; other browsers keep the strict sandbox', (b, ok) => html(b, ok, async fx => {
  const r = await b.eval(() => { const f = document.querySelector('#file iframe'); return { sandbox: f.getAttribute('sandbox'), scriptRan: f.contentDocument.title === 'ran', editable: f.contentDocument.querySelectorAll('[contenteditable="true"]').length }; });
  ok('no script of the file runs', !r.scriptRan);
  if (b.name !== 'safari') return ok('the sandbox stays script-less outside Safari', r.sandbox === 'allow-same-origin', r);
  ok('Safari gets allow-scripts', r.sandbox === 'allow-same-origin allow-scripts', r);
  // load() replaces the document the meta came in; its policy stays, so ask the policy rather than look for the tag
  const csp = await b.eval(async () => {
    const d = document.querySelector('#file iframe').contentDocument, seen = [], s = d.createElement('script');
    d.addEventListener('securitypolicyviolation', e => seen.push(e.originalPolicy));
    s.textContent = 'document.title = "ran"';
    d.body.append(s); d.body.setAttribute('onclick', 'document.title = "ran"'); d.body.click();
    await new Promise(res => setTimeout(res, 200));
    s.remove(); d.body.removeAttribute('onclick');
    return { ran: d.title === 'ran', none: seen.some(p => p.includes("script-src 'none'")) };
  });
  ok('and a CSP that blocks every script', !csp.ran && csp.none, csp);
  await clickEnd(b, await frameRect(b, 'p', 0)); await b.type(' SAFARI');
  ok('typing in the rendered page reaches the nvim buffer', await until(() => /<p>Some <b>bold<\/b> text © here\. SAFARI<\/p>/.test(fx.text())), fx.lines());
}, ", safari_edit = true"));

add('html: Safari without safari_edit shows the page read-only and says why', (b, ok) => html(b, ok, async fx => {
  const r = await b.eval(() => ({ sandbox: document.querySelector('#file iframe').getAttribute('sandbox'), editable: document.querySelector('#file iframe').contentDocument.querySelectorAll('[contenteditable="true"]').length, bar: (document.querySelector('.vw .note') || {}).textContent }));
  if (b.name !== 'safari') return ok('other browsers edit as usual', r.editable > 2, r);
  ok('nothing in the page is editable and the sandbox is strict', r.editable === 0 && r.sandbox === 'allow-same-origin', r);
  ok('the page says why and offers to allow editing', /read-only/.test(r.bar) && /allow editing/.test(r.bar), r.bar);
}, ', safari_edit = false'));

add('html: the Safari editing switch in the toolbar (off by default, remembered)', (b, ok) => html(b, ok, async fx => {
  const st = () => b.eval(() => ({ btnHidden: document.querySelector('[data-f="sedit"]').hidden, editable: document.querySelector('#file iframe').contentDocument.querySelectorAll('[contenteditable="true"]').length }));
  if (b.name !== 'safari') return ok('the switch is hidden outside Safari', (await st()).btnHidden);
  await b.eval(() => localStorage.removeItem('markbridge-safari-edit')); await b.reload(); await settled(b);
  let r = await st();
  ok('off by default: the button is shown, nothing is editable', !r.btnHidden && r.editable === 0, r);
  await b.eval(() => document.querySelector('[data-f="sedit"]').click());
  ok('the button turns editing on', await until(async () => (await st()).editable > 2));
  await clickEnd(b, await frameRect(b, 'p', 0)); await b.type(' SWITCH');
  ok('and typing reaches nvim', await until(() => /here\. SWITCH<\/p>/.test(fx.text())), fx.lines());
  await b.reload(); await settled(b);
  ok('the choice is remembered after a reload', (await st()).editable > 2);
  await b.eval(() => document.querySelector('[data-f="sedit"]').click());
  ok('the button turns it off again', await until(async () => (await st()).editable === 0));
}, ', safari_edit = false'));
