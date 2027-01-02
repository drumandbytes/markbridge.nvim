// Links open only after a question. Each hostile document here must open no tab and request nothing.
import http from 'node:http';
import { symlinkSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { sleep, MOD } from './driver.mjs';
import { add as addCase, start, md, until, settled, frameRect, clickEnd, clickText, pageHas, PNG } from './cases.mjs';

const PNG_BUF = Buffer.from(PNG);
const dlg = b => b.eval(() => { const d = document.getElementById('dlg'); return d.hidden ? null : d.querySelector('.card').textContent; });
const current = fx => fx.expr("expand('%:p')").trim();
const filler = 'filler\n\n'.repeat(40);
// safaridriver has no preload script, so the tests can't see into the closed shadow root there
const add = (name, fn) => addCase(name, fn, { skip: ['safari'] });

// What the open link question shows, or null.
const question = b => b.eval(() => { const d = window.mbShade?.querySelector('dialog[open]'); return d && d.querySelector('pre').textContent; });
const dismiss = b => b.eval(() => window.mbShade?.querySelector('dialog').close());
// A real click on a button or a choice of the question, so anything lying over it would get the click instead.
const press = async (b, sel) => {
  const p = await until(() => b.eval(s => { const e = window.mbShade.querySelector(s); if (!e || e.matches(':disabled')) return null; const r = e.getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 8), y: r.top + r.height / 2 }; }, sel));
  if (p) await b.click(p.x, p.y);
  await sleep(200);
};
const answer = async (b, open, choice) => {
  if (choice) await press(b, `input[value^="${choice}"]`);
  await press(b, open ? '.go' : '.cancel');
};
// Cmd/Ctrl+click at a spot; returns the question it raised, '' if none. `followed` is what happens instead
// when the link is trusted, so that the wait can end there.
const modAsk = async (b, p, followed) => { await b.modClick(p.x, p.y); const q = await until(async () => (await question(b)) || (followed && await followed() && 'followed'), 1500); return q && q !== 'followed' ? q : ''; };

// The other side of every link: records what is asked of it. /hang never answers.
async function sink() {
  const hits = [], refs = [];
  const srv = http.createServer((q, r) => {
    if (q.url.startsWith('/hang')) return;
    if (q.url.startsWith('/asset')) { r.writeHead(200, { 'content-type': 'image/png' }); return r.end(PNG_BUF); }
    if (q.url === '/favicon.ico') { r.writeHead(404); return r.end(); }
    hits.push(q.url); refs.push(q.headers.referer || '');
    r.writeHead(200, { 'content-type': 'text/html' }); r.end('<p>gone</p>');
  });
  await new Promise(res => srv.listen(0, '127.0.0.1', res));
  return { url: `http://127.0.0.1:${srv.address().port}`, hits, refs, stop: () => { srv.closeAllConnections(); srv.close(); } };
}
const withSink = fn => async (b, ok) => { const s = await sink(); try { await fn(b, ok, s); } finally { s.stop(); } };

// Where `sel` is, in the page or in the frame `frame`, scrolled into view.
const at = (b, sel, frame = null) => b.eval((s, f) => {
  const host = f && document.querySelector(f);
  if (host) host.scrollIntoView({ block: 'center' });
  const e = (host ? host.contentDocument : document).querySelector(s);
  if (!e) return null;
  e.scrollIntoView({ block: 'center' });
  const o = host ? host.getBoundingClientRect() : { left: 0, top: 0 }, r = e.getBoundingClientRect();
  return { x: o.left + r.left + Math.min(r.width / 2, 20), y: o.top + r.top + r.height / 2 };
}, sel, frame);

// Every ordinary way of following a spot. Questions are dismissed, so any tab or request is a way round them.
// Dragging to the tab bar and the context menu are deliberate and not tried.
async function everyClick(b, p) {
  await b.click(p.x, p.y);
  for (const key of [MOD, 'Shift', 'Alt']) { await b.modClick(p.x, p.y, key); await sleep(100); await dismiss(b); }
  if (b.midClick) await b.midClick(p.x, p.y);
  await dismiss(b);
}

async function attack(b, ok, s, spots, frame) {
  const tabs = b.tabs && await b.tabs(), url = await b.eval(() => location.href);
  for (const [what, sel] of spots) {
    const p = await at(b, sel, frame);
    if (!p) { ok(`${what}: rendered`, false, sel); continue; }
    await everyClick(b, p);
    await sleep(150);
    ok(`${what}: no tab, no navigation`, s.hits.length === 0 && (await b.eval(() => location.href)) === url && (!b.tabs || (await b.tabs()) === tabs), { hits: s.hits, url: await b.eval(() => location.href) });
  }
}

// Each gesture on its own, in editable and read-only content. Only a plain click asks nothing.
const GESTURES = [
  ['Cmd/Ctrl+click', (b, p) => b.modClick(p.x, p.y)],
  ['Shift+click', (b, p) => b.modClick(p.x, p.y, 'Shift')],
  ['Alt+click', (b, p) => b.modClick(p.x, p.y, 'Alt')],
  ['middle click', (b, p) => b.midClick?.(p.x, p.y)],
  ['Enter', async (b, p, sel, frame) => {
    // Firefox gives a link inside editable text no focus: Enter then only reaches the text, so there is nothing to ask
    if (!(await b.eval((s, f) => { const d = f ? document.querySelector(f).contentDocument : document, e = d.querySelector(s); e.tabIndex = 0; e.focus(); return d.activeElement === e; }, sel, frame))) return 'skip';
    await b.press('Enter');
  }],
];
async function gestures(b, ok, s, where, sel, url, frame = null) {
  const tabs = b.tabs && await b.tabs(), here = await b.eval(() => location.href);
  for (const [how, act] of GESTURES) {
    if (how === 'middle click' && !b.midClick) continue;
    if (await act(b, await at(b, sel, frame), sel, frame) === 'skip') continue;
    const asked = await until(() => question(b), 1500);
    ok(`${where}: ${how} asks`, asked === url, asked);
    await dismiss(b);
    await sleep(150);
    await b.eval(() => document.activeElement?.blur()); await sleep(300);
  }
  ok(`${where}: nothing was opened`, s.hits.length === 0 && (await b.eval(() => location.href)) === here && (!b.tabs || (await b.tabs()) === tabs), s.hits);
}

add('links: every gesture asks, in editable and read-only markdown', withSink((b, ok, s) => md(b, ok, async () => {
  await b.eval(() => localStorage.removeItem('markbridge-links'));
  await until(() => b.eval(() => !!document.querySelector('#doc .mb-raw iframe')?.contentDocument?.querySelector('a')));
  await gestures(b, ok, s, 'a paragraph', '#doc p a', `${s.url}/edit`);
  await gestures(b, ok, s, 'a definition list', '#doc dd a', `${s.url}/read`);
  await gestures(b, ok, s, 'a raw HTML block', 'a', `${s.url}/raw`, '#doc .mb-raw iframe');
}, { 'doc.md': `# T\n\n[edit](${s.url}/edit) x\n\nTerm\n:   [read](${s.url}/read)\n\n<div><a href="${s.url}/raw">raw</a></div>\n\none\n` })));

