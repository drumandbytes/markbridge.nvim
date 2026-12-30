// A module, so it must stay ahead of the deferred app.js in index.html.
import mermaid from '/vendor/mermaid/mermaid-max.esm.min.mjs';

// fa-solid is Font Awesome 5: it adds 22 icons that 6 Free lacks, such as omega. Order matters: later sets win.
const SETS = ['fa6-brands', 'fa6-regular', 'fa-solid', 'fa6-solid'];
const json = async name => (await fetch(`/vendor/icons/${name}.json`)).json();
let sets; // fetched only when a diagram uses one of the icons
const fetchSets = () => sets ??= (async () => {
  const [table, ...data] = await Promise.all(['fa-names', ...SETS].map(json));
  const names = Object.entries(table); // Font Awesome's older names
  return Object.fromEntries(SETS.map((s, i) => {
    const d = data[i];
    // bake in the set's default size, which would be lost in the merge
    const icon = o => ({ width: d.width, height: d.height, ...o });
    const all = Object.entries(d.icons).map(([n, o]) => [n, icon(o)]);
    const aliases = Object.entries(d.aliases ?? {}).map(([n, a]) => [n, icon({ ...d.icons[a.parent], ...a })]);
    const set = Object.fromEntries([...aliases, ...all]);
    for (const [old, now] of names) if (!Object.hasOwn(set, old) && Object.hasOwn(set, now)) set[old] = set[now];
    return [s, set];
  }));
})().catch(e => { sets = undefined; throw e; }); // so that the next diagram tries again

// An unknown name draws a question mark, so that its code never shows in a label. FA4's "-o" names are the outlines.
const forgiving = (icons, outlines) => {
  const get = (t, k) => {
    if (k === 'circle-thin') return outlines.circle; // FA4's thin ring
    if (k === 'star-half-o') return outlines['star-half-stroke']; // not the outline of star-half
    if (Object.hasOwn(t, k)) return t[k];
    const base = String(k).replace(/-o(?=-|$)/, '');
    if (base !== k) for (const set of [outlines, t]) if (Object.hasOwn(set, base)) return set[base];
    return outlines['circle-question'];
  };
  return new Proxy(icons, { get, getOwnPropertyDescriptor: (t, k) => ({ value: get(t, k), writable: true, enumerable: true, configurable: true }) });
};

// every prefix finds every name
const pack = (name, ...order) => ({
  name,
  loader: () => fetchSets().then(s => ({
    prefix: name,
    icons: forgiving(Object.assign({}, ...order.map(n => s[n])), s['fa6-regular']),
  })),
});
mermaid.registerIconPacks([
  pack('fa', ...SETS), pack('fas', ...SETS),
  pack('far', 'fa6-brands', 'fa-solid', 'fa6-solid', 'fa6-regular'),
  pack('fab', 'fa6-regular', 'fa-solid', 'fa6-solid', 'fa6-brands'),
]);
window.mermaid = mermaid;
