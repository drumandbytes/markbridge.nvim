// Real-browser end-to-end tests:
// node test/e2e/run.mjs [brave] [firefox] [safari] [--only <text>] [--part <i>/<n>] [--jobs <n>] [--shots <dir>]
// Needs puppeteer-core (a devDependency: `npm ci`), nvim on PATH, and the browsers to test. A browser that is not
// installed is skipped. See TESTING.md for the BRAVE and FIREFOX variables and the Safari setup.
import { availableParallelism } from 'node:os';
import { launch, available, screenLocked } from './driver.mjs';
import { cases } from './cases.mjs';
import './more.mjs';
import './links.mjs';
import './save.mjs';

const argv = process.argv.slice(2);
const flags = ['--only', '--shots', '--part', '--jobs'];
const flag = f => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : null);
const only = flag('--only'), shots = flag('--shots');
const [part, parts] = (flag('--part') || '1/1').split('/').map(Number);
if (!(part >= 1 && part <= parts)) throw new Error('--part takes <i>/<n>, with 1 <= i <= n');
const jobs = Number(flag('--jobs')) || Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));
const names = argv.filter((a, i) => !a.startsWith('--') && !flags.includes(argv[i - 1]));
const wanted = names.length ? names : ['brave', 'firefox', 'safari'];
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout after ${ms / 1000}s in ${what}`)), ms).unref())]);

let failed = 0;
const summary = [], times = [];

// One browser that takes cases off the queue until it is empty.
async function worker(name, queue, tally) {
  let browser;
  try {
    while (queue.length) {
      if (!browser?.alive()) browser = await launch(name);
      const c = queue.shift();
      if (!c) break; // other workers can empty the queue while the browser starts
      const t0 = Date.now();
      let b;
      const results = [];
      const ok = (n, cond, detail) => results.push({ n, cond: !!cond, detail });
      try {
        b = await browser.session();
        await withTimeout(c.fn(b, ok), 90000, c.name);
        if (shots) await b.shot(`${shots}/${name}-${c.name.replace(/\W+/g, '-')}.png`).catch(() => {});
      } catch (e) {
        results.push({ n: `${c.name} threw`, cond: false, detail: String(e.message || e).slice(0, 300) });
      } finally { if (b) await b.close().catch(() => {}); }
      const s = (Date.now() - t0) / 1000;
      times.push([s, name, c.name]);
      const fails = results.filter(r => !r.cond);
      tally.passed += results.length - fails.length; tally.bad += fails.length;
      // one write per case, so that parallel workers do not interleave
      console.log([`${fails.length ? '✖' : '✔'} ${c.name} (${results.length - fails.length}/${results.length}) ${s.toFixed(1)}s`,
        ...fails.map(f => `    ✖ ${f.n}${f.detail !== undefined ? '\n      ' + (typeof f.detail === 'string' ? f.detail : JSON.stringify(f.detail)).slice(0, 400) : ''}`),
        ...(fails.length && name === 'safari' && screenLocked() ? ['    ✖ the screen is locked: Safari cannot be driven then, so this is not a test result'] : []),
        ...(fails.length && browser.storageLost ? ['    ! Safari is losing localStorage (see the top of this run): this may not be a real failure'] : [])].join('\n'));
    }
  } finally { await browser?.close(); }
}

for (const name of wanted) {
  if (!available[name]()) { // a CI part must not pass by running nothing
    console.log(`\n== ${name}: not installed, skipped`); summary.push([name, 'skipped']); if (flag('--part')) failed++; continue;
  }
  const queue = cases.filter(c => (!only || c.name.includes(only)) && !c.skip?.includes(name)).filter((_, i) => i % parts === part - 1);
  const n = name === 'safari' ? 1 : Math.min(jobs, queue.length); // Safari has one keyboard focus
  console.log(`\n== ${name}: ${queue.length} cases${parts > 1 ? ` (part ${part}/${parts})` : ''}, ${n} at a time`);
  const tally = { passed: 0, bad: 0 };
  if (!queue.length) { console.log('✖ no cases to run'); tally.bad++; }
  await Promise.all(Array.from({ length: n }, () => worker(name, queue, tally).catch(e => { tally.bad++; console.log(`✖ ${name} did not start: ${e.message}`); })));
  if (queue.length) tally.bad++; // every worker gave up with cases left
  summary.push([name, `${tally.passed} passed, ${tally.bad} failed${queue.length ? `, ${queue.length} cases not run` : ''}`]);
  failed += tally.bad;
}
console.log(`\nslowest of ${times.length} cases (${Math.round(times.reduce((a, t) => a + t[0], 0))}s in all):`);
for (const [s, name, what] of times.sort((a, b) => b[0] - a[0]).slice(0, 15)) console.log(`${s.toFixed(1).padStart(6)}s ${name.padEnd(8)}${what}`);
console.log('\n' + summary.map(([n, s]) => `${n.padEnd(8)} ${s}`).join('\n'));
if (!times.length) console.log('✖ no cases ran');
process.exit(failed || !times.length ? 1 : 0);