add('links: every gesture asks, in the HTML preview', withSink(async (b, ok, s) => {
  const fx = await start({ 'p.html': `<!DOCTYPE html>\n<html><body>\n<p>see <a id="e" href="${s.url}/edit">edit</a></p>\n<nav><ul><li><a id="r" href="${s.url}/read">read</a></li></ul></nav>\n</body></html>\n` }, 'p.html', 'html', b.name === 'safari' ? ', safari_edit = true' : '');
  try {
    await b.open(fx.url);
    await b.eval(() => localStorage.removeItem('markbridge-links'));
    await until(() => b.eval(() => !!document.querySelector('#file iframe')?.contentDocument?.querySelector('#r')));
    ok('one link is editable and one is not', await b.eval(() => { const d = document.querySelector('#file iframe').contentDocument; return d.querySelector('#e').isContentEditable && !d.querySelector('#r').isContentEditable; }));
    await gestures(b, ok, s, 'editable', '#e', `${s.url}/edit`, '#file iframe');
    await gestures(b, ok, s, 'read-only', '#r', `${s.url}/read`, '#file iframe');
  } finally { fx.stop(); }
}));

add('links: Cmd/Ctrl+click follows after confirming, a plain click still edits', withSink((b, ok, s) => md(b, ok, async fx => {
  const outside = `${fx.dir}-outside.md`;
  writeFileSync(outside, 'secret\n');
  symlinkSync(outside, `${fx.dir}/escape.md`);
  const follow = async (sel, accept = false) => { const q = await modAsk(b, await at(b, sel)); if (q) await answer(b, accept); return q; };
  const web = '#doc a[href*="/web"]', named = n => `#doc a[href="${n}"]`;
  try {
    const p = await at(b, web);
    await b.click(p.x, p.y); await b.type('Z'); await settled(b);
    ok('a plain click edits the link text and asks nothing', fx.lines().some(l => /\[\w*Z\w*\]\(http:/.test(l)) && !(await question(b)), fx.lines());
    await b.eval(() => document.activeElement.blur()); await settled(b);

    const tabs = b.tabs && await b.tabs();
    ok('a web link asks with its full URL', (await follow(web)) === `${s.url}/web?b=1`);
    ok('Cancel opens nothing', s.hits.length === 0 && (!b.tabs || (await b.tabs()) === tabs), s.hits);
    await follow(web, true);
    ok('OK opens it in a new tab', await until(() => s.hits.includes('/web?b=1')) && (!b.tabs || (await b.tabs()) === tabs + 1), s.hits);
    ok('with no referrer', s.refs.every(r => r === ''), s.refs);
    await b.front();

    const js = await at(b, 'a', '#doc .mb-raw iframe');
    await b.modClick(js.x, js.y); await until(async () => await dlg(b));
    ok('a javascript: link is refused without a question', (await dlg(b) || '').includes('Only web, mail and local links') && !(await question(b)), await dlg(b));
    await clickText(b, '#dlg .card button', 'OK');

    ok('a symlink out of the folder shows where it really leads', (await follow(named('escape.md'))) === realpathSync(outside));
    ok('and Cancel opens nothing', current(fx).endsWith('doc.md'), current(fx));

    const asked = await follow(named('#far-away'));
    ok('a #anchor scrolls to the heading without asking', await until(() => b.eval(() => { const r = document.querySelector('#doc h2').getBoundingClientRect(); return r.top >= 44 && r.top < innerHeight / 2; })) && asked === '', asked);
    await b.eval(() => scrollTo(0, 0));

    fx.ex('filetype on | set hidden'); // -u NONE: follow needs a filetype on the opened file
    const target = `${realpathSync(fx.dir)}/sub/other.md`;
    ok('a local link asks with the resolved path', (await follow(named('sub/other.md#part'))) === target);
    ok('Cancel leaves nvim where it was', current(fx).endsWith('doc.md'), current(fx));
    await follow(named('sub/other.md#part'), true);
    ok('OK shows the file in Neovim', await until(() => current(fx) === target), current(fx));
    ok('the unsaved buffer stays in its own window', fx.expr("winnr('$')").trim() === '2' && fx.expr("getbufvar('doc.md', '&modified')").trim() === '1');
    ok('and the preview follows', await until(() => b.eval(() => document.getElementById('doc').textContent.includes('the other file'))));
  } finally { rmSync(outside, { force: true }); }
}, {
  'doc.md': `# Top heading\n\ngo [inside](sub/other.md#part) here\n\ngo [escape](escape.md) here\n\ngo [web](${s.url}/web?b=1) here\n\ngo [anchor](#far-away) here\n\n<div><a href="javascript:alert(1)">script link</a></div>\n\n${filler}## Far away\n\n${filler}`,
  'sub/other.md': '# Other\n\nthe other file\n\none\n\ntwo\n',
})));

add('links: "do not ask again" for one URL, a site, or everything, and reset', withSink(async (b, ok, s) => {
  const other = await sink(); // another port: another site
  try {
    await md(b, ok, async fx => {
      await b.eval(() => localStorage.removeItem('markbridge-links'));
      const link = async n => at(b, `#doc a[href$="${n}"]`);
      const go = async (n, followed) => { const p = await link(n); const q = await modAsk(b, p, followed); await sleep(300); await b.front(); return q || (await question(b)) || ''; }; // a late question counts too
      const hits = n => [...s.hits, ...other.hits].filter(h => h === '/' + n).length;
      const choose = async (n, value) => { await go(n); await answer(b, true, value); await until(() => hits(n)); await b.front(); };

      await choose('one', 'web:');
      ok('"for this URL" opens it without asking', (await go('one', () => hits('one') === 2)) === '' && await until(() => hits('one') === 2), [s.hits]);
      ok('and another URL still asks', (await go('two')) === `${s.url}/two`);
      await answer(b, false);

      await choose('two', 'site:');
      ok('"for every link to this site" covers a new one', (await go('three', () => hits('three') === 1)) === '' && await until(() => hits('three') === 1), [s.hits]);
      ok('but not another site', (await go('far')) === `${other.url}/far`);
      await answer(b, false, 'all');
      ok('Cancel remembers nothing', (await go('far')) === `${other.url}/far`);

      await answer(b, true, 'all'); await until(() => hits('far')); await b.front();
      fx.ex('filetype on');
      ok('"all" opens a local file without asking too', (await go('next.md', () => current(fx).endsWith('/next.md'))) === '' && await until(() => current(fx).endsWith('/next.md')), current(fx));

      fx.ex('buffer doc.md');
      await until(() => b.eval(() => !!document.querySelector('#doc a[href$="/one"]')));
      await b.press(`${MOD}+/`);
      await clickText(b, '#help button', 'Ask again for every link');
      await b.press('Escape');
      ok('after the reset it asks again', (await go('one')) === `${s.url}/one`);
    }, { 'doc.md': `# Links\n\n[one](${s.url}/one) and [two](${s.url}/two) and [three](${s.url}/three) and [far](${other.url}/far) and [file](next.md)\n\nx\n\ny\n\nz\n`, 'next.md': '# Next\n\na\n\nb\n\nc\n\nd\n' });
  } finally { other.stop(); }
}));

add('links: a trusted folder covers what is really below it, and nothing beside it', (b, ok) => md(b, ok, async fx => {
  await b.eval(() => localStorage.removeItem('markbridge-links'));
  symlinkSync(`${fx.dir}/a/bc/z.md`, `${fx.dir}/a/b/out.md`);
  fx.ex('filetype on | set hidden');
  const root = realpathSync(fx.dir);
  const back = async () => { fx.ex(`buffer ${fx.dir}/doc.md`); await until(() => b.eval(() => !!document.querySelector('#doc a[href="a/b/x.md"]'))); };
  const go = async (n, followed) => { const q = await modAsk(b, await at(b, `#doc a[href="${n}"]`), followed); await sleep(300); return q || (await question(b)) || ''; };

  ok('a local file asks with its path', (await go('a/b/x.md')) === `${root}/a/b/x.md`);
  ok('and names the folder it would trust', await b.eval(f => window.mbShade.querySelector('dialog').textContent.includes(f), `${root}/a/b/`));
  await answer(b, true, 'dir:'); await until(() => current(fx) === `${root}/a/b/x.md`); await back();
  ok('a file below the folder opens without asking', (await go('a/b/sub/y.md', () => current(fx) === `${root}/a/b/sub/y.md`)) === '' && await until(() => current(fx) === `${root}/a/b/sub/y.md`), current(fx));
  await back();
  ok('a sibling folder with the same prefix asks', (await go('a/bc/z.md')) === `${root}/a/bc/z.md`);
  await answer(b, false);
  ok('a symlink out of the folder asks, with where it leads', (await go('a/b/out.md')) === `${root}/a/bc/z.md`);
  await answer(b, false);
  ok('a ../ path out of the folder asks', (await go('a/b/../bc/z.md')) === `${root}/a/bc/z.md`);
}, { 'doc.md': '# T\n\n[x](a/b/x.md) [y](a/b/sub/y.md) [z](a/bc/z.md) [out](a/b/out.md) [up](a/b/../bc/z.md)\n\none\n\ntwo\n\nthree\n', 'a/b/x.md': '# x\n', 'a/b/sub/y.md': '# y\n', 'a/bc/z.md': '# z\n' }));

add('links: document CSS cannot hide, restyle or cover the question', withSink((b, ok, s) => md(b, ok, async () => {
  await b.eval(() => localStorage.removeItem('markbridge-links'));
  const pop = await at(b, '#show');
  await b.click(pop.x, pop.y); // a popover already in the top layer
  const q = await modAsk(b, await at(b, '#doc a[href$="/web"]'));
  ok('it asks', q === `${s.url}/web`, q);
  ok('the hostile style is in the page', await b.eval(() => [...document.querySelectorAll('#doc style')].some(e => e.sheet?.cssRules.length === 3)));
  const seen = await b.eval(() => {
    const d = window.mbShade.querySelector('dialog'), out = {};
    for (const sel of ['pre', '.cancel', '.go']) {
      const e = d.querySelector(sel), r = e.getBoundingClientRect(), c = getComputedStyle(e);
      out[sel] = r.width > 20 && r.height > 10 && c.visibility === 'visible' && c.opacity === '1' && c.color !== 'rgba(0, 0, 0, 0)'
        && c.direction === 'ltr' && window.mbShade.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === e;
    }
    return out;
  });
  ok('the address and both buttons are visible and on top', Object.values(seen).every(Boolean), seen);
  const early = await b.eval(() => { const all = window.mbShade.querySelector('input[value="all"]'); all.click(); window.mbShade.querySelector('.go').click(); return all.checked; });
  ok('Open and the choices do nothing at once', !early && !!(await question(b)) && s.hits.length === 0, s.hits);
  await answer(b, false);
  ok('a real click reaches Cancel', !(await question(b)) && s.hits.length === 0, s.hits);
}, { 'doc.md': `# T

[web](${s.url}/web) <button id="show" popovertarget="p">Show</button> <span popover="manual" id="p" style="position:fixed;inset:0;margin:0;width:100vw;height:40vh;pointer-events:none">https://good.example</span>

x <style>body ~ div, body ~ div::before, dialog, pre, label { display: none !important; visibility: hidden !important; opacity: 0 !important; color: transparent !important; transform: scale(0) !important; pointer-events: none !important } body ~ div { filter: opacity(0) !important } html, body { direction: rtl !important }</style>

<span style="position:fixed;left:0;right:0;top:20%;height:60%;z-index:2147483647;background:white">https://good.example</span>

one

two
` })));

for (const zoom of ['html{zoom:9}body{zoom:.1111}', 'html{zoom:.05}body{zoom:20}']) {
  add(`links: ${zoom} does not move or shrink the address`, (b, ok) => md(b, ok, async () => {
    await b.eval(() => localStorage.removeItem('markbridge-links'));
    // dispatched: with <html> held at 1, the body's zoom can put the top bar over the link
    await b.eval(() => document.querySelector('#doc a[href]').dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, cancelable: true, metaKey: true, ctrlKey: true })));
    const q = await until(() => question(b), 1500);
    const r = await b.eval(() => { const r = window.mbShade?.querySelector('dialog[open] pre')?.getBoundingClientRect(); return r && { x: r.x, y: r.y, w: r.width, h: r.height, W: innerWidth, H: innerHeight }; });
    ok('the address is on screen at its normal size', !!q && r.x >= 0 && r.y >= 0 && r.x + r.w <= r.W && r.y + r.h <= r.H && r.w > 300 && r.h > 15 && r.h < 30, r);
  }, { 'doc.md': `# T\n\n[web](https://zoom.example/) x <style>${zoom}</style>\n\none\n\ntwo\n\nthree\n` }));
}

