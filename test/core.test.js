const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const markdownit = require('../vendor/markdown-it.min.js');
const emoji = require('../vendor/markdown-it-emoji.min.js');
const footnote = require('../vendor/markdown-it-footnote.min.js');
const deflist = require('../vendor/markdown-it-deflist.min.js');
const katex = require('../vendor/katex/katex.min.js');
const C = require('../web/core.js');

function setup(src) {
  const lines = src.split('\n');
  const md = markdownit({ html: true });
  C.install(md, { emoji: emoji.full || emoji, katex, footnote, deflist });
  const fm = C.frontmatterEnd(lines);
  const html = md.render(lines.map((l, i) => (i < fm ? '' : l)).join('\n'));
  const dom = new JSDOM(`<body><div id="r">${html}</div></body>`);
  const root = dom.window.document.getElementById('r');
  C.taskify(dom.window.document, root);
  const blocks = [...root.querySelectorAll('[data-s]')]
    .map(el => ({ el, k: C.kind(el, lines) }))
    .filter(b => b.k);
  return { lines, root, blocks, doc: dom.window.document };
}

// Canonical-style sources must survive an unedited round trip byte for byte.
const CANON = {
  'heading': '# Title\n\n## Second **bold**',
  'paragraph with emphasis': 'Some *emph* and **bold** and `code` and [link](http://x.io "t").',
  'soft wrapped paragraph': 'first line\nsecond line\nthird line',
  'hard break': 'one  \ntwo',
  'tight list': '- one\n- two\n- three',
  'ordered list': '1. one\n2. two',
  'task list': '- [x] done\n- [ ] todo',
  'nested list': '- a\n  - b\n  - c\n- d',
  'loose list': '- first\n\n  second para\n\n- next',
  'blockquote': '> quoted *text*\n> second line',
  'quoted list': '> - a\n> - b',
  'emoji': 'Done :white_check_mark: ok',
  'inline math': 'Euler $e^{i\\pi}+1=0$ here',
  'inline html': 'Press <kbd>Ctrl</kbd> now',
  'image': '![alt](pic.png)',
  'table': '| a   | b   |\n| --- | --- |\n| 1   | 2   |',
  'aligned table': '| a   | b   | c   |\n| :-- | :-: | --: |\n| 1   | 2   | 3   |',
  'frontmatter': '---\ntitle: x\n---\n# After',
};

for (const [name, src] of Object.entries(CANON)) {
  test('round trip: ' + name, () => {
    const { lines, blocks } = setup(src);
    assert.ok(blocks.length > 0, 'has editable blocks');
    for (const { el, k } of blocks) {
      const [s, e] = C.ownSpan(el, lines);
      assert.deepEqual(C.build(el, lines, k), lines.slice(s, e), `${k} @${s}`);
    }
  });
}

test('inline footnotes and definitions stay read-only; footnote bodies and definition lists too', () => {
  for (const src of ['inline^[note] here', 'Term\n:   Definition']) {
    assert.equal(setup(src).blocks.filter(b => b.k === 'p').length, 0, src);
  }
  const fn = setup('text[^1]\n\n[^1]: the note');
  assert.deepEqual(fn.blocks.map(b => b.k), ['p']);
});

test('setext headings keep their underline; indented code edits as raw source', () => {
  const h = setup('Title\n=====\n\nafter');
  const b = h.blocks.find(x => x.k === 'hs');
  assert.ok(b);
  b.el.textContent = 'New';
  assert.deepEqual(C.build(b.el, h.lines, 'hs'), ['New', '=====']);
  const c = setup('    a\n\n    b');
  const old = c.lines;
  assert.equal(C.rawBody(old), 'a\n\nb');
  assert.deepEqual(C.buildRaw(old, 'x\n\ny'), ['    x', '', '    y']);
});

test('reference links, autolinks, reference images and footnote refs round trip untouched', () => {
  for (const src of ['see [a][ref] and [ref] ok\n\n[ref]: http://x', 'go <https://x.io/a?b=1> now', '![img][r] here\n\n[r]: p.png', 'text[^1] more\n\n[^1]: n']) {
    const { lines, blocks } = setup(src);
    const p = blocks.find(b => b.k === 'p');
    assert.ok(p, src);
    assert.deepEqual(C.build(p.el, lines, 'p'), lines.slice(...C.ownSpan(p.el, lines)), src);
  }
});

