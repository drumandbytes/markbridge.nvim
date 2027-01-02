// Real-browser end-to-end tests: node test/e2e/run.mjs [brave] [firefox] [safari] [--only <text>] [--shots <dir>]
// Needs puppeteer-core (a devDependency: `npm ci`), nvim on PATH, and the browsers to test. A browser that is not
// installed is skipped. See TESTING.md for the BRAVE and FIREFOX variables and the Safari setup.
import { launch, available } from './driver.mjs';
import { cases } from './cases.mjs';
import './more.mjs';
import './links.mjs';
import './save.mjs';

const argv = process.argv.slice(2);
const only = argv.includes('--only') ? argv[argv.indexOf('--only') + 1] : null;
const shots = argv.includes('--shots') ? argv[argv.indexOf('--shots') + 1] : null;
const names = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--only' && argv[i - 1] !== '--shots');
const wanted = names.length ? names : ['brave', 'firefox', 'safari'];
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout after ${ms / 1000}s in ${what}`)), ms))]);

let failed = 0;
const summary = [], times = [];
for (const name of wanted) {
  if (!available[name]()) { console.log(`\n== ${name}: not installed, skipped`); summary.push([name, 'skipped']); continue; }
  console.log(`\n== ${name}`);
  let passed = 0, bad = 0;
  for (const c of cases) {
    if (only && !c.name.includes(only)) continue;
    let b;
    const t0 = Date.now();
    const results = [];
    const ok = (n, cond, detail) => results.push({ n, cond: !!cond, detail });
    try {
      b = await launch(name);
      await withTimeout(c.fn(b, ok), 90000, c.name);
      if (shots) await b.shot(`${shots}/${name}-${c.name.replace(/\W+/g, '-')}.png`).catch(() => {});
    } catch (e) {
      results.push({ n: `${c.name} threw`, cond: false, detail: String(e.message || e).slice(0, 300) });
    } finally { if (b) await b.close().catch(() => {}); }
    const s = (Date.now() - t0) / 1000;
    times.push([s, name, c.name]);
    const fails = results.filter(r => !r.cond);
    passed += results.length - fails.length; bad += fails.length;
    console.log(`${fails.length ? '✖' : '✔'} ${c.name} (${results.length - fails.length}/${results.length}) ${s.toFixed(1)}s`);
    for (const f of fails) console.log(`    ✖ ${f.n}${f.detail !== undefined ? '\n      ' + (typeof f.detail === 'string' ? f.detail : JSON.stringify(f.detail)).slice(0, 400) : ''}`);
  }
  summary.push([name, `${passed} passed, ${bad} failed`]);
  failed += bad;
}
console.log(`\nslowest of ${times.length} cases (${Math.round(times.reduce((a, t) => a + t[0], 0))}s in all):`);
for (const [s, name, what] of times.sort((a, b) => b[0] - a[0]).slice(0, 15)) console.log(`${s.toFixed(1).padStart(6)}s ${name.padEnd(8)}${what}`);
console.log('\n' + summary.map(([n, s]) => `${n.padEnd(8)} ${s}`).join('\n'));
process.exit(failed ? 1 : 0);