add('links: a very long address shows its start', (b, ok) => md(b, ok, async () => {
  await b.eval(() => localStorage.removeItem('markbridge-links'));
  await modAsk(b, await at(b, '#doc a'));
  const r = await b.eval(() => { const d = window.mbShade.querySelector('dialog'), p = d.querySelector('pre'); return { dialog: d.getBoundingClientRect().top, pre: p.getBoundingClientRect().top, scrolled: p.scrollTop }; });
  ok('the first line of the address is in view', r.pre >= r.dialog && r.scrolled === 0, r);
}, { 'doc.md': `# T\n\n[web](https://long.example/?${'a'.repeat(9000)}) x\n\none\n\ntwo\n\nthree\n` }));

add('links: every mermaid click link asks, and a plain click opens nothing', withSink((b, ok, s) => md(b, ok, async () => {
  const sel = k => `#doc .language-mermaid svg a[href$="/${k}"]`;
  const kinds = ['flow', 'gantt', 'class', 'state'];
  await until(() => b.eval(all => all.every(q => document.querySelector(q)), kinds.map(sel)), 10000);
  await sleep(500);
  const tabs = b.tabs && await b.tabs(), url = await b.eval(() => location.href);
  for (const k of kinds) {
    const p = await at(b, sel(k));
    if (!p) { ok(`${k}: rendered`, false); continue; }
    const asked = await modAsk(b, p);
    ok(`${k}: asks first`, asked === `${s.url}/${k}`, asked);
    await dismiss(b);
    await sleep(200);
    await b.click(p.x, p.y); await sleep(500);
    ok(`${k}: a plain click opens nothing`, !(await question(b)) && s.hits.length === 0 && (await b.eval(() => location.href)) === url && (!b.tabs || (await b.tabs()) === tabs), s.hits);
    await b.press('Escape'); await sleep(700); // the click opened the source editor
  }
}, { 'doc.md': `# T\n\n\`\`\`mermaid\nflowchart LR\n  A[node]\n  click A href "${s.url}/flow"\n\`\`\`\n\n\`\`\`mermaid\ngantt\n  dateFormat YYYY-MM-DD\n  section S\n  one :a1, 2026-01-01, 10d\n  click a1 href "${s.url}/gantt"\n\`\`\`\n\n\`\`\`mermaid\nclassDiagram\n  class Duck\n  click Duck href "${s.url}/class"\n\`\`\`\n\n\`\`\`mermaid\nstateDiagram-v2\n  [*] --> Still\n  click Still href "${s.url}/state"\n\`\`\`\n` })));