test('editing a paragraph keeps soft wraps and rewrites changed text', () => {
  const { lines, blocks } = setup('first line\nsecond line');
  const { el, k } = blocks[0];
  el.firstChild.nodeValue = 'first line\nsecond CHANGED';
  assert.deepEqual(C.build(el, lines, k), ['first line', 'second CHANGED']);
});

test('editing keeps the list marker, indent and checkbox', () => {
  const { lines, blocks, doc } = setup('- a\n  - [ ] deep');
  const li = blocks.find(b => b.el.textContent.trim() === 'deep');
  li.el.lastChild.nodeValue = ' deeper';
  assert.deepEqual(C.build(li.el, lines, li.k), ['  - [ ] deeper']);
  li.el.querySelector('input').checked = true;
  assert.deepEqual(C.build(li.el, lines, li.k), ['  - [x] deeper']);
});

test('editing inside a blockquote keeps the > prefix on every line', () => {
  const { lines, blocks } = setup('> one\n> two');
  const { el, k } = blocks[0];
  el.firstChild.nodeValue = 'one\nTWO';
  assert.deepEqual(C.build(el, lines, k), ['> one', '> TWO']);
});

test('editing a heading keeps its level marker', () => {
  const { lines, blocks } = setup('### Old');
  blocks[0].el.textContent = 'New title';
  assert.deepEqual(C.build(blocks[0].el, lines, 'h'), ['### New title']);
});

test('table cell edits re-pad, keep alignment, escape pipes', () => {
  const { lines, blocks } = setup('| a | b |\n| :-: | --: |\n| 1 | 2 |');
  const { el, k } = blocks[0];
  el.rows[1].cells[0].textContent = 'long | cell';
  assert.deepEqual(C.build(el, lines, k), [
    '| a            | b   |',
    '| :----------: | --: |',
    '| long \\| cell | 2   |',
  ]);
});

test('markdown specials typed as text are escaped, snake_case is not', () => {
  const { lines, blocks } = setup('plain');
  blocks[0].el.textContent = '2 * 3 and snake_case and `x` and _lead';
  assert.deepEqual(C.build(blocks[0].el, lines, 'p'), ['2 \\* 3 and snake_case and \\`x\\` and \\_lead']);
});

test('browser formatting tags become markdown', () => {
  const { lines, blocks } = setup('plain');
  blocks[0].el.innerHTML = 'a <b>bold</b> <i>it</i> <s>gone</s> <a href="u">l</a><br>b';
  assert.deepEqual(C.build(blocks[0].el, lines, 'p'), ['a **bold** *it* ~~gone~~ [l](u)  ', 'b']);
});

test('emptying a block writes nothing', () => {
  const { lines, blocks } = setup('text');
  blocks[0].el.textContent = '   ';
  assert.equal(C.build(blocks[0].el, lines, 'p'), null);
});

test('adding and removing table rows and columns keeps alignment in step', () => {
  const { lines, blocks } = setup('| a | b | c |\n| :-- | :-: | --: |\n| 1 | 2 | 3 |');
  const { el } = blocks[0];
  C.tableAlign(el, lines.slice(0, 3)); // read once from the source
  C.tableOps.delCol(el, 1);
  assert.deepEqual(C.build(el, lines, 'table'), ['| a   | c   |', '| :-- | --: |', '| 1   | 3   |']);
  C.tableOps.addCol(el, 0);
  el.rows[0].cells[1].textContent = 'new';
  assert.deepEqual(C.build(el, lines, 'table'), ['| a   | new | c   |', '| :-- | --- | --: |', '| 1   |     | 3   |']);
  const cell = C.tableOps.addRow(el, 1);
  cell.textContent = 'x';
  assert.deepEqual(C.build(el, lines, 'table').slice(3), ['| x   |     |     |']);
  assert.equal(C.tableOps.delRow(el, 0), null, 'header row stays');
  C.tableOps.delRow(el, 2);
  assert.equal(el.rows.length, 2);
});

