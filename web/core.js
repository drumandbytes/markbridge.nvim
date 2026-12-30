// Markdown <-> DOM logic with no network or UI, so it runs in node (jsdom) for tests.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MBCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // Leading `> ` quotes, indent and one list marker of a source line.
  const PREFIX = /^(?:[ \t]*>[ \t]?)*[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?/;
  const ITEM = /^(?:[ \t]*>[ \t]?)*[ \t]*(?:[-*+]|\d+[.)])[ \t]+/;
  const HEAD = /^ {0,3}#{1,6}(?:[ \t]+|$)/;
  const BLOCKY = /^(UL|OL|P|PRE|BLOCKQUOTE|TABLE|DIV|H[1-6]|HR)$/;
  // Inline footnotes and link definitions can't be rebuilt from the page.
  const UNSAFE = /\^\[|^\s{0,3}\[[^\]]+\]:/m;
  const INDENT = /^(?: {4}|\t)/;
  const SETEXT = /^ {0,3}(?:=+|-+)[ \t]*$/;

  // Line prefix for continuation lines: the same indent, marker replaced by spaces.
  const contPrefix = p => p.replace(/(?:[-*+]|\d+[.)])(?=[ \t])/, m => ' '.repeat(m.length));

  function frontmatterEnd(lines) {
    if (lines[0] !== '---') return 0;
    for (let i = 1; i < lines.length; i++) if (lines[i] === '---' || lines[i] === '...') return i + 1;
    return 0;
  }

  // markdown-it plugin: source line ranges on editable blocks, math and emoji that
  // keep their source (data-m / data-e) so editing a block writes them back unchanged.
  function install(md, deps) {
    const mark = (tokens, i, opts, env, self) => {
      const t = tokens[i];
      if (t.map) {
        t.attrSet('data-s', t.map[0]);
        t.attrSet('data-e', t.map[1]);
        t.attrSet('data-l', t.level);
      }
      return self.renderToken(tokens, i, opts, env, self);
    };
    for (const r of ['paragraph_open', 'heading_open', 'list_item_open', 'table_open', 'blockquote_open', 'bullet_list_open', 'ordered_list_open']) {
      md.renderer.rules[r] = mark;
    }
    // Self-contained blocks render their own HTML; add the same attributes to its first tag.
    const tag = (rule, re) => {
      const base = md.renderer.rules[rule] || ((t, i, o, e, self) => self.renderToken(t, i, o));
      md.renderer.rules[rule] = (t, i, o, e, self) => {
        const html = base(t, i, o, e, self), m = t[i].map;
        return m ? html.replace(re, `$& data-s="${m[0]}" data-e="${m[1]}" data-l="${t[i].level}"`) : html;
      };
    };
    tag('fence', /^<pre/);
    tag('code_block', /^<pre/);
    // HTML blocks render inside a script-less iframe: the page's own origin never sees their markup.
    md.renderer.rules.html_block = (t, i) => {
      const m = t[i].map;
      return m ? `<div data-raw="html" data-s="${m[0]}" data-e="${m[1]}" data-l="${t[i].level}"><iframe sandbox="allow-same-origin" data-src="${md.utils.escapeHtml(t[i].content)}"></iframe></div>\n` : '';
    };
    tag('hr', /^<hr/);

    // Reference links, autolinks and reference images keep their source (data-m), like math: the
    // page shows them, editing the text around them writes the source back unchanged.
    const keepSource = (name, tokenType, isInline) => {
      const orig = md.inline.ruler.__rules__.find(r => r.name === name).fn;
      md.inline.ruler.at(name, (state, silent) => {
        const start = state.pos, n0 = state.tokens.length;
        const ok = orig(state, silent);
        const t = ok && !silent && state.tokens.slice(n0).find(x => x.type === tokenType); // pending text is flushed first
        if (t) {
          const src = state.src.slice(start, state.pos);
          if (!isInline(src)) t.meta = Object.assign(t.meta || {}, { src });
        }
        return ok;
      });
    };
    keepSource('link', 'link_open', src => /^\[[\s\S]*\]\([\s\S]*\)$/.test(src));
    keepSource('autolink', 'link_open', () => false);
    keepSource('image', 'image', src => /^!\[[\s\S]*\]\([\s\S]*\)$/.test(src));
    const esc0 = md.utils.escapeHtml;
    const baseLink = md.renderer.rules.link_open || ((t, i, o, e, self) => self.renderToken(t, i, o));
    md.renderer.rules.link_open = (t, i, o, e, self) => {
      if (t[i].meta && t[i].meta.src) { t[i].attrSet('data-m', t[i].meta.src); t[i].attrSet('contenteditable', 'false'); }
      return baseLink(t, i, o, e, self);
    };
    const baseImg = md.renderer.rules.image;
    md.renderer.rules.image = (t, i, o, e, self) => {
      const h = baseImg(t, i, o, e, self);
      return t[i].meta && t[i].meta.src ? h.replace(/^<img/, `<img data-m="${esc0(t[i].meta.src)}"`) : h;
    };
    if (deps.footnote) {
      md.use(deps.footnote);
      const base = md.renderer.rules.footnote_ref;
      md.renderer.rules.footnote_ref = (t, i, o, e, self) => {
        const h = base(t, i, o, e, self), label = t[i].meta && t[i].meta.label;
        return label ? h.replace(/^<sup/, `<sup contenteditable="false" data-m="${esc0('[^' + label + ']')}"`) : h;
      };
    }
    if (deps.deflist) md.use(deps.deflist);

    if (deps.emoji) {
      md.use(deps.emoji);
      md.renderer.rules.emoji = (t, i) => `<span contenteditable="false" data-e=":${t[i].markup}:">${t[i].content}</span>`;
    }
    if (deps.katex) installMath(md, deps.katex);
  }

  function installMath(md, katex) {
    const esc = md.utils.escapeHtml;
    const render = (tex, display) => {
      try { return katex.renderToString(tex, { displayMode: display, throwOnError: false }); }
      catch { return esc(tex); }
    };
    md.inline.ruler.after('escape', 'mb_math', (state, silent) => {
      const src = state.src;
      let pos = state.pos;
      if (src.charCodeAt(pos) !== 0x24 || src.charCodeAt(pos + 1) === 0x24) return false;
      if (/\s/.test(src[pos + 1] || ' ')) return false;
      let end = pos + 1;
      for (;;) {
        end = src.indexOf('$', end);
        if (end < 0) return false;
        if (src[end - 1] === '\\') { end++; continue; }
        break;
      }
      if (/\s/.test(src[end - 1]) || /\d/.test(src[end + 1] || '')) return false;
      if (!silent) {
        const t = state.push('mb_math', '', 0);
        t.content = src.slice(pos + 1, end);
        t.markup = src.slice(pos, end + 1);
      }
      state.pos = end + 1;
      return true;
    });
    md.renderer.rules.mb_math = (t, i) =>
      `<span contenteditable="false" data-m="${esc(t[i].markup)}">${render(t[i].content, false)}</span>`;

    md.block.ruler.before('fence', 'mb_math_block', (state, start, endLine, silent) => {
      const first = state.src.slice(state.bMarks[start] + state.tShift[start], state.eMarks[start]);
      if (first.trim() !== '$$') return false;
      let next = start + 1;
      while (next < endLine) {
        if (state.src.slice(state.bMarks[next] + state.tShift[next], state.eMarks[next]).trim() === '$$') break;
        next++;
      }
      if (next >= endLine) return false;
      if (silent) return true;
      const t = state.push('mb_math_block', '', 0);
      t.content = state.getLines(start + 1, next, state.tShift[start], false);
      t.map = [start, next + 1];
      state.line = next + 1;
      return true;
    }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
    md.renderer.rules.mb_math_block = (tokens, i) => {
      const t = tokens[i];
      return `<div data-raw="math" data-s="${t.map[0]}" data-e="${t.map[1]}" data-l="${t.level}">${render(t.content, true)}</div>\n`;
    };
  }

  // Trailing blank lines in markdown-it's range are not part of the block.
  function span(el, lines) {
    const s = +el.dataset.s;
    let e = +el.dataset.e;
    while (e > s + 1 && lines[e - 1].trim() === '') e--;
    return [s, e];
  }

  const NESTED = /^[UO]L$/;
  // A list item's own lines: everything before its first nested list.
  function ownSpan(el, lines) {
    const [s, e] = span(el, lines);
    if (el.tagName !== 'LI') return [s, e];
    const n = [...el.children].find(c => NESTED.test(c.tagName) && c.dataset.s !== undefined);
    if (!n) return [s, e];
    let oe = Math.max(s + 1, Math.min(e, +n.dataset.s));
    while (oe > s + 1 && lines[oe - 1].trim() === '') oe--;
    return [s, oe];
  }

  // Inline markdown of an item's own text, without its nested lists.
  function inlOwn(el) {
    if (!el.querySelector('ul, ol')) return inl(el, false);
    const c = el.cloneNode(true);
    for (const n of [...c.children]) if (NESTED.test(n.tagName)) n.remove();
    return inl(c, false);
  }

  function kind(el, lines) {
    if (el.dataset.s === undefined) return null;
    const [s, e] = ownSpan(el, lines);
    const old = lines.slice(s, e);
    if (el.closest('.footnotes, dl')) return null; // their lines carry `[^1]:` / `:` markers build() can't restore
    if (el.dataset.raw === 'html') return el.dataset.l === '0' ? 'html' : null;
    if (UNSAFE.test(old.join('\n'))) return null;
    const rest0 = (old[0] || '').replace(PREFIX, '');
    switch (el.tagName) {
      case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6':
        if (e - s === 1 && HEAD.test((old[0] || '').replace(/^(?:[ \t]*>[ \t]?)*/, ''))) return 'h';
        return /^H[12]$/.test(el.tagName) && el.dataset.l === '0' && SETEXT.test(old[old.length - 1]) && !HEAD.test(old[0]) ? 'hs' : null;
      case 'P': return /^\s*$/.test(rest0) && old.length === 1 ? null : 'p';
      case 'LI':
        return ITEM.test(old[0] || '') && [...el.children].every(c => !BLOCKY.test(c.tagName) || NESTED.test(c.tagName)) ? 'li' : null;
      case 'TABLE': return /^\s*\|?.*\|/.test(rest0) ? 'table' : null;
      case 'PRE': { if (rawParts(old)) return 'fence'; const b = indentBase(el, lines); return b >= 0 && isIndented(old, b) ? 'icode' : null; }
      case 'DIV': return el.dataset.raw === 'math' && rawParts(old) ? 'math' : null;
    }
    return null;
  }

  // Fenced code and $$ math: opening line, body, closing line. Null when it isn't a closed block.
  function rawParts(old) {
    if (old.length < 2) return null;
    const pfx = old[0].match(/^(?:[ \t]*>[ \t]?)*[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?/)[0];
    const head = old[0].slice(pfx.length), cont = contPrefix(pfx);
    const stripQuote = l => l.replace(/^(?:[ \t]*>[ \t]?)*/, '');
    let closeRe;
    if (/^(`{3,}|~{3,})/.test(head)) {
      const f = head.match(/^(`{3,}|~{3,})/)[1];
      closeRe = new RegExp('^\\s*' + (f[0] === '`' ? '`' : '~') + '{' + f.length + ',}\\s*$');
    } else if (head.trim() === '$$') closeRe = /^\s*\$\$\s*$/;
    else return null;
    const last = old[old.length - 1];
    if (!closeRe.test(stripQuote(last).slice(cont.length > 0 && stripQuote(last).startsWith(cont) ? cont.length : 0))) return null;
    const unpad = l => (l.startsWith(cont) ? l.slice(cont.length) : l);
    return { open: old[0], close: last, cont, body: old.slice(1, -1).map(unpad) };
  }

  // Columns before an indented code block's own 4 spaces: 0 at top level, the content offset of the list
  // item holding it, -1 when it sits in a quote or anything else we can't restore.
  function indentBase(el, lines) {
    if (el.dataset.l === '0') return 0;
    const li = el.parentElement;
    if (!li || li.tagName !== 'LI' || li.dataset.s === undefined) return -1;
    const m = (lines[+li.dataset.s] || '').match(/^( *)((?:[-*+]|\d+[.)])[ \t]+)/);
    return m ? m[1].length + m[2].length : -1;
  }
  const indentRe = base => new RegExp('^' + ' '.repeat(base) + '(?: {4}|\\t)');
  const isIndented = (old, base = 0) => old.length > 0 && old[0].trim() !== '' && old.every(l => l.trim() === '' || indentRe(base).test(l));
  // Neither fenced nor math: indented code (its indent stripped) or an HTML block (lines as they are).
  const rawBody = (old, base = 0) => {
    const p = rawParts(old);
    return p ? p.body.join('\n') : isIndented(old, base) ? old.map(l => l.replace(indentRe(base), '')).join('\n') : old.join('\n');
  };
  const buildRaw = (old, text, base = 0) => {
    const p = rawParts(old);
    if (!p && isIndented(old, base)) return text === '' ? [] : text.split('\n').map(l => (l.trim() ? ' '.repeat(base + 4) + l : ''));
    if (!p) return text.split('\n');
    return [p.open, ...(text === '' ? [] : text.split('\n').map(l => p.cont + l)), p.close];
  };

  const escText = (t, inTable) => {
    let o = t.replace(/\u00a0/g, ' ').replace(/([\\`*])/g, '\\$1')
      .replace(/(?<![\w])_|_(?![\w])/g, '\\_').replace(/<(?=[a-zA-Z\/!])/g, '\\<');
    if (inTable) o = o.replace(/\|/g, '\\|');
    return o;
  };

  // "Do not ask again" entries: 'web:<url>', 'local:<path>', 'site:<origin>', 'dir:<folder/>' and 'all'. `target`
  // is the parsed URL or the path Neovim resolved, so hosts and folders are compared as they really are.
  function trustScope(kind, target) {
    if (kind === 'local') {
      const of = target.slice(0, Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\')) + 1); // keeps the separator: /a/b/ is not /a/bc
      return of ? { entry: 'dir:' + of, of, label: 'for every file in and below' } : null;
    }
    const of = new URL(target).origin;
    return of === 'null' ? null : { entry: 'site:' + of, of, label: 'for every link to' }; // mailto: has no site
  }
  function trusted(list, kind, target) {
    if (list.includes('all') || list.includes(`${kind}:${target}`)) return true;
    if (kind === 'local') return list.some(e => typeof e === 'string' && /^dir:.*[/\\]$/.test(e) && target.startsWith(e.slice(4)));
    const scope = trustScope(kind, target);
    return !!scope && list.includes(scope.entry);
  }

  // A <meta http-equiv> can leave the page as soon as it is inserted, with no gesture. Call on parsed markdown
  // before it is shown: the name is set aside, in place, until markup() writes it back.
  function defuse(root) {
    for (const m of root.querySelectorAll('meta[http-equiv]')) {
      for (const a of [...m.attributes]) {
        m.removeAttributeNode(a);
        m.setAttribute(a.name === 'http-equiv' ? 'data-mb-off-http-equiv' : a.name, a.value);
      }
    }
  }
  // The guard can't see into every frame in a document, so each starts inert and is sandboxed without scripts,
  // popups, forms or top navigation; app.js lifts `inert` once it guards the frame. Closed shadow roots in a
  // srcdoc are opened. Call on parsed content before it is inserted. markup() undoes all of it.
  function box(root, parser = new DOMParser(), framed = false) {
    for (const t of root.querySelectorAll('template')) {
      if (framed && t.hasAttribute('shadowrootmode')) t.setAttribute('shadowrootmode', 'open');
      if (t.content) box(t.content, parser, framed); // an SVG <template> has none
    }
    for (const f of root.querySelectorAll('iframe, frame')) {
      const ours = { sandbox: 'allow-same-origin', inert: '' };
      let srcdoc = f.getAttribute('srcdoc');
      if (/<(i?frame|template)/i.test(srcdoc || '')) {
        // the browser parses this again, in standards mode: box only markup that reads the same twice, else show nothing
        const parse = h => parser.parseFromString('<!DOCTYPE html>' + h, 'text/html');
        let html = srcdoc, d = parse(html), n = 0;
        while (d.documentElement.outerHTML !== html && n++ < 50) d = parse(html = d.documentElement.outerHTML);
        if (n > 50) d = parse('');
        box(d, parser, true);
        ours.srcdoc = d.documentElement.outerHTML; // a srcdoc is never in quirks mode: no doctype needed
      }
      // renamed in place, so markup() writes them back in the order they had
      for (const a of [...f.attributes]) {
        f.removeAttributeNode(a);
        f.setAttribute(a.name in ours ? 'data-mb-off-' + a.name : a.name, a.value);
      }
      for (const [k, v] of Object.entries(ours)) f.setAttribute(k, v);
      f.setAttribute('data-mb-box', Object.keys(ours).join(' '));
    }
  }
  function unbox(root) {
    for (const t of root.querySelectorAll('template')) if (t.content) unbox(t.content);
    for (const f of root.querySelectorAll('[data-mb-box]')) {
      for (const name of f.getAttribute('data-mb-box').split(' ')) f.removeAttribute(name); // ours, before theirs return
      f.removeAttribute('data-mb-box');
      for (const a of [...f.attributes]) {
        f.removeAttributeNode(a);
        f.setAttribute(a.name.replace(/^data-mb-off-(?=sandbox$|inert$|srcdoc$)/, ''), a.value);
      }
    }
  }
  const markup = el => {
    const t = el.ownerDocument.createElement('template'); // its content is inert: a copied frame loads nothing
    t.content.append(t.content.ownerDocument.importNode(el, true));
    unbox(t.content);
    return t.innerHTML.replace(/ data-mb-off-http-equiv=/g, ' http-equiv=');
  };

  // DOM -> inline markdown.
  function inl(node, inTable) {
    let o = '';
    for (const n of node.childNodes) {
      if (n.nodeType === 3) { o += escText(n.nodeValue, inTable); continue; }
      if (n.nodeType !== 1) continue;
      const c = () => inl(n, inTable);
      const wrap = m => { const x = c(); return x.trim() ? m + x + m : x; };
      switch (n.tagName) {
        case 'STRONG': case 'B': o += wrap('**'); break;
        case 'EM': case 'I': o += wrap('*'); break;
        case 'DEL': case 'S': case 'STRIKE': o += wrap('~~'); break;
        case 'CODE': {
          let t = n.textContent;
          if (inTable) t = t.replace(/\|/g, '\\|');
          const f = t.includes('`') ? '``' : '`';
          o += f + (t.includes('`') ? ' ' + t + ' ' : t) + f;
          break;
        }
        case 'A': {
          if (n.dataset.m) { o += n.dataset.m; break; }
          const ti = n.getAttribute('title');
          o += '[' + c() + '](' + n.getAttribute('href') + (ti ? ' "' + ti + '"' : '') + ')';
          break;
        }
        case 'IMG': o += n.dataset.m ? n.dataset.m : '![' + (n.getAttribute('alt') || '') + '](' + n.getAttribute('src') + ')'; break;
        case 'BR': { // markdown-it follows <br> with a "\n" text node; the browser's own <br> has none
          const nx = n.nextSibling;
          o += nx && nx.nodeType === 3 && nx.nodeValue.startsWith('\n') ? '  ' : '  \n';
          break;
        }
        case 'INPUT': {
          const nx = n.nextSibling;
          o += (n.checked ? '[x]' : '[ ]') + (nx && nx.nodeType === 3 && /^\s/.test(nx.nodeValue) ? '' : ' ');
          break;
        }
        case 'SUP': case 'SPAN':
          if (n.dataset && (n.dataset.e || n.dataset.m)) { o += n.dataset.e || n.dataset.m; break; }
          o += c(); break;
        case 'FONT': case 'DIV': o += c(); break; // browser-inserted wrappers
        default: o += markup(n);
      }
    }
    return o;
  }

  const clean = t => t.replace(/(  \n)+$/, '').trim();

  function cellsOf(line) {
    let t = line.trim();
    if (t.startsWith('|')) t = t.slice(1);
    if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1);
    return t.split(/(?<!\\)\|/).map(c => c.trim());
  }

  // Column alignments ('-', ':-', '-:', ':-:'). Kept on the element once read from the
  // source so adding and removing columns doesn't shift them.
  function tableAlign(el, old) {
    if (el.dataset.align) return JSON.parse(el.dataset.align);
    const sep = cellsOf((old[1] || '').replace(PREFIX, ''));
    const a = sep.map(s => (s.startsWith(':') ? ':' : '') + '-' + (s.endsWith(':') ? ':' : ''));
    el.dataset.align = JSON.stringify(a);
    return a;
  }

  function cellEl(el, tag) {
    const c = el.ownerDocument.createElement(tag);
    c.contentEditable = 'true';
    return c;
  }

  // Structure edits on the table DOM; the next commit rebuilds the markdown from it.
  // Rows are indexed over el.rows (0 is the header), columns from 0.
  const tableOps = {
    addRow(el, after) {
      const n = el.rows[0].cells.length;
      const tr = el.ownerDocument.createElement('tr');
      for (let i = 0; i < n; i++) tr.append(cellEl(el, 'td'));
      const ref = el.rows[Math.max(after, 0)];
      if (ref.parentElement.tagName === 'THEAD') (el.tBodies[0] || el.appendChild(el.ownerDocument.createElement('tbody'))).prepend(tr);
      else ref.after(tr);
      return tr.cells[0];
    },
    delRow(el, row) {
      if (row < 1 || row >= el.rows.length) return null;
      const next = el.rows[row + 1] || el.rows[row - 1];
      el.rows[row].remove();
      return next.cells[0];
    },
    addCol(el, after, align) {
      for (const r of el.rows) r.cells[after].after(cellEl(el, r.parentElement.tagName === 'THEAD' ? 'th' : 'td'));
      const a = tableAlign(el, []);
      a.splice(after + 1, 0, align || '-');
      el.dataset.align = JSON.stringify(a);
      return el.rows[0].cells[after + 1];
    },
    delCol(el, col) {
      if (el.rows[0].cells.length < 2) return null;
      const a = tableAlign(el, []);
      a.splice(col, 1);
      el.dataset.align = JSON.stringify(a);
      for (const r of el.rows) r.cells[col].remove();
      return el.rows[0].cells[Math.min(col, el.rows[0].cells.length - 1)];
    },
  };

  function buildTable(el, old) {
    const pfx = old[0].match(PREFIX)[0];
    const cont = contPrefix(pfx);
    const rows = [...el.rows].map(r => [...r.cells].map(c => clean(inl(c, true)).replace(/\s*\n\s*/g, ' ')));
    const ncol = Math.max(...rows.map(r => r.length));
    const align = Array.from({ length: ncol }, (_, i) => (tableAlign(el, old) || [])[i] || '-');
    const width = Array.from({ length: ncol }, (_, i) =>
      Math.max(3, align[i].length, ...rows.map(r => (r[i] || '').length)));
    const fmt = r => '| ' + width.map((w, i) => (r[i] || '').padEnd(w)).join(' | ') + ' |';
    const dash = '| ' + width.map((w, i) => {
      const a = align[i], l = a.startsWith(':'), r = a.endsWith(':');
      return (l ? ':' : '-') + '-'.repeat(w - 2) + (r ? ':' : '-');
    }).join(' | ') + ' |';
    const out = [fmt(rows[0]), dash, ...rows.slice(1).map(fmt)];
    return out.map((l, i) => (i ? cont : pfx) + l);
  }

  // New source lines for one block, or null when there is nothing to write.
  function build(el, lines, k) {
    const [s, e] = ownSpan(el, lines);
    const old = lines.slice(s, e);
    if (k === 'table') return buildTable(el, old);
    const text = clean(inlOwn(el));
    if (!text) return null;
    const pfx = old[0].match(PREFIX)[0];
    if (k === 'hs') return [...text.split('\n'), old[old.length - 1]];
    if (k === 'h') {
      const q = old[0].match(/^(?:[ \t]*>[ \t]?)*/)[0];
      const mark = old[0].slice(q.length).match(HEAD)[0].replace(/\s*$/, ' ');
      return [q + mark + text.replace(/\s*\n\s*/g, ' ')];
    }
    const cont = contPrefix(pfx);
    return text.split('\n').map((l, i) => (i ? cont : pfx) + l);
  }

  // Replace leading "[ ] " / "[x] " text in list items with real checkboxes.
  function taskify(doc, root) {
    for (const li of root.querySelectorAll('li')) {
      const first = li.firstChild;
      const host = first && first.nodeType === 3 ? li
        : li.firstElementChild && li.firstElementChild.tagName === 'P' ? li.firstElementChild : null;
      const m = host && host.firstChild && host.firstChild.nodeType === 3 && host.firstChild.nodeValue.match(/^\[([ xX])\]\s+/);
      if (!m) continue;
      const cb = doc.createElement('input');
      cb.type = 'checkbox';
      cb.checked = m[1] !== ' ';
      host.firstChild.nodeValue = host.firstChild.nodeValue.slice(m[0].length);
      host.prepend(cb);
      li.classList.add('task-list-item');
    }
  }

  // Whole list of `el` to bullets, numbers or tasks, nesting kept.
  const MARK = /^((?:[ \t]*>[ \t]?)*)([ \t]*)((?:[-*+]|\d+[.)])[ \t]+)(\[[ xX]\][ \t]+)?/;
  function convertList(el, lines, to) {
    const list = el.parentElement;
    if (!list || !/^[UO]L$/.test(list.tagName) || list.dataset.s === undefined) return null;
    const [ls, le] = span(list, lines);
    const out = lines.slice(ls, le);
    let n = 0;
    for (const li of list.children) {
      if (li.tagName !== 'LI' || li.dataset.s === undefined) continue;
      const [s, e] = span(li, lines);
      const m = lines[s].match(MARK);
      if (!m) return null;
      n++;
      const box = to === 'task' ? (m[4] ? m[4] : '[ ] ') : '';
      const mark = to === 'ol' ? n + '. ' : '- ';
      const first = m[1] + m[2] + mark + box + lines[s].slice(m[0].length);
      const delta = mark.length - m[3].length;
      out[s - ls] = first;
      for (let i = s + 1; i < e; i++) {
        const q = lines[i].match(/^(?:[ \t]*>[ \t]?)*/)[0], rest = lines[i].slice(q.length);
        if (!rest.trim()) continue;
        const ws = rest.match(/^[ \t]*/)[0].length;
        out[i - ls] = q + (delta >= 0 ? ' '.repeat(delta) + rest : rest.slice(Math.min(-delta, ws)));
      }
    }
    return { s: ls, e: le, lines: out };
  }

  // Indent (dir > 0) under the previous sibling or outdent (dir < 0) to the parent's level, children included.
  function indentItem(el, lines, dir) {
    const [s, e] = span(el, lines);
    const m = lines[s].match(MARK);
    if (!m) return null;
    let amount;
    if (dir > 0) {
      const prev = el.previousElementSibling;
      if (!prev || prev.tagName !== 'LI' || prev.dataset.s === undefined) return null;
      const pm = lines[span(prev, lines)[0]].match(MARK);
      if (!pm) return null;
      amount = pm[3].length;
    } else {
      const parent = el.parentElement && el.parentElement.parentElement;
      if (!parent || parent.tagName !== 'LI' || parent.dataset.s === undefined) return null;
      const pm = lines[span(parent, lines)[0]].match(MARK);
      amount = pm ? pm[2].length - m[2].length : 0;
      if (amount >= 0) return null;
    }
    const out = lines.slice(s, e).map(l => {
      const q = l.match(/^(?:[ \t]*>[ \t]?)*/)[0], rest = l.slice(q.length);
      if (!rest.trim()) return l;
      return q + (amount > 0 ? ' '.repeat(amount) + rest : rest.slice(Math.min(-amount, rest.match(/^[ \t]*/)[0].length)));
    });
    return { s, e, lines: out };
  }

  // Marker prefix one level in (dir > 0) or out (dir < 0) from `pfx`; outdent looks upward from `at`.
  function shiftPrefix(lines, at, pfx, dir) {
    const m = pfx.match(/^((?:[ \t]*>[ \t]?)*)([ \t]*)((?:[-*+]|\d+[.)])[ \t]+)$/);
    if (!m) return null;
    const mark = /\d/.test(m[3]) ? '1. ' : m[3];
    if (dir > 0) return m[1] + m[2] + ' '.repeat(m[3].length) + mark;
    for (let i = Math.min(at, lines.length) - 1; i >= 0; i--) {
      const pm = lines[i].match(MARK);
      if (pm && pm[1] === m[1] && pm[2].length < m[2].length) return pm[1] + pm[2] + (/\d/.test(pm[3]) ? '1. ' : pm[3]);
    }
    return null;
  }

  // to: p, h1-h6, ul, ol or task. A list item to a list type converts its whole list; to p/h only if not nested.
  // The list item a loose item's first paragraph belongs to (its marker line), else null.
  const looseItem = el => {
    const li = el.tagName === 'P' && el.parentElement;
    return li && li.tagName === 'LI' && li.dataset.s !== undefined && li.firstElementChild === el && el.dataset.s === li.dataset.s ? li : null;
  };

  function convertBlock(el, lines, k, to) {
    const loose = k === 'p' && /^(ul|ol|task)$/.test(to) && looseItem(el);
    if (loose) return convertList(loose, lines, to);
    if (!['p', 'h', 'li'].includes(k)) return null;
    if (k === 'li' && /^(ul|ol|task)$/.test(to)) return convertList(el, lines, to);
    if (k === 'li' && el.querySelector('ul, ol')) return null; // would orphan its nested items
    if (el.parentElement && el.parentElement.closest('li') && k !== 'li') return null;
    if (k === 'li' && el.parentElement.parentElement && el.parentElement.parentElement.closest('li')) return null;
    const [s, e] = span(el, lines);
    const text = clean(inl(el, false)).replace(/\s*\n\s*/g, ' ');
    if (!text) return null;
    const q = lines[s].match(/^(?:[ \t]*>[ \t]?)*/)[0];
    const head = /^h[1-6]$/.test(to) ? '#'.repeat(+to[1]) + ' ' : to === 'ul' ? '- ' : to === 'ol' ? '1. ' : to === 'task' ? '- [ ] ' : '';
    let out = [q + head + text];
    if (k === 'li') { // out of a list: keep it from merging back in
      const blank = l => l.replace(/^(?:[ \t]*>[ \t]?)*/, '').trim() === '';
      if (s > 0 && !blank(lines[s - 1])) out.unshift(q.trimEnd());
      if (e < lines.length && !blank(lines[e])) out.push(q.trimEnd());
    }
    return { s, e, lines: out };
  }

  // Swap block A (later) with the block B before it, keeping the blank gap between them in place.
  function swapBlocks(lines, a, b) {
    const gap = lines.slice(b[1], a[0]);
    return { s: b[0], e: a[1], old: lines.slice(b[0], a[1]), lines: [...lines.slice(a[0], a[1]), ...gap, ...lines.slice(b[0], b[1])] };
  }

  // Remove a block and the blank run after it (or before it at the end of the file).
  function deleteBlock(lines, range) {
    let [s, e] = range;
    const n = lines.length;
    let e2 = e;
    while (e2 < n && lines[e2].trim() === '') e2++;
    if (e2 === e && e2 >= n) while (s > 0 && lines[s - 1].trim() === '') s--;
    else e = e2;
    return { s, e, old: lines.slice(s, e), lines: [] };
  }

  const TEMPLATES = {
    p: ['New paragraph'], h2: ['## Heading'], ul: ['- Item'], ol: ['1. Item'], task: ['- [ ] Task'], quote: ['> Quote'],
    code: ['```', 'code', '```'], mermaid: ['```mermaid', 'graph TD; A-->B', '```'], math: ['$$', 'x^2', '$$'], html: ['<details>', '<summary>Title</summary>', 'Content', '</details>'],
    table: ['| a   | b   |', '| --- | --- |', '|     |     |'], hr: ['---'],
  };

  // Flat `key: value` frontmatter lines the page can edit; anything else is shown read-only.
  function frontmatterFields(lines) {
    const end = frontmatterEnd(lines);
    const out = [];
    for (let i = 1; i < end - 1; i++) {
      const m = lines[i].match(/^([A-Za-z0-9_-]+):[ \t]*(.*)$/);
      const next = lines[i + 1] || '';
      const scalar = m && !/^[|>&*!\[{]/.test(m[2]) && !(m[2] === '' && /^\s+\S|^\s*-\s/.test(next));
      out.push({ i, key: m ? m[1] : null, value: m ? m[2] : lines[i], editable: !!scalar });
    }
    return out;
  }

  // What to write after `key: ` for a field typed as `v`: quoted when YAML would read it as something else.
  // A comment the line already had (`old` is its current value) stays outside the quotes.
  function yamlScalar(v, old = '') {
    const quoted = /^("(\\.|[^"\\])*"|'(''|[^'])*')$/;
    const comment = /^["']/.test(old) ? (old.match(/["'](\s+#.*)$/) || [])[1] : (old.match(/\s+#.*$/) || [])[0];
    // with a comment on the line already, the first ` #` after any quoted start begins the new one
    const lead = (v.match(/^(?:"(?:\\.|[^"\\])*"|'(?:''|[^'])*')/) || [''])[0];
    const tail = comment ? (v.slice(lead.length).match(/\s+#.*$/) || [''])[0] : '';
    const s = v.slice(0, v.length - tail.length), t = s.trim();
    // shortcut: a bracketed value that is invalid YAML inside (`[>]`) is left unquoted; parse the inside if it matters
    const misread = /:[ \t]|:$|[ \t]#|^[#,\]}&*!|>'"%@`]|^[-?:]([ \t]|$)|^\[(?!.*\]$)|^\{(?!.*\}$)/.test(t);
    return (misread && !quoted.test(t) ? JSON.stringify(s) : s) + tail;
  }

  // Where `old` sits in `ls` now (nearest to `near` when it appears more than once), or -1.
  function findBlock(ls, old, near) {
    let best = -1;
    for (let i = 0; i + old.length <= ls.length; i++) {
      if (old.every((l, k) => ls[i + k] === l) && (best < 0 || Math.abs(i - near) < Math.abs(best - near))) best = i;
    }
    return best;
  }

  const fragmentToMd = frag => clean(inl(frag, false));

  // ---- HTML files: map the rendered page back to its source -------------------------------------
  // scanHtml finds every element's tag range in the source and tags each start tag with data-mb="<index>",
  // so the browser's own parse (implied tags and all) hands the page elements it can look up again. Only
  // elements with an explicit end tag get a range; for the rest the source is never rewritten.
  const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
  const RAWTEXT = new Set(['script', 'style', 'textarea', 'title']);

  function scanHtml(src) {
    const els = [], stack = [];
    let out = '', last = 0, i = 0;
    const n = src.length;
    while (i < n) {
      const lt = src.indexOf('<', i);
      if (lt < 0) break;
      if (src.startsWith('<!--', lt)) { const e = src.indexOf('-->', lt + 4); i = e < 0 ? n : e + 3; continue; }
      if (src[lt + 1] === '!' || src[lt + 1] === '?') { const e = src.indexOf('>', lt); i = e < 0 ? n : e + 1; continue; }
      if (src[lt + 1] === '/') {
        const m = /^<\/([A-Za-z][^\s>/]*)[^>]*>/.exec(src.slice(lt, lt + 300));
        if (!m) { i = lt + 2; continue; }
        const name = m[1].toLowerCase();
        for (let k = stack.length - 1; k >= 0; k--) {
          if (stack[k].tag === name) {
            stack[k].closeS = lt; stack[k].e = lt + m[0].length;
            stack.length = k; // anything opened inside and never closed stays without a range
            break;
          }
        }
        i = lt + m[0].length;
        continue;
      }
      const m = /^<([A-Za-z][A-Za-z0-9:-]*)/.exec(src.slice(lt, lt + 100));
      if (!m) { i = lt + 1; continue; }
      const tag = m[1].toLowerCase();
      let j = lt + m[0].length, q = null;
      for (; j < n; j++) {
        const c = src[j];
        if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '>') break;
      }
      if (j >= n) break; // unterminated tag: leave the rest alone
      const el = { tag, s: lt, openEnd: j + 1, closeS: undefined, e: undefined };
      els.push(el);
      out += src.slice(last, lt + m[0].length) + ` data-mb="${els.length - 1}"`;
      last = lt + m[0].length;
      i = j + 1;
      if (src[j - 1] === '/' || VOID.has(tag)) { el.e = el.openEnd; continue; }
      if (RAWTEXT.has(tag)) {
        const c = new RegExp('</' + tag + '[\\s>]', 'i').exec(src.slice(i));
        if (c) { el.closeS = i + c.index; el.e = src.indexOf('>', el.closeS) + 1; i = el.e; }
        else i = n;
        continue;
      }
      stack.push(el);
    }
    return { els, aug: out + src.slice(last) };
  }

  const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'cite', 'code', 'del', 'em', 'i', 'img', 'ins', 'kbd', 'mark', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'var', 'br', 'wbr']);
  const BLOCKS_OF_TEXT = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'td', 'th', 'dt', 'dd', 'figcaption', 'caption', 'summary', 'label', 'blockquote', 'address', 'div', 'span', 'a', 'button', 'section', 'article', 'header', 'footer', 'main', 'aside', 'legend', 'strong', 'em', 'b', 'i', 'small']);
  const EMPTY_OK = new Set(['td', 'th', 'li', 'dt', 'dd']);
  const inlineOnly = el => [...el.childNodes].every(c =>
    c.nodeType === 3 || c.nodeType === 8 || (c.nodeType === 1 && INLINE.has(c.localName) && inlineOnly(c)));

  // May the page edit this element's content? Text with inline formatting only, an explicit end tag, and
  // nothing in it the browser could rearrange. Anything else stays read-only in the preview.
  function htmlEditable(el, els) {
    const info = els[+el.dataset.mb];
    if (!info || info.closeS === undefined || !BLOCKS_OF_TEXT.has(el.localName)) return false;
    if (el.closest('svg, script, style, [contenteditable="false"]')) return false;
    if (!inlineOnly(el)) return false;
    const text = [...el.childNodes].some(c => c.nodeType === 3 && c.nodeValue.trim() !== '');
    if (!text && !(EMPTY_OK.has(el.localName) && el.children.length === 0)) return false; // a fresh table cell or list item
    // The outermost qualifying element is the editing host; its inline children are part of it.
    for (let a = el.parentElement; a; a = a.parentElement) {
      if (a.dataset.mb !== undefined && els[+a.dataset.mb] && els[+a.dataset.mb].closeS !== undefined && BLOCKS_OF_TEXT.has(a.localName) && inlineOnly(a)) return false;
    }
    return true;
  }

  // Source text for an edited element's content: the live DOM minus our bookkeeping.
  function htmlInner(el, orig) {
    let h = el.innerHTML.replace(/ data-mb="\d+"/g, '');
    if (!/&nbsp;| /.test(orig)) h = h.replace(/&nbsp;/g, ' '); // typing a space can leave a non-breaking one behind
    return h;
  }

  // New source after replacing element `info`'s content.
  const spliceInner = (src, info, inner) => src.slice(0, info.openEnd) + inner + src.slice(info.closeS);

  // The smallest replacement of whole lines that turns `a` into `b` (or null when equal).
  function diffLines(a, b) {
    let p = 0, q = 0;
    while (p < a.length && p < b.length && a[p] === b[p]) p++;
    while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
    if (p + q >= a.length && p + q >= b.length) return null;
    return { s: p, e: a.length - q, old: a.slice(p, a.length - q), lines: b.slice(p, b.length - q) };
  }


  // ---- HTML source edits: attributes, blocks, table columns. All pure: source in, source out. -------
  const encAttr = v => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;');

  // Attributes of a start tag as [{ name, s, e }] (offsets inside the tag text, value included in the span).
  function attrSpans(tag) {
    const out = [];
    let i = /^<[A-Za-z][^\s/>]*/.exec(tag)[0].length;
    const ws = c => /\s/.test(c);
    while (i < tag.length) {
      while (i < tag.length && (ws(tag[i]) || tag[i] === '/')) i++;
      if (tag[i] === '>' || i >= tag.length) break;
      const s = i;
      while (i < tag.length && !ws(tag[i]) && !'=/>'.includes(tag[i])) i++;
      const name = tag.slice(s, i);
      let j = i;
      while (j < tag.length && ws(tag[j])) j++;
      if (tag[j] === '=') {
        j++;
        while (j < tag.length && ws(tag[j])) j++;
        if (tag[j] === '"' || tag[j] === "'") { const q = tag[j]; j = tag.indexOf(q, j + 1); j = j < 0 ? tag.length : j + 1; }
        else while (j < tag.length && !ws(tag[j]) && tag[j] !== '>') j++;
        i = j;
      }
      if (name) out.push({ name, s, e: i });
    }
    return out;
  }

  // Set (or with value === null remove) one attribute on element `info`'s start tag; the rest of the source is kept.
  function setAttr(src, info, name, value) {
    let tag = src.slice(info.s, info.openEnd);
    const sp = attrSpans(tag).find(a => a.name.toLowerCase() === name.toLowerCase());
    const text = value === null ? '' : `${sp ? sp.name : name}="${encAttr(value)}"`;
    if (sp) {
      let from = sp.s;
      if (value === null) while (from > 0 && /\s/.test(tag[from - 1])) from--;
      tag = tag.slice(0, from) + text + tag.slice(sp.e);
    } else if (value !== null) {
      let at = tag.length - 1;
      if (tag[at - 1] === '/') at--;
      while (at > 0 && /\s/.test(tag[at - 1])) at--;
      tag = tag.slice(0, at) + ' ' + text + tag.slice(at);
    }
    return src.slice(0, info.s) + tag + src.slice(info.openEnd);
  }

  const lineIndent = (src, off) => { const ls = src.lastIndexOf('\n', off - 1) + 1; return /^[ \t]*/.exec(src.slice(ls, off))[0]; };

  // Remove [s, e); when that leaves its line empty the line goes too.
  function removeRange(src, s, e) {
    const ls = src.lastIndexOf('\n', s - 1) + 1;
    let le = src.indexOf('\n', e);
    if (le < 0) le = src.length;
    if (src.slice(ls, s).trim() === '' && src.slice(e, le).trim() === '') return src.slice(0, ls) + src.slice(Math.min(le + 1, src.length));
    return src.slice(0, s) + src.slice(e);
  }

  // Insert `snippet` on its own line after offset `e`, indented like the line at `at`. Returns the new source and
  // the offset the snippet starts at.
  function insertAfter(src, e, snippet, at) {
    const ind = lineIndent(src, at);
    return { src: src.slice(0, e) + '\n' + ind + snippet + src.slice(e), at: e + 1 + ind.length };
  }

  // Swap two elements (a ends before b starts); what lies between them stays where it is.
  const swapRanges = (src, a, b) => src.slice(0, a.s) + src.slice(b.s, b.e) + src.slice(a.e, b.s) + src.slice(a.s, a.e) + src.slice(b.e);

  // A table row's source with every cell emptied (for "add row").
  function blankRow(row) {
    const top = [];
    for (const c of scanHtml(row).els) if ((c.tag === 'td' || c.tag === 'th') && c.closeS !== undefined && !top.some(t => c.s >= t.s && c.s < t.e)) top.push(c);
    let out = row;
    for (const c of top.reverse()) out = out.slice(0, c.openEnd) + out.slice(c.closeS);
    return out;
  }

  // Add a column after (op 'add') or delete column `col`, in every row. Null when the table is too irregular to do
  // that safely (nested or merged cells, rows or cells without end tags).
  function tableColumn(src, els, ti, col, op) {
    const t = els[ti];
    if (!t || t.tag !== 'table' || t.e === undefined) return null;
    const inside = els.filter(x => x.s > t.s && x.s < t.e);
    if (inside.some(x => x.tag === 'table')) return null;
    const rows = inside.filter(x => x.tag === 'tr');
    if (!rows.length || rows.some(r => r.e === undefined)) return null;
    const edits = [];
    for (const r of rows) {
      const cells = inside.filter(x => (x.tag === 'td' || x.tag === 'th') && x.s > r.s && x.s < r.e);
      if (cells.some(c => c.e === undefined || /\b(colspan|rowspan)\b/i.test(src.slice(c.s, c.openEnd)))) return null;
      if (!cells[col]) { if (op === 'del') return null; continue; }
      if (op === 'del' && cells.length < 2) return null;
      edits.push(op === 'add' ? { s: cells[col].e, e: cells[col].e, text: `<${cells[col].tag}></${cells[col].tag}>` } : { s: cells[col].s, e: cells[col].e });
    }
    let out = src;
    for (const x of edits.reverse()) out = x.text !== undefined ? out.slice(0, x.s) + x.text + out.slice(x.e) : removeRange(out, x.s, x.e);
    return out;
  }

  const lineOf = (src, off) => { let n = 0; for (let i = src.indexOf('\n'); i >= 0 && i < off; i = src.indexOf('\n', i + 1)) n++; return n; };


  return { attrSpans, setAttr, lineIndent, removeRange, insertAfter, swapRanges, blankRow, tableColumn, indentBase, scanHtml, htmlEditable, htmlInner, spliceInner, diffLines, lineOf, looseItem, indentItem, shiftPrefix, findBlock, rawParts, rawBody, buildRaw, convertBlock, swapBlocks, deleteBlock, TEMPLATES, frontmatterFields, tableAlign, tableOps, PREFIX, ITEM, HEAD, contPrefix, frontmatterEnd, install, span, kind, ownSpan, build, inl, taskify, defuse, box, trusted, trustScope, fragmentToMd, clean, yamlScalar };
});