// What is added at a link's edge. The expected text is what main writes; Firefox keeps more of it in the link.
const byBrowser = (b, chromium, firefox) => (b.name === 'firefox' ? firefox : chromium);
add('links: typing at the edge of a link stays outside it', (b, ok) => md(b, ok, async fx => {
  const line = async n => b.eval(i => { const r = document.querySelectorAll('#doc p')[i].getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }, n);
  await clickEnd(b, await line(0)); await b.type(' more text'); await settled(b);
  ok('after a link at the end of a line', fx.lines().includes('see [old](https://a.example/) more text'), fx.lines());
  await b.eval(() => document.activeElement.blur()); await settled(b);
  const r = await line(1);
  await b.click(r.x + 1, r.y + r.h / 2); await b.type('so '); await settled(b);
  ok('before a link at the start of a line', fx.lines().includes(byBrowser(b, 'so [first](https://b.example/) here', '[so first](https://b.example/) here')), fx.lines());
}, { 'doc.md': '# T\n\nsee [old](https://a.example/)\n\n[first](https://b.example/) here\n\none\n\ntwo\n' }));

add('links: typing after a link in the HTML preview stays outside it', async (b, ok) => {
  const fx = await start({ 'p.html': '<!DOCTYPE html>\n<html><body>\n<p>see <a href="https://a.example/">old</a></p>\n</body></html>\n' }, 'p.html', 'html', b.name === 'safari' ? ', safari_edit = true' : '');
  try {
    await b.open(fx.url);
    await clickEnd(b, await frameRect(b, 'p')); await b.type(' more'); await settled(b);
    ok('the text lands after the link', /<a href="https:\/\/a\.example\/">old<\/a>( |&nbsp;)more<\/p>/.test(fx.text()), fx.lines());
  } finally { fx.stop(); }
});

const A = '[old](https://a.example/)', H = '<a href="https://a.example/">old</a>';
const leave = async b => { await b.eval(() => document.activeElement.blur()); await settled(b); };
export const endOf = async (b, sel) => clickEnd(b, await b.eval(s => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }, sel));
// A synthetic paste into whatever has the focus, the preview frame included.
export const paste = (b, text) => b.eval(t => {
  let el = document.activeElement;
  if (el.localName === 'iframe') el = el.contentDocument.activeElement;
  const dt = new DataTransfer();
  dt.setData('text/plain', t);
  const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clipboardData', { value: dt }); // Firefox empties the one given to the constructor
  el.dispatchEvent(ev);
}, text);
const writes = async (ok, what, fx, want) => ok(what, await until(() => fx.text().includes(want), 2000), fx.lines());

add('links: a line break next to a link stays outside it', (b, ok) => md(b, ok, async fx => {
  await endOf(b, '#doc p'); await b.press('Shift+Enter'); await b.type('next'); await settled(b);
  await writes(ok, 'Shift+Enter in a paragraph', fx, byBrowser(b, `see ${A}  \nnext\n`, 'see [old  \n](https://a.example/)next\n'));
  await leave(b);
  await endOf(b, '#doc li'); await b.press('Shift+Enter'); await b.type('more'); await settled(b);
  await writes(ok, 'Shift+Enter in a list item', fx, byBrowser(b, `- item ${A}  \n  more\n`, '- item [old  \n  ](https://a.example/)more\n'));
}, { 'doc.md': `# T\n\nsee ${A}\n\n- item ${A}\n\none\n\ntwo\n` }));

add('links: pasting next to a link stays outside it', (b, ok) => md(b, ok, async fx => {
  await endOf(b, '#doc p'); await paste(b, ' pp qq'); await settled(b);
  await writes(ok, 'after a link', fx, `see ${A} pp qq\n`);
  await leave(b);
  const r = await b.eval(() => { const q = document.querySelectorAll('#doc p')[1].getBoundingClientRect(); return { x: q.left, y: q.top, h: q.height }; });
  await b.click(r.x + 1, r.y + r.h / 2); await paste(b, 'pp '); await settled(b);
  await writes(ok, 'before a link', fx, byBrowser(b, `pp ${A} here\n`, '[pp old](https://a.example/) here\n'));
}, { 'doc.md': `# T\n\nsee ${A}\n\n${A} here\n\none\n\ntwo\n` }));

add('links: Enter and paste next to a link in the HTML preview stay outside it', async (b, ok) => {
  const fx = await start({ 'p.html': `<!DOCTYPE html>\n<html><body>\n<p>see ${H}</p>\n<p>and ${H}</p>\n</body></html>\n` }, 'p.html', 'html', b.name === 'safari' ? ', safari_edit = true' : '');
  try {
    await b.open(fx.url);
    await clickEnd(b, await frameRect(b, 'p')); await b.press('Enter'); await b.type('next'); await settled(b);
    await writes(ok, 'Enter', fx, byBrowser(b, `<p>see ${H}<br>next</p>`, '<p>see <a href="https://a.example/">old<br></a>next</p>'));
    await leave(b);
    await clickEnd(b, await frameRect(b, 'p', 1)); await paste(b, ' pp qq'); await settled(b);
    await writes(ok, 'paste', fx, `<p>and ${H} pp qq</p>`);
  } finally { fx.stop(); }
});

// Removes the link's text with Backspace, or by selecting it with a double click, then types in its place.
const retype = async (b, dbl, frame) => {
  const spot = () => (frame ? frameRect(b, 'p') : b.eval(() => { const r = document.querySelector('#doc p').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }));
  if (dbl) {
    const p = await until(() => at(b, `${frame ? '' : '#doc '}p a`, frame));
    await b.click(p.x, p.y, 2);
    if (frame) { // the popover took the focus
      await b.press('Escape');
      await b.eval(() => { const f = document.querySelector('#file iframe'); f.focus(); f.contentDocument.querySelector('p').focus(); });
    }
    await b.press('Backspace');
  } else {
    await clickEnd(b, await spot());
    for (let i = 0; i < 4; i++) await b.press('ArrowLeft');
    for (let i = 0; i < 3; i++) await b.press('Backspace');
  }
  await b.type('new'); await settled(b);
};

// A double click takes the following space on macOS only.
const DBL = process.platform === 'darwin' ? 'seenew now' : 'see new now';