test('a table can lose its only body row and keeps its last column', () => {
  const { lines, blocks } = setup('| a |\n| - |\n| 1 |');
  const { el } = blocks[0];
  assert.equal(C.tableOps.delCol(el, 0), null);
  C.tableOps.delRow(el, 1);
  assert.deepEqual(C.build(el, lines, 'table'), ['| a   |', '| --- |']);
});

function el0(src, sel) {
  const r = setup(src);
  return { ...r, el: r.root.querySelector(sel) };
}

test('fenced code and mermaid are editable raw blocks, display math too', () => {
  const { lines, blocks } = setup('```js\nlet a = 1\n```\n\n```mermaid\ngraph TD; A-->B\n```\n\n$$\nx^2\n$$');
  assert.deepEqual(blocks.map(b => b.k), ['fence', 'fence', 'math']);
  const old = lines.slice(0, 3);
  assert.equal(C.rawBody(old), 'let a = 1');
  assert.deepEqual(C.buildRaw(old, 'let b = 2\nlet c'), ['```js', 'let b = 2', 'let c', '```']);
  assert.deepEqual(C.buildRaw(old, ''), ['```js', '```']);
});

test('fences inside lists and quotes keep their prefix; unclosed fences stay read-only', () => {
  const q = setup('> ```\n> a\n> ```');
  const f = q.blocks.find(b => b.k === 'fence');
  assert.ok(f);
  assert.deepEqual(C.buildRaw(q.lines, 'b'), ['> ```', '> b', '> ```']);
  assert.equal(setup('```\nopen forever').blocks.length, 0);
  assert.deepEqual(setup('    indented\n').blocks.map(b => b.k), ['icode']);
});

test('convert paragraph to heading, list, and back out of a list', () => {
  let r = el0('plain text', 'p');
  assert.deepEqual(C.convertBlock(r.el, r.lines, 'p', 'h3'), { s: 0, e: 1, lines: ['### plain text'] });
  assert.deepEqual(C.convertBlock(r.el, r.lines, 'p', 'task').lines, ['- [ ] plain text']);
  r = el0('intro\n\n- a\n- b\n- c', 'li:nth-child(2)');
  const out = C.convertBlock(r.el, r.lines, 'li', 'p');
  assert.deepEqual(out, { s: 3, e: 4, lines: ['', 'b', ''] });
  assert.deepEqual(C.convertBlock(setup('> quoted').root.querySelector('p'), ['> quoted'], 'p', 'h2').lines, ['> ## quoted']);
});

test('converting a list item converts the whole list, keeping nesting', () => {
  let r = el0('- a\n- b\n  - c\n- d', 'li');
  assert.deepEqual(C.convertBlock(r.el, r.lines, 'li', 'ol'), { s: 0, e: 4, lines: ['1. a', '2. b', '   - c', '3. d'] });
  r = el0('1. a\n2. b', 'li');
  assert.deepEqual(C.convertBlock(r.el, r.lines, 'li', 'task').lines, ['- [ ] a', '- [ ] b']);
  r = el0('> - a\n> - b', 'li');
  assert.deepEqual(C.convertBlock(r.el, r.lines, 'li', 'ol').lines, ['> 1. a', '> 2. b']);
  r = el0('- a\n  - b\n  - c', 'li li');
  assert.deepEqual(C.convertBlock(r.el, r.lines, 'li', 'ol').lines, ['  1. b', '  2. c']);
});

test('indent and outdent list items', () => {
  let r = el0('- a\n- b\n  - c', 'li:nth-child(2)');
  assert.equal(C.indentItem(el0('- a\n- b', 'li').el, ['- a', '- b'], 1), null, 'first item has nothing above');
  r = el0('- a\n- b', 'li:nth-child(2)');
  assert.deepEqual(C.indentItem(r.el, r.lines, 1), { s: 1, e: 2, lines: ['  - b'] });
  r = el0('1. a\n2. b', 'li:nth-child(2)');
  assert.deepEqual(C.indentItem(r.el, r.lines, 1).lines, ['   2. b']);
  r = el0('- a\n  - [ ] b\n  - c', 'li li:nth-child(1)');
  assert.deepEqual(C.indentItem(r.el, r.lines, -1).lines, ['- [ ] b']);
  assert.equal(C.indentItem(el0('- a', 'li').el, ['- a'], -1), null);
  assert.equal(C.shiftPrefix(['- a', '  - b'], 2, '  - ', -1), '- ');
  assert.equal(C.shiftPrefix(['- a'], 1, '- ', -1), null);
  assert.equal(C.shiftPrefix(['1. a'], 1, '1. ', 1), '   1. ');
});

