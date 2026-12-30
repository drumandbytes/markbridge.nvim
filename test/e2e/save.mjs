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

add('save flush: a line break, then another HTML element, keeps the list', (b, ok) => html(b, ok, async fx => {
  await htmlPage(b);
  await clickEnd(b, await frameRect(b, 'h1')); await b.press('Shift+Enter'); await b.type('NEXT');
  await clickEnd(b, await frameRect(b, 'li')); await b.type(' ITEM'); await save(b); // the line break moved the list
  await onDisk(ok, fx, 'one ITEM', 'p.html');
  const disk = fx.disk('p.html');
  ok('the line break and the other item stay', /Hello<br[^>]*>NEXT/.test(disk) && disk.includes('<li>two</li>') && disk.includes('<ul>'), disk);
}));

add('save flush: an edited frontmatter comment stays a comment', (b, ok) => md(b, ok, async fx => {
  await clickEnd(b, await rect(b, '.mb-fm input'));
  for (let i = 0; i < 3; i++) await b.press('Backspace');
  await b.type('done'); await save(b);
  await onDisk(ok, fx, 'draft: true # done\n');
}, { 'doc.md': '---\ndraft: true # wip\n---\n\none\n\ntwo\n\nthree\n\nfour\n' }));

add('save flush: a paragraph, then the source panel, keeps both', (b, ok) => md(b, ok, async fx => {
  await sourcePanel(b); // open the panel before the paragraph edit, so it holds the old text
  await para(b); await b.type(' PAGE'); await sleep(1500);
  await b.eval(() => { const t = document.querySelector('#msrc textarea'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); });
  await b.type('PANEL'); await save(b);
  await onDisk(ok, fx, 'PANEL');
  ok('the paragraph edit is still there', fx.disk('doc.md').includes('plain words here PAGE'), fx.disk('doc.md'));
}, DOC));

add('save flush: the HTML preview, then its source, keeps both', (b, ok) => html(b, ok, async fx => {
  await htmlPage(b);
  await clickEnd(b, await frameRect(b, 'h1')); await b.type(' HEAD');
  await toEnd(b); await b.type('<!--SRC-->'); await save(b);
  await onDisk(ok, fx, '<!--SRC-->', 'p.html');
  ok('the preview edit is still there', fx.disk('p.html').includes('Hello HEAD'), fx.disk('p.html'));
}));

add('save flush: nvim removes the frontmatter while a field and a paragraph wait', (b, ok) => md(b, ok, async fx => {
  await clickEnd(b, await rect(b, '.mb-fm input')); await b.type(' FM'); await para(b); await b.type(' PARA');
  fx.ex('silent 1,5delete _'); await save(b);
  await onDisk(ok, fx, 'plain words here PARA');
  ok('no field is written over the body', !fx.text().includes('title:'), fx.lines());
  await sleep(1000); // :write bumps changedtick, so the next poll redraws the page: don't type into that
  await para(b); await b.type(' AFTER');
  ok('and later edits still arrive', await until(() => fx.text().includes('AFTER')), fx.lines());
}, DOC));

add('save flush: a field, a paragraph, and a change in nvim meanwhile', (b, ok) => md(b, ok, async fx => {
  await clickEnd(b, await rect(b, '.mb-fm input')); await b.type(' FM'); await para(b); await b.type(' PARA');
  fx.ex("call setline(line('$'), 'from nvim')"); await save(b);
  await onDisk(ok, fx, 'title: One FM');
  await onDisk(ok, fx, 'plain words here PARA');
  await onDisk(ok, fx, 'from nvim');
}, DOC));

add('save flush: HTML changed in nvim while two elements wait: nothing lands on the wrong one', (b, ok) => html(b, ok, async fx => {
  await htmlPage(b);
  const h = await frameRect(b, 'h1'), li = await frameRect(b, 'li');
  await clickEnd(b, h); await b.type(' HEAD'); await clickEnd(b, li); await b.type(' ITEM');
  fx.ex("call append(search('<body>', 'w'), '<h2>new</h2>')"); await save(b);
  await onDisk(ok, fx, 'Hello HEAD', 'p.html');
  await sleep(1000);
  const disk = fx.disk('p.html'), text = fx.text();
  ok('the other elements are untouched', disk.includes('<h2>new</h2>') && text.includes('<li>two</li>') && /<li>one( ITEM)?<\/li>/.test(text) && text.includes('<p>Some <b>bold</b> text'), text);
}));

const holdPoll = b => b.eval(() => { const f = window.fetch; window.fetch = (u, o) => String(u).startsWith('/state') ? new Promise(() => {}) : f(u, o); });

add('save flush: a bracketed frontmatter value, continued after a pause', (b, ok) => md(b, ok, async fx => {
  const set = v => b.eval(x => { const i = document.querySelector('.mb-fm input'); i.focus(); i.value = x; i.dispatchEvent(new Event('input', { bubbles: true })); }, v);
  await holdPoll(b); // the redraw it brings is a separate matter: Safari can move the second value into another field
  await set('[Draft]');
  ok('the first part reaches nvim', await until(() => fx.lines()[1] === 'title: [Draft]'), fx.lines());
  await sleep(700);
  await set('[Draft] My post'); await save(b);
  await onDisk(ok, fx, 'title: "[Draft] My post"');
}, DOC));

// :write bumps changedtick. With the poll held back, the page is sure to send the old one.
const saveAndHoldPoll = async (b, fx, text, file) => {
  await holdPoll(b);
  await save(b);
  await until(() => fx.disk(file).includes(text));
  await sleep(300);
};

add('save flush: a new line in the source panel straight after a save', (b, ok) => md(b, ok, async fx => {
  await sourcePanel(b); await b.type('ONE');
  await saveAndHoldPoll(b, fx, 'ONE', 'doc.md');
  await b.press('Enter'); await b.type('TWO'); await save(b);
  await onDisk(ok, fx, 'ONE\nTWO');
}, DOC));

add('save flush: a new block typed straight after a save', (b, ok) => md(b, ok, async fx => {
  await para(b); await b.type(' ONE');
  await saveAndHoldPoll(b, fx, ' ONE', 'doc.md');
  await b.press('Enter'); await b.type('brand new'); await save(b);
  await onDisk(ok, fx, 'brand new');
}, DOC));

add('save flush: typing in a stylesheet straight after a save', (b, ok) => html(b, ok, async fx => {
  await clickText(b, 'button.ptab', 'a.css');
  await until(() => b.eval(() => !!document.querySelector('textarea[aria-label="a.css"]')?.value));
  await b.eval(() => { const t = document.querySelector('textarea[aria-label="a.css"]'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); });
  await b.type('/*ONE*/');
  await saveAndHoldPoll(b, fx, '/*ONE*/', 'a.css');
  await b.type('/*TWO*/'); await save(b);
  await onDisk(ok, fx, '/*ONE*//*TWO*/', 'a.css');
}));