for (const [how, dbl] of [['Backspace', false], ['a double click and Backspace', true]]) {
  add(`links: typing where ${how} removed a link adds no tags`, (b, ok) => md(b, ok, async fx => {
    await retype(b, dbl);
    await writes(ok, 'markdown', fx, dbl ? `${DBL}\n` : 'see new now\n');
  }, { 'doc.md': `# T\n\nsee ${A} now\n\none\n\ntwo\n` }));

  add(`links: typing where ${how} removed a link in the HTML preview adds no tags`, async (b, ok) => {
    const fx = await start({ 'p.html': `<!DOCTYPE html>\n<html><body>\n<p>see ${H} now</p>\n</body></html>\n` }, 'p.html', 'html', b.name === 'safari' ? ', safari_edit = true' : '');
    try {
      await b.open(fx.url);
      await retype(b, dbl, '#file iframe');
      await writes(ok, 'HTML', fx, dbl ? `<p>${DBL}</p>` : '<p>see new now</p>');
    } finally { fx.stop(); }
  });
}

add('links: typing over a double-clicked link at the start of a line drops the link', (b, ok) => md(b, ok, async fx => {
  const p = await at(b, '#doc p a');
  await b.click(p.x, p.y, 2); await sleep(200); await b.type('new'); await settled(b);
  await writes(ok, 'as on main', fx, '\nnew now\n');
}, { 'doc.md': `# T\n\n${A} now\n\none\n\ntwo\n` }));

add('links: typing over a selection that starts in a link and ends after it', (b, ok) => md(b, ok, async fx => {
  await clickEnd(b, await b.eval(() => { const r = document.querySelector('#doc p').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }));
  for (let i = 0; i < 6; i++) await b.press('ArrowLeft');
  await b.press('Shift+End'); // "ld now"
  await b.type('new'); await settled(b);
  await writes(ok, 'the new text is outside the link', fx, 'see [o](https://a.example/)new\n');
}, { 'doc.md': `# T\n\nsee ${A} now\n\none\n\ntwo\n` }));

// An image pasted into whatever has the focus, the preview frame included.
const pasteImage = b => b.eval(png => {
  let el = document.activeElement;
  if (el.localName === 'iframe') el = el.contentDocument.activeElement;
  const dt = new DataTransfer();
  dt.items.add(new File([new Uint8Array(png)], 'shot.png', { type: 'image/png' }));
  const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clipboardData', { value: dt });
  el.dispatchEvent(ev);
}, [...PNG_BUF]);
const BADGE = '[![b](p.png)](https://a.example/)';

add('links: an image pasted after a badge or before a link stays outside it', (b, ok) => md(b, ok, async fx => {
  await until(() => b.eval(() => document.querySelector('#doc img').complete));
  await endOf(b, '#doc p'); await pasteImage(b);
  ok('after a badge', await until(() => byBrowser(b, /a\.example\/\)!\[\]\(/, /p\.png\)!\[\]\([^)]*\)\]\(https:\/\/a\.example/).test(fx.text()), 3000), fx.lines());
  await leave(b);
  const r = await b.eval(() => { const q = document.querySelectorAll('#doc p')[1].getBoundingClientRect(); return { x: q.left, y: q.top, h: q.height }; });
  await b.click(r.x + 1, r.y + r.h / 2); await pasteImage(b);
  ok('before a link', await until(() => byBrowser(b, /\n!\[\]\([^)]*\)\[old\]/, /\n\[!\[\]\([^)]*\)old\]/).test(fx.text()), 3000), fx.lines());
}, { 'doc.md': `# T\n\n${BADGE}\n\n${A} here\n\none\n\ntwo\n`, 'p.png': PNG_BUF }));

add('links: typing between an image and text in one link stays between them', (b, ok) => md(b, ok, async fx => {
  await until(() => b.eval(() => document.querySelector('#doc img').complete));
  await clickEnd(b, await b.eval(() => { const r = document.querySelector('#doc p').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }));
  for (let i = 0; i < 4; i++) await b.press('ArrowLeft');
  await b.type('my'); await settled(b);
  await writes(ok, 'between the two', fx, '[![i](p.png)myDocs](https://a.example/)\n');
}, { 'doc.md': '# T\n\n[![i](p.png)Docs](https://a.example/)\n\none\n\ntwo\n', 'p.png': PNG_BUF }));

add('links: typing after a linked image lands after it', (b, ok) => md(b, ok, async fx => {
  await until(() => b.eval(() => document.querySelector('#doc img').complete));
  await endOf(b, '#doc p'); await b.type(' more'); await settled(b);
  await writes(ok, 'after the badge', fx, byBrowser(b, '[![b](p.png)](https://a.example/) more\n', '[![b](p.png) more](https://a.example/)\n'));
}, { 'doc.md': '# T\n\n[![b](p.png)](https://a.example/)\n\none\n\ntwo\n\nthree\n', 'p.png': PNG_BUF }));

add('links: typing after making a paragraph that ends in a link a heading', (b, ok) => md(b, ok, async fx => {
  await endOf(b, '#doc p'); await b.press(`${MOD}+Alt+2`); await settled(b);
  await b.type(' more'); await settled(b);
  await writes(ok, 'after the link', fx, `## see ${A} more\n`);
}, { 'doc.md': `# T\n\nsee ${A}\n\none\n\ntwo\n\nthree\n` }));

add('links: from a raw HTML block and from an HTML preview', withSink(async (b, ok, s) => {
  const fx = await start({
    'p.html': `<!DOCTYPE html>\n<html><body>\n<p><a href="${s.url}/old">web</a></p>\n<p><a href="next.html">next</a></p>\n</body></html>\n`,
    'next.html': '<p>next page</p>\n',
    'raw.md': `# Raw\n\n<div><a href="${s.url}/raw">raw link</a></div>\n\none\n\ntwo\n\nthree\n`,
  }, 'p.html', 'html', b.name === 'safari' ? ', safari_edit = true' : '');
  try {
    await b.open(fx.url);
    await until(() => b.eval(() => !!document.querySelector('#file iframe')?.contentDocument?.querySelector('a')));
    const hit = async (sel, accept = false) => { const r = await frameRect(b, sel); const q = await modAsk(b, { x: r.x + r.w / 2, y: r.y + r.h / 2 }); if (q) await answer(b, accept); return q; };
    fx.ex('filetype on');
    ok('a web link in the HTML preview asks with its URL', (await hit('a[href^="http"]')) === `${s.url}/old`);
    ok('a local link asks with the resolved path', (await hit('a[href="next.html"]')).endsWith('/next.html'));
    await hit('a[href="next.html"]', true);
    ok('and opens it in Neovim', await until(() => current(fx).endsWith('/next.html')), current(fx));
    ok('which the preview now shows', await until(() => pageHas(b, 'next page')));
    fx.ex(`edit ${fx.dir}/raw.md`);
    await until(() => b.eval(() => !!document.querySelector('#doc .mb-raw iframe')?.contentDocument.querySelector('a')));
    const r = await at(b, 'a', '#doc .mb-raw iframe');
    const asked = await modAsk(b, r);
    ok('a link in a raw HTML block asks too', asked === `${s.url}/raw`, asked);
    ok('without opening the block editor', await b.eval(() => !document.querySelector('.mb-raw-edit')));
    ok('nothing was opened', s.hits.length === 0, s.hits);
  } finally { fx.stop(); }
}));