test('items with nested lists are editable: own text only', () => {
  const { root, lines, blocks } = setup('- a\n  - b\n  - c\n- d');
  const a = root.querySelector('li');
  assert.equal(C.kind(a, lines), 'li');
  assert.deepEqual(C.ownSpan(a, lines), [0, 1]);
  a.firstChild.nodeValue = 'a edited';
  assert.deepEqual(C.build(a, lines, 'li'), ['- a edited']);
  assert.equal(blocks.length, 4);
  assert.equal(C.convertBlock(a, lines, 'li', 'p'), null, 'would orphan children');
  assert.equal(C.convertBlock(a, lines, 'li', 'ol').lines.join('|'), '1. a|   - b|   - c|2. d');
});

test('swap and delete blocks keep spacing', () => {
  const lines = ['# A', '', 'para', '', '- x'];
  assert.deepEqual(C.swapBlocks(lines, [4, 5], [2, 3]).lines, ['- x', '', 'para']);
  assert.deepEqual(C.swapBlocks(lines, [2, 3], [0, 1]), { s: 0, e: 3, old: ['# A', '', 'para'], lines: ['para', '', '# A'] });
  assert.deepEqual(C.deleteBlock(lines, [2, 3]), { s: 2, e: 4, old: ['para', ''], lines: [] });
  assert.deepEqual(C.deleteBlock(lines, [4, 5]), { s: 3, e: 5, old: ['', '- x'], lines: [] });
});

test('frontmatter fields: flat scalars editable, lists and blocks read-only', () => {
  const f = C.frontmatterFields(['---', 'title: Hello', 'tags:', '  - a', 'draft: true', 'desc: |', '  long', '---', '# x']);
  assert.deepEqual(f.map(x => [x.key, x.editable]), [['title', true], ['tags', false], [null, false], ['draft', true], ['desc', false], [null, false]]);
});

test('frontmatter values YAML would misread are quoted, the rest are left as typed', () => {
  for (const v of ['One', 'a:b', 'C#', '2020-01-01 10:00', '"One: x"', "'it''s: x'", '-5', '[a, b]', '']) assert.equal(C.yamlScalar(v), v);
  for (const v of ['One: x # y', 'ends:', '# no', '- item', '*star', '"open', '[Draft] x', '@me']) assert.equal(C.yamlScalar(v), JSON.stringify(v));
  assert.equal(C.yamlScalar('false # wip', 'true # wip'), 'false # wip', 'a comment the line had stays a comment');
  assert.equal(C.yamlScalar('a: b # wip', 'true # wip'), '"a: b" # wip');
  assert.equal(C.yamlScalar('true # done', 'true # wip'), 'true # done', 'an edited comment stays a comment');
  assert.equal(C.yamlScalar('"a # b"', '"x" # wip'), '"a # b"', 'a # inside quotes is not a comment');
  for (const v of [' @me', ' [', 'a:\tb', 'a\t#b', '[a}', '{a]']) assert.equal(C.yamlScalar(v), JSON.stringify(v));
});

test('block ranges exist on lists, quotes, rules and fences', () => {
  const { root } = setup('> q\n\n- a\n\n---\n\n```\nc\n```');
  for (const sel of ['blockquote', 'ul', 'hr', 'pre']) assert.ok(root.querySelector(sel).dataset.s !== undefined, sel);
});

