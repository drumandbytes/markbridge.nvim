// Pane tree with tabs: panes hold tabs, splits hold panes or splits. Tabs drag between panes (onto a pane's edge
// to split it), dividers resize, and the tree is kept in localStorage. Knows nothing about markbridge: the host
// gives it the tab list and an element per tab.
//   const L = Layout.create({ root, key, tabs: () => [{ id, label, title, mark }], body: id => Element,
//                             preset: ids => tree, main: id, onMount: (id, el) => {} });
// Layout.drag(el, onMove, onUp) is the pointer-capture drag the dividers use; the host reuses it.
// Tree: { t: 'p', tabs: [id], on: id } | { t: 's', d: 'row' | 'col', kids: [...], w: [number] }
(() => {
  const pane = (tabs, on) => ({ t: 'p', tabs, on: on || tabs[0] });
  const split = (d, kids, w) => ({ t: 's', d, kids, w: w || kids.map(() => 1) });

  function leaves(n, out = []) { if (n.t === 'p') out.push(n); else n.kids.forEach(k => leaves(k, out)); return out; }

  // Drop empty panes, unwrap one-child splits, merge a split into a parent that splits the same way.
  function tidy(n) {
    if (n.t === 'p') return n.tabs.length ? (n.tabs.includes(n.on) || (n.on = n.tabs[0]), n) : null;
    const kids = [], w = [];
    n.kids.forEach((k, i) => {
      k = tidy(k);
      if (!k) return;
      if (k.t === 's' && k.d === n.d) k.kids.forEach((g, j) => { kids.push(g); w.push((n.w[i] || 1) * k.w[j] / k.w.reduce((a, b) => a + b, 0)); });
      else { kids.push(k); w.push(n.w[i] || 1); }
    });
    if (!kids.length) return null;
    if (kids.length === 1) return kids[0];
    return split(n.d, kids, w);
  }

  // Keep only tabs that exist; give new ones a home next to the first non-main pane.
  function reconcile(tree, ids, main, preset) {
    if (!tree) return preset(ids);
    const have = new Set();
    (function strip(n) {
      if (n.t === 'p') { n.tabs = n.tabs.filter(t => ids.includes(t) && !have.has(t) && have.add(t)); }
      else n.kids.forEach(strip);
    })(tree);
    tree = tidy(tree) || preset(ids);
    const fresh = ids.filter(t => !have.has(t));
    if (fresh.length) {
      const ls = leaves(tree), home = ls.find(p => !p.tabs.includes(main)) || ls[0];
      home.tabs.push(...fresh);
      if (home.t === 'p' && !home.tabs.includes(home.on)) home.on = home.tabs[0];
    }
    return tree;
  }

  function create(o) {
    const root = o.root, store = o.key;
    let st = { tree: null, hidden: !!o.hidden };
    try { const j = JSON.parse(localStorage.getItem(store) || 'null'); if (j && j.tree) st = { tree: j.tree, hidden: !!j.hidden }; } catch {}
    let sig = '', drag = null, tabInfo = [];
    const save = () => { try { localStorage.setItem(store, JSON.stringify(st)); } catch {} };

    const ids = () => tabInfo.map(t => t.id);
    const shown = () => { // hidden: just the main tab, nothing else of the layout is lost
      if (!st.hidden) return st.tree;
      return pane([o.main]);
    };

    function render(force) {
      tabInfo = o.tabs();
      st.tree = reconcile(st.tree, ids(), o.main, o.preset);
      const s = JSON.stringify([shown(), st.hidden]);
      if (s !== sig || force) { sig = s; build(); save(); }
      else labels();
    }

    function labels() {
      for (const b of root.querySelectorAll('.ptab')) {
        const t = tabInfo.find(x => x.id === b.dataset.id);
        if (!t) continue;
        b.textContent = t.label + (t.mark ? ' •' : '');
        b.title = t.title || '';
      }
    }

    function build() {
      root.replaceChildren(node(shown()));
      for (const t of tabInfo) { const el = o.body(t.id); if (el.__mounted !== el.parentNode) { el.__mounted = el.parentNode; if (o.onMount) o.onMount(t.id, el); } }
      labels();
    }

    function node(n) {
      if (n.t === 'p') return paneEl(n);
      const el = document.createElement('div');
      el.className = 'lsplit ' + n.d;
      n.kids.forEach((k, i) => {
        const c = node(k);
        c.style.flex = `${n.w[i]} 1 0`;
        el.append(c);
        if (i < n.kids.length - 1) el.append(divider(n, i, el));
      });
      return el;
    }

    function paneEl(p) {
      const el = document.createElement('div');
      el.className = 'pane';
      const head = document.createElement('div');
      head.className = 'ptabs';
      head.hidden = st.hidden;
      for (const id of p.tabs) {
        const b = document.createElement('button');
        b.className = 'ptab' + (id === p.on ? ' on' : '');
        b.dataset.id = id;
        b.addEventListener('pointerdown', ev => startDrag(ev, b, id, p));
        b.addEventListener('click', () => { if (!b.__dragged) { p.on = id; sig = ''; render(); } });
        head.append(b);
      }
      const body = document.createElement('div');
      body.className = 'pbody';
      const content = o.body(p.on);
      body.append(content);
      el.append(head, body);
      el.__pane = p;
      return el;
    }

    function divider(n, i, box) {
      const d = document.createElement('div');
      d.className = 'ldiv';
      d.title = 'Drag to resize, double-click to reset';
      d.addEventListener('dblclick', () => { n.w = n.w.map(() => 1); sig = ''; render(); });
      grab(d, ev => {
        const horiz = n.d === 'row', size = horiz ? box.clientWidth : box.clientHeight, tot = n.w.reduce((a, b) => a + b, 0);
        const start = horiz ? ev.clientX : ev.clientY, a0 = n.w[i], b0 = n.w[i + 1];
        const kids = [...box.children].filter(c => !c.classList.contains('ldiv'));
        return e => {
          const dw = ((horiz ? e.clientX : e.clientY) - start) / size * tot, lim = (a0 + b0) * 0.1;
          n.w[i] = Math.min(a0 + b0 - lim, Math.max(lim, a0 + dw)); n.w[i + 1] = a0 + b0 - n.w[i];
          kids[i].style.flex = `${n.w[i]} 1 0`; kids[i + 1].style.flex = `${n.w[i + 1]} 1 0`;
        };
      }, () => { sig = JSON.stringify([shown(), st.hidden]); save(); });
      return d;
    }

    // ---- dragging a tab: a click selects it; a drag shows where it would land ----
    const zoneAt = (x, y) => {
      const t = document.elementFromPoint(x, y), el = t && t.closest && t.closest('.pane');
      if (!el || !root.contains(el)) return null;
      const r = el.getBoundingClientRect(), fx = (x - r.left) / r.width, fy = (y - r.top) / r.height;
      const head = el.querySelector('.ptabs').getBoundingClientRect();
      let zone = 'tab', index = el.__pane.tabs.length;
      if (y > head.bottom) {
        const e = [['left', fx], ['right', 1 - fx], ['top', fy], ['bottom', 1 - fy]].filter(([, v]) => v < 0.28).sort((a, b) => a[1] - b[1])[0];
        zone = e ? e[0] : 'tab';
      } else {
        const bs = [...el.querySelectorAll('.ptab')];
        index = bs.findIndex(b => { const q = b.getBoundingClientRect(); return x < q.left + q.width / 2; });
        if (index < 0) index = bs.length;
      }
      return { el, pane: el.__pane, zone, index, rect: r };
    };

    function startDrag(ev, btn, id, from) {
      if (ev.button !== 0 || st.hidden) return;
      const x0 = ev.clientX, y0 = ev.clientY;
      let moved = false, ghost = null, over = null;
      const hint = document.createElement('div');
      hint.className = 'ldrop';
      const mv = e => {
        if (!moved && Math.hypot(e.clientX - x0, e.clientY - y0) < 6) return;
        if (!moved) {
          moved = true; drag = id;
          ghost = document.createElement('div'); ghost.className = 'lghost'; ghost.textContent = btn.textContent;
          document.body.append(ghost, hint);
        }
        ghost.style.left = e.clientX + 8 + 'px'; ghost.style.top = e.clientY + 8 + 'px';
        over = zoneAt(e.clientX, e.clientY);
        if (!over) { hint.hidden = true; return; }
        hint.hidden = false;
        const r = over.rect, h = over.zone, q = { left: [0, 0, .5, 1], right: [.5, 0, .5, 1], top: [0, 0, 1, .5], bottom: [0, .5, 1, .5], tab: [0, 0, 1, 1] }[h];
        Object.assign(hint.style, { left: r.left + r.width * q[0] + 'px', top: r.top + r.height * q[1] + 'px', width: r.width * q[2] + 'px', height: r.height * q[3] + 'px' });
        hint.dataset.zone = h;
      };
      const up = () => {
        btn.removeEventListener('pointermove', mv); btn.removeEventListener('pointerup', up); btn.removeEventListener('pointercancel', up);
        if (ghost) { ghost.remove(); hint.remove(); }
        drag = null;
        if (!moved) return;
        btn.__dragged = true; setTimeout(() => { btn.__dragged = false; }, 0);
        if (over) drop(id, from, over);
      };
      btn.setPointerCapture(ev.pointerId);
      btn.addEventListener('pointermove', mv); btn.addEventListener('pointerup', up); btn.addEventListener('pointercancel', up);
    }

    function drop(id, from, o2) {
      const to = o2.pane;
      if (to === from && (o2.zone === 'tab' ? false : from.tabs.length === 1)) return; // splitting a lone tab off itself
      const k = from.tabs.indexOf(id);
      from.tabs.splice(k, 1);
      if (from.on === id) from.on = from.tabs[Math.min(k, from.tabs.length - 1)];
      if (o2.zone === 'tab') {
        const at = Math.min(o2.index - (to === from && o2.index > k ? 1 : 0), to.tabs.length);
        to.tabs.splice(at, 0, id); to.on = id;
      } else {
        const np = pane([id]), d = o2.zone === 'left' || o2.zone === 'right' ? 'row' : 'col', first = o2.zone === 'left' || o2.zone === 'top';
        const up = (n, parent, i) => n === to ? [parent, i] : n.t === 's' ? n.kids.reduce((f, k, j) => f || up(k, n, j), null) : null;
        const repl = () => split(d, first ? [np, to] : [to, np]);
        if (st.tree === to) st.tree = repl();
        else { const [par, i] = up(st.tree, null, 0); par.kids[i] = repl(); }
      }
      st.tree = tidy(st.tree) || o.preset(ids());
      st.hidden = false;
      sig = ''; render();
    }

    return {
      render,
      get hidden() { return st.hidden; },
      setHidden(b) { st.hidden = !!b; sig = ''; render(); },
      layout(kind) { // 'row' | 'col': preview next to / above everything else; anything else: the preset
        const rest = ids().filter(t => t !== o.main);
        st.tree = rest.length && (kind === 'row' || kind === 'col') ? split(kind, [pane([o.main]), pane(rest)]) : o.preset(ids());
        st.hidden = false; sig = ''; render();
      },
    };
  }

  // The caller's start(ev) returns the move handler; up runs on release.
  function grab(el, start, up) {
    el.addEventListener('pointerdown', ev => {
      ev.preventDefault();
      el.setPointerCapture(ev.pointerId);
      const move = start(ev), end = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', end); if (up) up(); };
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', end);
    });
  }

  window.Layout = { create, drag: grab };
})();