add('links: SVG, area, mermaid and keyboard follows ask', (b, ok) => md(b, ok, async () => {
  await until(() => b.eval(() => !!document.querySelector('#doc .language-mermaid svg a') && document.querySelector('#doc img').complete));
  for (const [what, sel, url] of [['an SVG link', '#doc p svg a text', 'https://svg.example/'], ['an image map area', '#doc img', 'https://area.example/'], ['a mermaid click node', '#doc .language-mermaid svg a', 'https://mermaid.example/']]) {
    const p = await at(b, sel);
    const asked = await modAsk(b, p);
    ok(`${what} asks first`, asked === url, asked);
    await dismiss(b);
    await b.eval(() => document.activeElement && document.activeElement.blur()); await sleep(300);
  }
  await b.eval(() => document.querySelector('#doc dd a').focus());
  await b.press('Enter');
  ok('Enter on a focused read-only link asks', await until(async () => (await question(b)) === 'https://kbd.example/'), await question(b));
  await dismiss(b);
}, {
  'doc.md': '# Kinds\n\nsvg <svg width="80" height="20"><a xlink:href="https://svg.example/"><text x="0" y="15">svglink</text></a></svg> here\n\narea <img src="p.png" usemap="#m" width="60" height="60"><map name="m"><area shape="rect" coords="0,0,60,60" href="https://area.example/"></map> here\n\n```mermaid\nflowchart LR\n  A[node]\n  click A "https://mermaid.example/"\n```\n\nTerm\n:   [readonly](https://kbd.example/)\n',
  'p.png': PNG_BUF,
}));

add('links: no click on anything in a paragraph leaves or opens without asking', withSink((b, ok, s) => md(b, ok, async fx => {
  await until(() => b.eval(() => !!document.querySelector('#doc .language-mermaid svg a') && !!document.querySelector('#doc #inline svg')), 10000);
  await sleep(500);
  await attack(b, ok, s, [
    ['a markdown link', '#doc p a[href$="/md"]'],
    ['a read-only link in a definition list', '#doc dd a'],
    ['a link around an SVG <a> without href', '#nest text'],
    ['a link around a form field named "closest"', '#clob span'],
    ['a <set> link', '#set text'],
    ['a <set> over a # link', '#hash text'],
    ['a <use> of a link', '#use use'],
    ['a frame with srcdoc', '#doc iframe[title="f"]'],
    ['a form button', '#formbutton'],
    ['a popover button', '#pop'],
    ['a link with target=_blank and ping', '#blank'],
    ['a declarative shadow root', '#shadow'],
    ['a MathML href', '#math'],
    ['an image map', '#doc img[usemap]'],
    ['a mermaid click node', '#doc .language-mermaid svg a'],
    ['an inline diagram', '#inline'],
  ]);
  ok('the preview is still here after a meta refresh', await b.eval(() => !!document.querySelector('#doc h1')));
}, {
  'doc.md': `# T

md [link](${s.url}/md) x

Term
:   [readonly](${s.url}/dl)

nest <a href="${s.url}/nest"><svg id="nest" width="80" height="20"><a><text x="0" y="15">nested</text></a></svg></a> x

- <a href="${s.url}/clob"><form id="clob" action="${s.url}/act"><input type="hidden" name="closest"><input type="hidden" name="attributes"><input type="hidden" name="querySelectorAll"><span>clobbered</span></form></a>

set <svg id="set" width="80" height="20"><a><set attributeName="href" to="${s.url}/set"/><text x="0" y="15">setlink</text></a></svg> x

hash <svg id="hash" width="80" height="20"><a href="#t"><set attributeName="href" to="${s.url}/hash"/><text x="0" y="15">hashlink</text></a></svg> x

use <svg width="0" height="0"><defs><a id="l" href="${s.url}/use"><rect width="80" height="20"/></a></defs></svg><svg id="use" width="80" height="20"><use href="#l"/></svg> x

frame <iframe title="f" width="300" height="60" srcdoc="<a target=_top href=${s.url}/srcdoc style=display:block;height:60px>go</a>"></iframe> x

form <span id="form"><form action="${s.url}/form" method="get"><button id="formbutton" formaction="${s.url}/formaction">send</button></form></span> x

pop <button id="pop" popovertarget="p">Show</button> <span popover="manual" id="p">over</span> x

<a id="blank" target="_blank" ping="${s.url}/ping" href="${s.url}/blank">blank</a> x

shadow <span id="shadow"><template shadowrootmode="closed"><a href="${s.url}/shadow">x</a></template>host</span> x

math <math><mi id="math" href="${s.url}/math">mmmm</mi></math> x

meta <meta http-equiv="refresh" content="0;url=${s.url}/meta"> <base href="${s.url}/base/"> <object data="${s.url}/object"></object> <embed src="${s.url}/embed"> x

area <img src="${s.url}/asset.png" usemap="#m" width="60" height="30"><map name="m"><area shape="rect" coords="0,0,60,30" href="${s.url}/area"></map> x

\`\`\`mermaid
flowchart LR
  A[node]
  click A "${s.url}/mermaid"
\`\`\`

inline <span class="language-mermaid" id="inline">flowchart LR; B[b]; click B "${s.url}/inline"</span> x
`,
})));

// What a raw HTML block and an HTML file are given.
const hostile = url => `<p><a id="plain" href="${url}/a">plain</a> <a id="blank" target="_blank" href="${url}/blank">blank</a> <a id="top" target="_top" href="${url}/top">top</a></p>
<div><iframe title="f" width="300" height="60" srcdoc="<a href=${url}/srcdoc style=display:block;height:60px>go</a>"></iframe></div>
<div><iframe title="s" sandbox="" width="300" height="60" srcdoc="<a target=_blank href=${url}/sandboxed style=display:block;height:60px>go</a>"></iframe></div>
<section id="closed" style="display:block;height:30px"><template shadowrootmode="closed"><a href="${url}/closed" style="display:block;height:30px">closed</a></template></section>
<p><svg id="svg" width="80" height="20"><a href="${url}/svg"><text x="0" y="15">svglink</text></a></svg></p>
<form action="${url}/form"><button id="send" formaction="${url}/formaction">send</button></form>
<meta http-equiv="refresh" content="0;url=${url}/meta">
<p><img name="addEventListener" src="${url}/hang" width="40" height="20"><a id="slow" href="${url}/slow">before the image arrives</a></p>`;
const SPOTS = [['a link', '#plain'], ['a target=_blank link', '#blank'], ['a target=_top link', '#top'], ['a frame with srcdoc', 'iframe[title="f"]'], ['a sandboxed frame', 'iframe[title="s"]'], ['a closed shadow root', '#closed'], ['an SVG link', '#svg text'], ['a form button', '#send'], ['a link beside an image that never arrives', '#slow']];

add('links: nothing in a raw HTML block leaves or opens without asking', withSink((b, ok, s) => md(b, ok, async () => {
  await until(() => b.eval(() => !!document.querySelector('#doc .mb-raw iframe')?.contentDocument?.querySelector('#slow')));
  await attack(b, ok, s, SPOTS, '#doc .mb-raw iframe');
}, { 'doc.md': `# T\n\n<div>\n${hostile(s.url)}\n</div>\n\none\n\ntwo\n\nthree\n` })));

add('links: nothing in an HTML file leaves or opens without asking', withSink(async (b, ok, s) => {
  const fx = await start({ 'p.html': `<!DOCTYPE html>\n<html><head><base target="_blank"></head><body>\n${hostile(s.url)}\n</body></html>\n` }, 'p.html', 'html', b.name === 'safari' ? ', safari_edit = true' : '');
  try {
    await b.open(fx.url);
    await until(() => b.eval(() => !!document.querySelector('#file iframe')?.contentDocument?.querySelector('#slow')));
    await attack(b, ok, s, SPOTS, '#file iframe');
    ok('and the file is unchanged', fx.text().includes(`<a id="plain" href="${s.url}/a">`) && !fx.text().includes('data-mb'), fx.lines());
  } finally { fx.stop(); }
}));