test('findBlock re-locates an edited block after nvim moved it', () => {
  const ls = ['x', '# T', '', 'para', '', 'para', 'z'];
  assert.equal(C.findBlock(ls, ['para'], 5), 5);
  assert.equal(C.findBlock(ls, ['para'], 2), 3, 'nearest of several');
  assert.equal(C.findBlock(ls, ['# T', ''], 0), 1);
  assert.equal(C.findBlock(ls, ['gone'], 0), -1);
});

test('loose lists: paragraphs edit, and the first one nests or converts its item', () => {
  const { lines, blocks } = setup('- a\n\n  more\n\n- b\n\n  more b');
  const p = blocks.find(b => b.k === 'p' && b.el.textContent === 'b').el;
  const li = C.looseItem(p);
  assert.ok(li);
  assert.deepEqual(C.indentItem(li, lines, 1).lines, ['  - b', '', '    more b']);
  assert.equal(C.convertBlock(p, lines, 'p', 'ol').lines[4], '2. b');
  assert.equal(C.looseItem(blocks.find(b => b.el.textContent === 'more').el), null);
});

test('html source map: ranges, implied tags, comments, raw text', () => {
  const src = '<!-- <p>no</p> -->\n<style>p::after{content:"</p>"}</style>\n<p class="a>b">one <b>two</b></p>\n<ul><li>x<li>y</ul>\n<br><img src=x>';
  const { els, aug } = C.scanHtml(src);
  const p = els.find(e => e.tag === 'p');
  assert.equal(src.slice(p.openEnd, p.closeS), 'one <b>two</b>');
  assert.equal(els.filter(e => e.tag === 'p').length, 1, 'comment is skipped');
  const lis = els.filter(e => e.tag === 'li');
  assert.ok(lis.every(l => l.closeS === undefined), 'implied end tags give no range');
  assert.equal(els.find(e => e.tag === 'style').closeS > 0, true);
  assert.equal(aug.replace(/ data-mb="\d+"/g, ''), src, 'augmenting only adds attributes');
  assert.equal((aug.match(/data-mb=/g) || []).length, els.length);
});

test('html editing: only text with inline markup is editable; edits change only that element', () => {
  const src = '<div>\n<h1>Title</h1>\n<p>Hello <b>there</b></p>\n<div><p>deep</p>block</div>\n<ul><li>one</li></ul>\n</div>';
  const { els, aug } = C.scanHtml(src);
  const dom = new JSDOM(aug).window.document;
  const ok = [...dom.querySelectorAll('[data-mb]')].filter(e => C.htmlEditable(e, els)).map(e => e.localName);
  assert.deepEqual(ok, ['h1', 'p', 'p', 'li']);
  const h1 = dom.querySelector('h1');
  h1.textContent = 'New & <title>';
  const info = els[+h1.dataset.mb];
  const inner = C.htmlInner(h1, src.slice(info.openEnd, info.closeS));
  assert.equal(inner, 'New &amp; &lt;title&gt;');
  const ns = C.spliceInner(src, info, inner);
  assert.equal(ns, src.replace('Title', 'New &amp; &lt;title&gt;'));
  const d = C.diffLines(src.split('\n'), ns.split('\n'));
  assert.deepEqual([d.s, d.e], [1, 2]);
  assert.equal(C.diffLines(['a'], ['a']), null);
  assert.equal(C.lineOf(src, src.indexOf('<p>')), 2);
});

test('indented code inside a list item edits with the item\'s indent; in a quote it stays read-only', () => {
  const { lines, blocks } = setup('- item\n\n      code a\n      code b');
  const b = blocks.find(x => x.k === 'icode');
  assert.ok(b, 'nested indented code is editable');
  const base = C.indentBase(b.el, lines), [s, e] = C.span(b.el, lines), old = lines.slice(s, e);
  assert.equal(base, 2);
  assert.equal(C.rawBody(old, base), 'code a\ncode b');
  assert.deepEqual(C.buildRaw(old, 'x\n  y', base), ['      x', '        y']);
  assert.equal(setup('> a\n>\n>     code').blocks.filter(x => x.k === 'icode').length, 0);
});

