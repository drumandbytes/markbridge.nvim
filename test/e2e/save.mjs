// Nothing typed may be lost: save, undo and refresh straight after typing, before any debounce has fired.
import { sleep, MOD } from './driver.mjs';
import { add, start, md, html, until, rect, frameRect, clickEnd, toEnd, clickText, FILES } from './cases.mjs';

const save = b => b.press(`${MOD}+s`);
const button = (b, f) => b.eval(x => document.querySelector(`[data-f="${x}"]`).click(), f);
const onDisk = async (ok, fx, text, file = 'doc.md') => ok(`Cmd/Ctrl+S right after typing writes "${text}"`, await until(() => fx.disk(file).includes(text)), fx.disk(file));
const DOC = { 'doc.md': '---\ntitle: One\nauthor: Two\n---\n\nplain words here\n\n```js\nlet x = 1\n```\n\nsecond paragraph\n\nthird paragraph\n' };
const para = async b => clickEnd(b, await rect(b, 'p[data-k="p"]'));
const sourcePanel = async b => {
  await button(b, 'lhide');
  await b.eval(() => { const t = document.querySelector('#msrc textarea'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); });
};
const htmlPage = async b => {
  await until(() => b.eval(() => document.querySelector('#file iframe').contentDocument.querySelectorAll('[contenteditable="true"]').length > 1));
};

add('save flush: the rendered document', (b, ok) => md(b, ok, async fx => {
  await para(b); await b.type(' LAST'); await save(b);
  await onDisk(ok, fx, 'plain words here LAST');
}, DOC));

add('save flush: the markdown source panel', (b, ok) => md(b, ok, async fx => {
  await sourcePanel(b); await b.type('PANEL'); await save(b);
  await onDisk(ok, fx, 'PANEL');
}, DOC));

add('save flush: a code block', (b, ok) => md(b, ok, async fx => {
  const r = await rect(b, 'pre[data-k="fence"]'); await b.click(r.x + 10, r.y + 10);
  await until(() => b.eval(() => !!document.querySelector('textarea.mb-raw-edit')));
  await b.press('End'); await b.type('23'); await save(b);
  await onDisk(ok, fx, 'let x = 123');
}, DOC));

add('save flush: a new block', (b, ok) => md(b, ok, async fx => {
  await para(b); await b.press('Enter'); await b.type('brand new'); await save(b);
  await onDisk(ok, fx, 'brand new');
}, DOC));

add('save flush: a frontmatter field', (b, ok) => md(b, ok, async fx => {
  await clickEnd(b, await rect(b, '.mb-fm input')); await b.type(' MORE'); await save(b);
  await onDisk(ok, fx, 'title: One MORE');
}, DOC));

add('save flush: two frontmatter fields typed quickly both stay, and YAML-special text is quoted', (b, ok) => md(b, ok, async fx => {
  const set = v => b.eval(x => x.forEach((value, n) => { const i = document.querySelectorAll('.mb-fm input')[n]; i.value = value; i.dispatchEvent(new Event('input', { bubbles: true })); }), v);
  await set(['One: x # y', 'Three']);
  ok('both fields reach nvim', await until(() => fx.lines().includes('author: Three') && fx.lines()[1] !== 'title: One'), fx.lines());
  ok('the title is quoted', fx.lines()[1] === 'title: "One: x # y"', fx.lines()[1]);
}, DOC));

add('save flush: the HTML preview, also two elements typed quickly', (b, ok) => html(b, ok, async fx => {
  await htmlPage(b);
  const h = await frameRect(b, 'h1'), li = await frameRect(b, 'li');
  await clickEnd(b, h); await b.type(' HEAD'); await clickEnd(b, li); await b.type(' ITEM'); await save(b);
  await onDisk(ok, fx, 'Hello HEAD', 'p.html');
  await onDisk(ok, fx, 'one ITEM', 'p.html');
}));

add('save flush: the HTML source and a stylesheet', (b, ok) => html(b, ok, async fx => {
  await htmlPage(b);
  await toEnd(b); await b.type('<!--SRC-->'); await save(b);
  await onDisk(ok, fx, '<!--SRC-->', 'p.html');
  await until(() => b.eval(() => [...document.querySelectorAll('button.ptab')].some(t => t.textContent.includes('a.css'))));
  await clickText(b, 'button.ptab', 'a.css');
  await until(() => b.eval(() => !!document.querySelector('textarea[aria-label="a.css"]')?.value));
  await b.eval(() => { const t = document.querySelector('textarea[aria-label="a.css"]'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); });
  await b.type('/*CSS*/'); await save(b);
  await onDisk(ok, fx, '/*CSS*/', 'a.css');
}));

add('save flush: undo sends the typed words first, so it undoes them', (b, ok) => md(b, ok, async fx => {
  await sourcePanel(b); await b.type('UNDONE'); await button(b, 'undo');
  await sleep(1500);
  ok('the words are not typed back in after the undo', !fx.text().includes('UNDONE'), fx.lines());
  await button(b, 'redo');
  ok('and redo brings them back: they were sent, not dropped', await until(() => fx.text().includes('UNDONE')), fx.lines());
}, DOC));

add('save flush: refresh sends the typed words first', (b, ok) => md(b, ok, async fx => {
  await b.eval(() => { window.asked = []; const f = window.fetch; window.fetch = (u, o) => { window.asked.push(String(u).split('?')[0]); return f(u, o); }; });
  await sourcePanel(b); await b.type('FRESH'); await button(b, 'refresh');
  ok('the words reach nvim', await until(() => fx.text().includes('FRESH')), fx.lines());
  const asked = await b.eval(() => window.asked.filter(u => u === '/edit' || u === '/refresh'));
  ok('before the reload is asked for', asked[0] === '/edit' && asked.includes('/refresh'), asked);
}, DOC));

add('save flush: the hide-source and Safari buttons light up', (b, ok) => (async () => {
  const lit = f => b.eval(x => document.querySelector(`[data-f="${x}"]`).classList.contains('on'), f);
  const fx = await start(FILES, 'p.html', 'html', ', safari_edit = true');
  try {
    await b.open(fx.url); await htmlPage(b);
    ok('the Safari button is lit while editing is allowed', await until(() => lit('sedit')));
    await button(b, 'lhide');
    ok('the hide-source button lights up', await lit('lhide'));
    await button(b, 'lhide');
    ok('and goes out again', !(await lit('lhide')));
  } finally { fx.stop(); }
})());