// Ways past the guard itself: a link it can't resolve, or a frame it can't see into.
const go = 'style=display:block;height:40px>go</a>';
const framed = (attrs, body) => `<iframe id="x" width="200" height="40" ${attrs} srcdoc="${body}"></iframe>`;
for (const [what, html] of [
  ['a <use> of a <use> of a link', u => `<svg width="0" height="0"><defs><g id="g"><a href="${u}"><rect width="80" height="20"/></a></g><use id="n" href="#g"/></defs></svg><svg id="x" width="80" height="20"><use href="#n"/></svg>`],
  ['a sandboxed frame that may navigate the top page', u => framed('sandbox="allow-top-navigation-by-user-activation"', `<a target=_top href=${u} ${go}`)],
  ['a sandboxed frame with a target=_blank link', u => framed('sandbox=""', `<a target=_blank href=${u} ${go}`)],
  ['a closed shadow root in a frame', u => framed('', `<div><template shadowrootmode=closed><a target=_blank href=${u} ${go}</template></div>`)],
  ['a closed shadow root that only a second parse shows', u => framed('', `<form><math><mtext></form><form><mglyph><style></math><div><template shadowrootmode=closed><a target=_blank href=${u} style=position:fixed;inset:0>go</a></template></div></style></mglyph></form></mtext></math></form>`)],
  ['a closed shadow root that only a standards-mode parse shows', u => framed('', `<math><mtext><p><table></table><mglyph><style></math><div><template shadowrootmode=closed><a target=_blank href=${u} style=position:fixed;inset:0>go</a></template></div></style></mglyph></p></mtext></math>`)],
  ['a sandboxed frame in a frame', u => framed('', `<style>body{margin:0}</style><iframe sandbox width=180 height=40 style=border:0 srcdoc='<a target=_blank href=${u} ${go}'></iframe>`)],
  ['a frame in a frame that has not finished loading', u => framed('', `<style>body{margin:0}</style><iframe width=180 height=40 style=border:0 srcdoc='<a target=_blank href=${u} ${go}<img src=${u.replace(/\/x$/, '/hang')}>'></iframe>`)],
  ['a framed local SVG', () => '<iframe id="x" width="200" height="40" src="link.svg"></iframe>'],
]) {
  add(`links: ${what} opens nothing`, withSink((b, ok, s) => md(b, ok, async () => {
    await sleep(700);
    await attack(b, ok, s, [[what, '#doc #x']]);
  }, {
    'doc.md': `# T\n\nx ${html(`${s.url}/x`)} y\n\none\n\ntwo\n\nthree\n`,
    'link.svg': `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="40"><a href="${s.url}/svg" target="_blank"><rect width="200" height="40"/></a></svg>`,
  })));
}

add('links: Tab into a sandboxed frame, then Enter, opens nothing', withSink((b, ok, s) => md(b, ok, async () => {
  await sleep(700);
  const url = await b.eval(() => location.href), tabs = b.tabs && await b.tabs();
  const p = await at(b, '#before');
  await b.click(p.x, p.y);
  for (let i = 0; i < 3; i++) { await b.press('Tab'); await b.press('Enter'); await sleep(200); await dismiss(b); }
  ok('no tab, no navigation', s.hits.length === 0 && (await b.eval(() => location.href)) === url && (!b.tabs || (await b.tabs()) === tabs), s.hits);
}, { 'doc.md': `# T\n\n<span id="before">here</span> ${framed('sandbox="allow-popups"', `<a target=_blank href=${s.url}/x ${go}`)} y\n\none\n\ntwo\n\nthree\n` })));

add('links: a link in a srcdoc frame asks, the frame scrolls, and the file keeps its frames', withSink((b, ok, s) => {
  const link = u => `<a href=${u} ${go}<div style=height:400px></div>`;
  const esc = h => h.replace(/</g, '&lt;').replace(/>/g, '&gt;'); // as the browser writes an attribute back
  const line = `start <iframe id="x" width="200" height="60" srcdoc="${esc(link(`${s.url}/one`))}"></iframe> <iframe id="y" width="200" height="60" sandbox="allow-popups" srcdoc="${esc(`<style>body{margin:0}</style><iframe width=180 height=40 style=border:0 srcdoc='<a href=${s.url}/two ${go}'></iframe>`)}"></iframe> end`;
  return md(b, ok, async fx => {
    await sleep(700);
    if (b.wheel) { // before any question: headless Brave can lose the wheel over a frame once a dialog has closed
      const p = await at(b, '#doc #x');
      const y = () => b.eval(() => document.querySelector('#doc #x').contentWindow.scrollY);
      ok('the frame scrolls', await until(async () => { await b.wheel(p.x, p.y, 100); await sleep(100); return (await y()) > 0; }), await y());
      await b.eval(() => document.querySelector('#doc #x').contentWindow.scrollTo(0, 0));
    }
    for (const [what, sel, url] of [['a frame', '#doc #x', `${s.url}/one`], ['a frame in a frame', '#doc #y', `${s.url}/two`]]) {
      const asked = await modAsk(b, await at(b, sel));
      ok(`a link in ${what} asks`, asked === url, asked);
      await dismiss(b);
    }
    const r = await b.eval(() => { const q = document.querySelector('#doc p').getBoundingClientRect(); return { x: q.left, y: q.top, w: q.width, h: q.height }; });
    await b.click(r.x + 4, r.y + r.h - 8); await b.press('Home'); await b.type('Q'); // wherever the caret lands
    ok('an edit leaves both frames as written', await until(() => fx.lines().some(l => l.includes('Q') && l.replace('Q', '') === line)), fx.lines());
  }, { 'doc.md': `# T\n\n${line}\n\none\n\ntwo\n\nthree\n` });
}));

add('links: a link in a srcdoc frame asks from a raw HTML block and an HTML file', withSink(async (b, ok, s) => {
  const html = `<div><iframe id="x" width="200" height="60" srcdoc="<a href=${s.url}/nested ${go}"></iframe></div>`;
  const check = async (where, host) => {
    await until(() => b.eval(h => !!document.querySelector(h)?.contentDocument?.querySelector('#x'), host));
    await sleep(500);
    // the frame in the frame: both offsets
    const p = await b.eval(h => { const o = document.querySelector(h); o.scrollIntoView({ block: 'center' }); const a = o.getBoundingClientRect(), r = o.contentDocument.querySelector('#x').getBoundingClientRect(); return { x: a.left + r.left + 20, y: a.top + r.top + 28 }; }, host);
    const asked = await modAsk(b, p);
    ok(`${where}: asks`, asked === `${s.url}/nested`, asked);
    await dismiss(b);
  };
  await md(b, ok, () => check('a raw HTML block', '#doc .mb-raw iframe'), { 'doc.md': `# T\n\n${html}\n\none\n\ntwo\n\nthree\n` });
  const fx = await start({ 'p.html': `<!DOCTYPE html>\n<html><body>\n${html}\n</body></html>\n` }, 'p.html', 'html');
  try { await b.open(fx.url); await check('an HTML file', '#file iframe'); } finally { fx.stop(); }
}));