test('html attributes: set, add and remove keep everything else', () => {
  const src = '<p>x</p><a title=" href=no" href=\'a&b\' class=k>go</a><img src="a.png" />';
  const { els } = C.scanHtml(src);
  const a = els.find(e => e.tag === 'a'), img = els.find(e => e.tag === 'img');
  assert.equal(C.setAttr(src, a, 'href', 'x"y&z'), src.replace("href='a&b'", 'href="x&quot;y&amp;z"'));
  assert.equal(C.setAttr(src, a, 'target', '_blank'), src.replace('class=k>', 'class=k target="_blank">'));
  assert.equal(C.setAttr(src, a, 'class', null), src.replace(' class=k', ''));
  assert.equal(C.setAttr(src, img, 'alt', 'A'), src.replace('src="a.png" />', 'src="a.png" alt="A" />'));
  assert.equal(img.e, img.openEnd, 'void elements have an end');
});

test('html blocks: insert after with indent, remove whole lines, swap, blank row', () => {
  const src = '<ul>\n  <li>a</li>\n  <li>b</li>\n</ul>';
  const { els } = C.scanHtml(src);
  const [a, b] = els.filter(e => e.tag === 'li');
  const ins = C.insertAfter(src, a.e, '<li></li>', a.s);
  assert.equal(ins.src, '<ul>\n  <li>a</li>\n  <li></li>\n  <li>b</li>\n</ul>');
  assert.equal(ins.src.slice(ins.at, ins.at + 9), '<li></li>');
  assert.equal(C.removeRange(src, a.s, a.e), '<ul>\n  <li>b</li>\n</ul>');
  assert.equal(C.swapRanges(src, a, b), '<ul>\n  <li>b</li>\n  <li>a</li>\n</ul>');
  assert.equal(C.blankRow('<tr><th class="c">A <b>x</b></th><td>2</td></tr>'), '<tr><th class="c"></th><td></td></tr>');
});

test('html tables: add and delete a column in every row, refuse merged cells', () => {
  const src = '<table>\n<tr><th>a</th><th>b</th></tr>\n<tr><td>1</td><td>2</td></tr>\n</table>';
  const { els } = C.scanHtml(src);
  const ti = els.findIndex(e => e.tag === 'table');
  assert.equal(C.tableColumn(src, els, ti, 0, 'add'), '<table>\n<tr><th>a</th><th></th><th>b</th></tr>\n<tr><td>1</td><td></td><td>2</td></tr>\n</table>');
  assert.equal(C.tableColumn(src, els, ti, 1, 'del'), '<table>\n<tr><th>a</th></tr>\n<tr><td>1</td></tr>\n</table>');
  const m = '<table><tr><td colspan=2>x</td></tr></table>', me = C.scanHtml(m).els;
  assert.equal(C.tableColumn(m, me, 0, 0, 'add'), null);
});

test('empty table cells and list items are editable hosts', () => {
  const { els, aug } = C.scanHtml('<table><tr><td></td><td>x</td></tr></table><ul><li></li></ul><p></p>');
  const dom = new JSDOM(aug).window.document;
  const ok = [...dom.querySelectorAll('[data-mb]')].filter(e => C.htmlEditable(e, els)).map(e => e.localName);
  assert.deepEqual(ok, ['td', 'td', 'li']);
});

test('every older Font Awesome name points at an icon we ship', () => {
  const load = n => require('../vendor/icons/' + n + '.json');
  const have = new Set(['fa6-brands', 'fa6-regular', 'fa-solid', 'fa6-solid'].flatMap(s => Object.keys(load(s).icons)));
  assert.deepEqual(Object.values(load('fa-names')).filter(n => !have.has(n)), []);
});

test('a <meta http-equiv> in a paragraph is defused and written back unchanged', () => {
  const src = 'a <meta http-equiv="refresh" content="0;url=https://x.test/"> <kbd><meta http-equiv="refresh"></kbd> b';
  const { lines, root, blocks } = setup(src);
  C.defuse(root);
  assert.equal(root.querySelectorAll('meta[http-equiv="refresh"]').length, 0);
  const [{ el, k }] = blocks;
  assert.deepEqual(C.build(el, lines, k), lines);
});

