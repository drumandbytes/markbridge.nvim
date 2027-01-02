// Nothing typed may be lost: save, undo and refresh straight after typing, before any debounce has fired.
import { sleep, MOD } from './driver.mjs';
import { paste, endOf } from './links.mjs';
import { add, start, md, html, until, settled, rect, frameRect, clickEnd, toEnd, clickText, hover, FILES } from './cases.mjs';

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
  await settled(b);
  ok('the words are not typed back in after the undo', !fx.text().includes('UNDONE'), fx.lines());
  await button(b, 'redo');
  ok('and redo brings them back: they were sent, not dropped', await until(() => fx.text().includes('UNDONE')), fx.lines());
}, DOC));

add('save flush: refresh sends the typed words first', (b, ok) => md(b, ok, async fx => {
  await b.eval(() => { window.asked = []; const f = window.fetch; window.fetch = (u, o) => { window.asked.push(String(u).split('?')[0]); return f(u, o); }; });
  await sourcePanel(b); await b.type('FRESH'); await button(b, 'refresh');
  ok('the words reach nvim', await until(() => fx.text().includes('FRESH')), fx.lines());
  const sent = () => b.eval(() => window.asked.filter(u => u === '/edit' || u === '/refresh'));
  await until(async () => (await sent()).includes('/refresh'));
  const asked = await sent();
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
  await para(b); await b.type(' PAGE'); await settled(b);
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
  await settled(b); // :write bumps changedtick, so the next poll redraws the page: don't type into that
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
  await settled(b);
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

// Firefox keeps a line break at a link's end inside the link, as it does without a save.
const LINK = '[old](https://a.example/)', A = '<a href="https://a.example/">old</a>';

add('save flush: type, paste and Shift+Enter next to a link', (b, ok) => md(b, ok, async fx => {
  const then = async (what, want) => {
    await save(b);
    ok(what, await until(() => fx.disk('doc.md').includes(want)), fx.disk('doc.md'));
    await b.eval(() => document.activeElement.blur()); await settled(b); // :write bumps changedtick: let the redraw pass
  };
  await endOf(b, '#doc p:nth-of-type(1)'); await b.type(' typed'); await then('typed text', `a ${LINK} typed\n`);
  await endOf(b, '#doc p:nth-of-type(2)'); await paste(b, ' pasted'); await then('pasted text', `b ${LINK} pasted\n`);
  await endOf(b, '#doc p:nth-of-type(3)'); await b.press('Shift+Enter'); await b.type('next'); await then('line break', b.name === 'firefox' ? 'c [old  \n](https://a.example/)next\n' : `c ${LINK}  \nnext\n`);
}, { 'doc.md': `a ${LINK}\n\nb ${LINK}\n\nc ${LINK}\n\none\n` }));

add('save flush: type, paste and Shift+Enter next to a link in the HTML preview', async (b, ok) => {
  const fx = await start({ 'p.html': `<!DOCTYPE html>\n<html><body>\n<p>a ${A}</p>\n<p>b ${A}</p>\n<p>c ${A}</p>\n</body></html>\n` }, 'p.html', 'html', b.name === 'safari' ? ', safari_edit = true' : '');
  try {
    await b.open(fx.url);
    const end = async n => clickEnd(b, await frameRect(b, 'p', n));
    const then = async (what, want) => {
      await save(b);
      ok(what, await until(() => want.test(fx.disk('p.html'))), fx.disk('p.html'));
      await settled(b);
    };
    await end(0); await b.type(' typed'); await then('typed text', /a <a [^>]*>old<\/a>( |&nbsp;)typed<\/p>/);
    await end(1); await paste(b, ' pasted'); await then('pasted text', /b <a [^>]*>old<\/a>( |&nbsp;)pasted<\/p>/);
    await end(2); await b.press('Shift+Enter'); await b.type('next'); await then('line break', b.name === 'firefox' ? /c <a [^>]*>old<br><\/a>next<\/p>/ : /c <a [^>]*>old<\/a><br>next<\/p>/);
  } finally { fx.stop(); }
});

add('save flush: the HTML preview, then at once a stylesheet tab, keeps the text', (b, ok) => html(b, ok, async fx => {
  await htmlPage(b);
  await until(() => b.eval(() => [...document.querySelectorAll('button.ptab')].some(t => t.textContent.includes('a.css'))));
  await clickEnd(b, await frameRect(b, 'h1')); await b.type(' HEAD'); await clickText(b, 'button.ptab', 'a.css');
  await settled(b); await save(b);
  await onDisk(ok, fx, 'Hello HEAD', 'p.html');
}));

add('save flush: the block menu, opened at once, keeps the typed text', (b, ok) => html(b, ok, async fx => {
  await htmlPage(b);
  const h = await frameRect(b, 'h1');
  await hover(b, h); await clickEnd(b, h); await b.type(' HEAD');
  await b.eval(() => document.querySelector('#fhnd > button').click()); await settled(b);
  await clickText(b, '#fhnd .menu button', 'Duplicate'); await settled(b); await save(b);
  ok('both copies have the typed text', await until(() => fx.disk('p.html').split('Hello HEAD').length === 3), fx.disk('p.html'));
}));

// The line break adds an element, so every block below it is renumbered while a second action is on its way.
const breakInHeading = async b => {
  await htmlPage(b);
  await until(() => b.eval(() => [...document.querySelectorAll('button.ptab')].some(t => t.textContent.includes('a.css'))));
  await clickEnd(b, await frameRect(b, 'h1')); await b.press('Shift+Enter'); await b.type('NEXT');
};
const tabThenType = async (b, sel, text) => {
  await clickText(b, 'button.ptab', 'a.css');
  await until(() => b.eval(s => !!document.querySelector('#file iframe').contentDocument.querySelector(s + '[contenteditable="true"]'), sel));
  await clickEnd(b, await frameRect(b, sel)); await b.type(text);
};

add('save flush: a line break, a tab at once, then another block of the redrawn page', (b, ok) => html(b, ok, async fx => {
  await breakInHeading(b); await tabThenType(b, 'li', ' ITEM');
  await settled(b); await save(b);
  await onDisk(ok, fx, 'one ITEM', 'p.html');
  const disk = fx.disk('p.html');
  ok('the line break and the list stay', /Hello<br[^>]*>NEXT/.test(disk) && disk.includes('<ul>') && disk.includes('<li>two</li>'), disk);
}));

add('save flush: a line break, then at once the block menu deletes the block it was opened on', (b, ok) => html(b, ok, async fx => {
  await breakInHeading(b);
  await hover(b, await frameRect(b, 'p', 2)); await b.eval(() => document.querySelector('#fhnd > button').click()); await settled(b);
  await clickText(b, '#fhnd .menu button', 'Delete'); await settled(b); await save(b);
  ok('the paragraph is gone', await until(() => !fx.disk('p.html').includes('the link')), fx.disk('p.html'));
  const text = fx.text();
  ok('the line break and the other blocks stay', /Hello<br[^>]*>NEXT/.test(text) && text.includes('<li>two</li>') && text.includes('<p>deep</p>mixed block'), text);
}));

add('save flush: the same block typed again in the redrawn page is refused with a note', (b, ok) => html(b, ok, async fx => {
  await htmlPage(b);
  await until(() => b.eval(() => [...document.querySelectorAll('button.ptab')].some(t => t.textContent.includes('a.css'))));
  await clickEnd(b, await frameRect(b, 'h1')); await b.type(' HEAD'); await tabThenType(b, 'h1', ' MORE');
  ok('the note is shown', await until(() => b.eval(() => document.body.innerText.includes('redrawn under your edit'))));
  await save(b);
  await onDisk(ok, fx, 'Hello HEAD', 'p.html');
}));

add('save flush: the note about a refused edit stays when another edit follows it', (b, ok) => html(b, ok, async fx => {
  await htmlPage(b);
  await until(() => b.eval(() => [...document.querySelectorAll('button.ptab')].some(t => t.textContent.includes('a.css'))));
  await clickEnd(b, await frameRect(b, 'h1')); await b.type(' HEAD'); await tabThenType(b, 'h1', ' MORE');
  await clickEnd(b, await frameRect(b, 'li')); await b.type(' ITEM');
  ok('the other edit arrives', await until(() => fx.text().includes('one ITEM')), fx.lines());
  await sleep(200);
  ok('the note is still shown', await b.eval(() => document.body.innerText.includes('redrawn under your edit')));
}));

add('save flush: the block handle hides when nvim adds an element above its block', (b, ok) => html(b, ok, async fx => {
  await htmlPage(b);
  await hover(b, await frameRect(b, 'p', 2));
  ok('the handle is shown', await until(() => b.eval(() => !document.querySelector('#fhnd').hidden)));
  fx.ex("call append(search('<body', 'w'), '<h2>new</h2>')");
  await until(() => b.eval(() => !!document.querySelector('#file iframe').contentDocument?.querySelector('h2')));
  await settled(b);
  await b.eval(() => document.querySelector('#fhnd > button').click()); await settled(b);
  await b.eval(() => { const h = document.querySelector('#fhnd'); if (!h.hidden && !h.querySelector('.menu').hidden) [...h.querySelectorAll('.menu button')].find(x => x.textContent === 'Delete')?.click(); });
  await settled(b);
  const text = fx.text();
  ok('no other block is deleted', text.includes('<p>deep</p>') && text.includes('the link'), fx.lines());
}));

// Click into the middle of a source pane right after a page edit: the edit lands above the caret and moves the text.
const caretAfter = (b, sel, word) => b.eval((s, w) => { const t = document.querySelector(s); t.focus(); const at = t.value.indexOf(w) + w.length; t.setSelectionRange(at, at); }, sel, word);

add('save flush: a click into the markdown source right after a page edit keeps the caret', (b, ok) => md(b, ok, async fx => {
  await sourcePanel(b);
  await para(b); await b.type(' PAGE'); await caretAfter(b, '#msrc textarea', 'third'); await settled(b);
  await b.type('XX'); await save(b);
  await onDisk(ok, fx, 'thirdXX paragraph');
  ok('the paragraph edit is still there', fx.disk('doc.md').includes('plain words here PAGE'), fx.disk('doc.md'));
}, DOC));

add('save flush: a click into the HTML source right after a preview edit keeps the caret', (b, ok) => html(b, ok, async fx => {
  await htmlPage(b);
  await clickEnd(b, await frameRect(b, 'h1')); await b.type(' HEAD'); await caretAfter(b, '#file textarea', 'deep'); await settled(b);
  await b.type('XX'); await save(b);
  await onDisk(ok, fx, '<p>deepXX</p>', 'p.html');
  ok('the preview edit is still there', fx.disk('p.html').includes('Hello HEAD'), fx.disk('p.html'));
}));

add('save flush: the second of two frontmatter fields with one key', (b, ok) => md(b, ok, async fx => {
  await b.eval(() => { const i = document.querySelectorAll('.mb-fm input')[1]; i.value = 'Two X'; i.dispatchEvent(new Event('input', { bubbles: true })); });
  await save(b);
  await onDisk(ok, fx, 'title: One\ntitle: Two X\n');
}, { 'doc.md': '---\ntitle: One\ntitle: Two\n---\n\nbody\n' }));