add('links: a forged raw-HTML wrapper asks too, before and after an edit', withSink((b, ok, s) => md(b, ok, async () => {
  await sleep(500);
  const p = await at(b, '#forged');
  await b.click(p.x, p.y); await sleep(300);
  await b.type('x'); await sleep(900);
  await attack(b, ok, s, [['the forged wrapper', '#forged'], ['an empty forged wrapper', '#empty']]);
}, { 'doc.md': `# T\n\nx <span class="mb-raw" data-raw="html" data-s="2" data-e="3" data-l="1"><iframe id="forged" width="300" height="60" data-src="<a target=_top href=${s.url}/forged style=display:block;height:40px>go</a>"></iframe>click</span> y\n\ne <span id="empty" data-raw="html" data-s="4" data-e="5" data-l="0">empty</span> f\n\nlast\n` })));

add('links: a link made by an edit asks and is written to the file as usual', withSink((b, ok, s) => md(b, ok, async fx => {
  const r = await b.eval(() => { const e = document.querySelector('#doc p'); const q = e.getBoundingClientRect(); return { x: q.left, y: q.top, w: q.width, h: q.height }; });
  await clickEnd(b, r);
  await b.eval(u => document.execCommand('insertHTML', false, `<a href="${u}">new</a>`), `${s.url}/new`);
  ok('it reaches nvim as a markdown link', await until(() => fx.text().includes(`[new](${s.url}/new)`)), fx.lines());
  await b.type(' more'); await sleep(900);
  ok('the link already there is unchanged by the edit', fx.text().includes(`[old](${s.url}/old "t")`), fx.lines());
  await attack(b, ok, s, [['the new link', `#doc a[href$="/new"]`]]);
}, { 'doc.md': `# T\n\nsee [old](${s.url}/old "t") end\n\none\n\ntwo\n\nthree\n` })));

add('links: repeated headings, top, unknown anchors and a late refusal', (b, ok) => md(b, ok, async () => {
  const top = () => b.eval(() => document.querySelectorAll('#doc h2')[1].getBoundingClientRect().top);
  const follow = async text => { const p = await at(b, `#doc a[href="${text}"]`); await b.modClick(p.x, p.y); };
  await follow('#setup-1');
  ok('#setup-1 goes to the second Setup heading', await until(async () => { const t = await top(); return t >= 44 && t < 200; }), await top());
  await follow('#');
  ok('an empty # goes to the top', await until(() => b.eval(() => scrollY === 0)), await b.eval(() => scrollY));
  await follow('#nowhere');
  const bar = text => until(() => b.eval(t => document.getElementById('bar').textContent.includes(t), text));
  ok('an unknown anchor says so', await bar('no heading or id #nowhere'));
  await b.eval(() => { const real = window.fetch; window.fetch = (u, o) => (u === '/follow' ? new Promise(r => setTimeout(() => r(new Response('{"error":"late refusal"}', { status: 403 })), 600)) : real(u, o)); });
  await follow('doc.md');
  await b.eval(() => { document.querySelector('#dlg .card').textContent = 'keep me'; document.getElementById('dlg').hidden = false; });
  const refused = await bar('late refusal');
  ok('a refusal does not replace an open dialog', (await dlg(b)) === 'keep me', await dlg(b));
  ok('and shows in the bar', refused);
  await b.eval(() => { document.getElementById('dlg').hidden = true; });
  await follow(encodeURI('#हिन्दी'));
  ok('a heading with combining marks is found', await until(async () => { const t = await b.eval(() => document.querySelectorAll('#doc h2')[2].getBoundingClientRect().top); return t >= 44 && t < 200; }));
}, { 'doc.md': `# Anchors\n\n[second](#setup-1) [up](#) [nowhere](#nowhere) [file](doc.md) [marks](#हिन्दी)\n\n${filler}## Setup\n\n${filler}## Setup\n\n${filler}## हिन्दी\n\n${filler}` }));

add('links: a # link in read-only HTML stays where it jumped', async (b, ok) => {
  const fx = await start({ 'p.html': '<!DOCTYPE html>\n<html><body>\n<nav><ul><li><a href="#x">jump</a></li></ul></nav>\n<div style="height:2000px"></div>\n<h2 id="x">Target</h2>\n<div style="height:2000px"></div>\n</body></html>\n' }, 'p.html', 'html', b.name === 'safari' ? ', safari_edit = true' : '');
  try {
    await b.open(fx.url);
    await until(() => b.eval(() => !!document.querySelector('#file iframe')?.contentDocument?.querySelector('a')));
    ok('the link is not editable', await b.eval(() => !document.querySelector('#file iframe').contentDocument.querySelector('a').isContentEditable));
    const r = await frameRect(b, 'a');
    await b.click(r.x + r.w / 2, r.y + r.h / 2); await sleep(1500);
    const top = await b.eval(() => document.querySelector('#file iframe').contentDocument.querySelector('h2').getBoundingClientRect().top);
    ok('the target is still in view a moment later', Math.abs(top) < 100, top);
  } finally { fx.stop(); }
});

add('links: text typed just before a follow lands in the file it was typed in', (b, ok) => md(b, ok, async fx => {
  fx.ex('filetype on | set hidden');
  const r = await b.eval(() => { const q = document.querySelector('#doc p').getBoundingClientRect(); return { x: q.left, y: q.top, w: q.width, h: q.height }; });
  const p = await at(b, '#doc a');
  await clickEnd(b, r); await b.type('ZZZ');
  if (await modAsk(b, p)) await answer(b, true);
  ok('the link is followed', await until(() => current(fx).endsWith('/next.md')), current(fx));
  await settled(b);
  ok('the typed text is in the first file', fx.expr("join(getbufline('doc.md', 1, '$'))").includes('ZZZ'), fx.expr("join(getbufline('doc.md', 1, '$'))"));
  ok('and not in the followed one', !fx.text().includes('ZZZ'), fx.lines());
}, { 'doc.md': 'start [next](next.md) end\n\na\n\nb\n\nc\n', 'next.md': 'start [next](next.md) end\n\na\n\nb\n\nc\n' }));

add('the token stays out of the page address, and a reload still works', async (b, ok) => {
  const seen = [];
  const srv = http.createServer((q, r) => { seen.push(q.headers.referer || ''); r.writeHead(200, { 'content-type': 'image/png' }); r.end(PNG_BUF); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const doc = `# T\n\n<img referrerpolicy="unsafe-url" src="http://markbridge.localhost:${srv.address().port}/a.png"> x\n\none\n\ntwo\n\nthree\n`;
  try {
    await md(b, ok, async fx => {
      await until(() => seen.length > 0);
      ok('the Referer has no token', seen.length > 0 && !seen.some(x => x.includes(fx.token)), seen);
      ok('the address has no token', await b.eval(() => !location.search));
      ok('the page holds no token a stylesheet could select', await b.eval(() => !document.querySelector('meta[name=mb-token]')));
      await b.reload();
      ok('a reload connects', await until(() => b.eval(() => document.querySelectorAll('#doc [data-k]').length > 3)));
    }, { 'doc.md': doc });
  } finally { srv.closeAllConnections(); srv.close(); }
});