test('frames in a document are boxed, and written back as they were', () => {
  const src = 'a <iframe title="t" sandbox="allow-popups" inert="" srcdoc="<template shadowrootmode=&quot;closed&quot;><iframe></iframe></template>"></iframe> <span><iframe src="x.svg"></iframe></span> b';
  const { lines, root, blocks, doc } = setup(src);
  const [{ el, k }] = blocks, before = C.build(el, lines, k);
  C.box(root, new doc.defaultView.DOMParser());
  const [f, g] = root.querySelectorAll('iframe');
  for (const x of [f, g]) assert.deepEqual([x.getAttribute('sandbox'), x.hasAttribute('inert')], ['allow-same-origin', true]);
  assert.match(f.getAttribute('srcdoc'), /shadowrootmode="open".*<iframe sandbox="allow-same-origin" inert=""/);
  g.removeAttribute('inert'); // as the guard does
  assert.deepEqual(C.build(el, lines, k), before);
});

test('a <template> in a paragraph is written back as it was, and one in an SVG does not throw', () => {
  for (const html of ['<template shadowrootmode="closed"><b>x</b></template>', '<svg><template><g></g></template></svg>']) {
    const { lines, root, blocks, doc } = setup(`a ${html} b`);
    const [{ el, k }] = blocks;
    C.box(root, new doc.defaultView.DOMParser());
    assert.deepEqual(C.build(el, lines, k), lines);
  }
});

test('"do not ask again" matches sites and folders on real boundaries only', () => {
  const site = C.trustScope('web', 'https://example.com/a').entry, dir = C.trustScope('local', '/a/b/x.md').entry;
  assert.deepEqual([site, dir], ['site:https://example.com', 'dir:/a/b/']);
  for (const url of ['https://example.com/other?q=1']) assert.ok(C.trusted([site], 'web', url), url);
  for (const url of ['http://example.com/', 'https://example.com:8443/', 'https://example.com.evil.test/', 'https://evilexample.com/',
    'https://sub.example.com/', 'https://example.co/', new URL('https://example.com@evil.test/').href, new URL('https://ex\u0430mple.com/').href]) {
    assert.ok(!C.trusted([site], 'web', url), url);
  }
  for (const path of ['/a/b/y.md', '/a/b/c/d.md']) assert.ok(C.trusted([dir], 'local', path), path);
  for (const path of ['/a/bc/y.md', '/a/b', '/a/x.md', '/z/a/b/y.md']) assert.ok(!C.trusted([dir], 'local', path), path);
  assert.ok(!C.trusted(['local:/a/b/x.md'], 'local', '/a/b/x.md2'));
  assert.ok(!C.trusted(['web:https://example.com/a'], 'web', 'https://example.com/a?b'));
  assert.ok(!C.trusted(['dir:/a/b', 'web', 'local', 'dir:', null], 'local', '/a/bc'), 'unknown or malformed entries ask');
  assert.equal(C.trustScope('web', 'mailto:a@example.com'), null);
  assert.ok(C.trusted(['all'], 'web', 'https://anything.test/') && C.trusted(['all'], 'local', '/etc/hosts'));
});

test('a srcdoc is boxed as the browser reads it: in standards mode', () => {
  const { root, doc } = setup('x <iframe></iframe> y');
  const f = root.querySelector('iframe'), parser = new doc.defaultView.DOMParser();
  f.setAttribute('srcdoc', '<math><mtext><p><table></table><mglyph><style></math><div><template shadowrootmode=closed>x</template></div></style></mglyph></p></mtext></math>');
  C.box(root, parser);
  const seen = parser.parseFromString('<!DOCTYPE html>' + f.getAttribute('srcdoc'), 'text/html');
  assert.equal(seen.querySelectorAll('template[shadowrootmode=closed]').length, 0);
});

test('a srcdoc with many leading newlines in a <pre> is still shown', () => {
  const { root, doc } = setup('x <iframe></iframe> y');
  const f = root.querySelector('iframe');
  f.setAttribute('srcdoc', `<pre>${'\n'.repeat(9)}x</pre><iframe></iframe>`);
  C.box(root, new doc.defaultView.DOMParser());
  assert.match(f.getAttribute('srcdoc'), /<pre>x<\/pre>/);
});
