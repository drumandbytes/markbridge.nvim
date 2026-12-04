// Regenerates docs/screenshots/*.png (and panes.gif, with ffmpeg) by driving a real page with puppeteer-core.
//   npm i --no-save puppeteer-core
//   BROWSER="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" node scripts/screenshots.mjs
// Needs nvim on PATH and any Chromium-based browser (BROWSER, or the first of the usual macOS/Linux paths).
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, copyFileSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'docs', 'screenshots');
const candidates = [process.env.BROWSER, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', '/usr/bin/google-chrome', '/usr/bin/chromium'];
const executablePath = candidates.find(p => p && existsSync(p));
if (!executablePath) throw new Error('no Chromium-based browser found: set BROWSER');

// A headless nvim with the plugin, previewing a copy of an example file; returns its page URL.
async function boot(files, open, ft) {
  const tmp = mkdtempSync(join(tmpdir(), 'markbridge-shots-'));
  for (const f of files) copyFileSync(join(root, 'examples', f), join(tmp, f));
  const doc = join(tmp, open);
  const sock = join(tmp, 'nvim.sock');
  const urlFile = join(tmp, 'url');
  writeFileSync(join(tmp, 'init.lua'), `
vim.opt.rtp:prepend('${root}')
vim.o.swapfile = false
vim.cmd 'runtime plugin/markbridge.lua'
require('markbridge').setup { port = 0, open = function(u) local f = io.open('${urlFile}', 'w'); f:write(u); f:close() end }
vim.cmd.edit('${doc}')
vim.bo.filetype = '${ft}'
require('markbridge').start()
`);
  const nvim = spawn('nvim', ['--headless', '--listen', sock, '-u', 'NONE', '-S', join(tmp, 'init.lua')], { stdio: 'ignore' });
  for (let i = 0; i < 50 && !existsSync(urlFile); i++) await sleep(100);
  return { tmp, doc, url: readFileSync(urlFile, 'utf8'), expr: e => execFileSync('nvim', ['--server', sock, '--remote-expr', e]).toString(), stop: () => { nvim.kill(); rmSync(tmp, { recursive: true, force: true }); } };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function run(scheme) {
const { doc, url, expr, stop } = await boot(['demo.md'], 'demo.md', 'markdown');
const browser = await puppeteer.launch({ executablePath, headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage();
const shot = async (name, opts = {}) => { await sleep(500); if (!opts.clip) await page.evaluate(() => scrollTo(0, 0)); await page.screenshot({ path: join(out, `${name}-${scheme}.png`), ...opts }); console.log('wrote', `${name}-${scheme}`); };
const load = async (_ignored, w = 1000, h = 760) => {
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
  await page.setViewport({ width: w, height: h, deviceScaleFactor: 2 });
  await page.goto(url, { waitUntil: 'networkidle0' });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(1200); // mermaid
};
const clip = async sel => { const b = await (await page.$(sel)).boundingBox(); return { x: Math.max(b.x - 16, 0), y: Math.max(b.y - 56, 0), width: b.width + 32, height: b.height + 80 }; };

try {
  await load(scheme); await shot('page', {});

  await load(scheme, 1000, 700);
  await page.hover('#doc > p'); await sleep(200);
  await page.click('#hnd > button'); await sleep(200);
  await shot('block-menu', {});
  await page.keyboard.press('Escape'); await page.mouse.click(900, 650);

  await load(scheme, 1000, 900);
  await page.click('td'); await sleep(300);
  const t = await clip('table'); await shot('table', { clip: t });

  await page.click('pre.mb-raw'); await sleep(300);
  const c = await clip('textarea.mb-raw-edit'); await shot('code-edit', { clip: c });

  await load(scheme, 1000, 700);
  await page.click('[data-f="help"]'); await sleep(300);
  await shot('help', {});

  await load(scheme, 1240, 760);
  await page.click('[data-f="lrow"]'); await sleep(600);
  await shot('md-source', {});

  // A disk conflict: in the buffer you reword the intro and tick a checklist item; on disk the same
  // item is reworded and a table row changes. The intro and the table merge, the checklist item conflicts.
  await load(scheme, 1000, 760);
  expr(`execute("call setline(8, 'We ship the editable preview next week, once the review is done.') | call setline(14, '- [x] Review the release notes')")`);
  writeFileSync(doc, readFileSync(doc, 'utf8').replace('- [ ] Review the release notes', '- [ ] Review the release notes with Ben').replace('Friday    |  Ana  |', 'Friday    |  Ben  |'));
  await sleep(1800);
  await page.click('[data-f="save"]'); await sleep(900);
  await shot('merge-dialog', {});
  // Resolve with both so the file is left consistent.
  await page.evaluate(() => { document.querySelector('#dlg input[value="both"]')?.click(); [...document.querySelectorAll('#dlg .row button')].find(b => /merge/i.test(b.textContent))?.click(); });
  await sleep(1200);

  await load(scheme, 390, 800); await shot('narrow', {});
} finally {
  await browser.close();
  stop();
}
}

// The HTML view: panes, tabs, live CSS. In light, also a short GIF of splitting and restyling (needs ffmpeg).
async function runHtml(scheme) {
  const { url, stop } = await boot(['demo.html', 'demo.css'], 'demo.html', 'html');
  const browser = await puppeteer.launch({ executablePath, headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  const shot = async name => { await sleep(500); await page.screenshot({ path: join(out, `${name}-${scheme}.png`) }); console.log('wrote', `${name}-${scheme}`); };
  const tab = async text => page.evaluate(t => { const r = [...document.querySelectorAll('.ptab')].find(x => x.textContent.includes(t)).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, text);
  const drag = async (a, b, frame) => {
    await page.mouse.move(a.x, a.y); await page.mouse.down();
    for (let i = 1; i <= 12; i++) { await page.mouse.move(a.x + (b.x - a.x) * i / 12, a.y + (b.y - a.y) * i / 12); await frame(); }
    await page.mouse.up(); await sleep(400); await frame();
  };
  const frames = [];
  const gif = scheme === 'light' && (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
  const dir = mkdtempSync(join(tmpdir(), 'markbridge-gif-'));
  const frame = async (n = 1) => { if (!gif) return; for (let i = 0; i < n; i++) { const f = join(dir, `f${String(frames.length).padStart(4, '0')}.png`); await page.screenshot({ path: f }); frames.push(f); } };
  try {
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
    await page.setViewport({ width: 1240, height: 720, deviceScaleFactor: gif ? 1 : 2 });
    await page.goto(url, { waitUntil: 'networkidle0' });
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: 'networkidle0' });
    await sleep(1500);
    await shot('html-view'); await frame(8);
    // stylesheet tab onto the lower edge of the preview: stacked panes
    const css = await tab('demo.css');
    const pane = await page.evaluate(() => { const r = document.querySelector('.pane').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.bottom - 24 }; });
    await drag(css, pane, frame); await frame(6);
    await shot('html-panes');
    // restyle live: the heading colour in the stylesheet
    const ta = await page.evaluateHandle(() => [...document.querySelectorAll('.ed textarea')].find(t => t.value.includes('7a2e12')));
    const box = await ta.asElement().boundingBox();
    await page.mouse.click(box.x + 40, box.y + 40);
    await page.evaluate(() => { const t = [...document.querySelectorAll('.ed textarea')].find(x => x.value.includes('7a2e12')); t.focus(); const i = t.value.indexOf('7a2e12'); t.setSelectionRange(i, i + 6); });
    await page.keyboard.type('1f6f4a', { delay: 60 }); await sleep(700); await frame(10);
    if (gif && frames.length) {
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '8', '-i', join(dir, 'f%04d.png'), '-vf', 'scale=900:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer:bayer_scale=4', join(out, 'panes.gif')]);
      console.log('wrote panes.gif');
    }
  } finally { await browser.close(); stop(); rmSync(dir, { recursive: true, force: true }); }
}

for (const scheme of ['light', 'dark']) { await run(scheme); await runHtml(scheme); }
