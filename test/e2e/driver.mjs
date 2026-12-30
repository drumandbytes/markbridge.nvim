// One small browser API for the e2e cases, implemented twice: puppeteer-core for Chromium and Firefox,
// and a bare W3C WebDriver client for Safari (safaridriver has no puppeteer support).
//   eval(fn, ...args)  run a function in the page, return its JSON result (fn may be async)
//   move/click(x, y)   viewport coordinates; click takes a count (2 = double click)
//   drag(x1, y1, x2, y2)   press, move in steps, release
//   type(text), press('Control+End')
import { spawn } from 'node:child_process';
import { writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MAC = process.platform === 'darwin';
export const MOD = MAC ? 'Meta' : 'Control';
const sleep = ms => new Promise(r => setTimeout(r, ms));

function find(env, candidates) {
  const c = [process.env[env], ...candidates].filter(Boolean);
  return c.find(p => existsSync(p));
}

// A throwaway Firefox from `npx @puppeteer/browsers install firefox@stable --path DIR` is found under $FIREFOX_DIR.
function firefoxBin() {
  const dir = process.env.FIREFOX_DIR;
  if (dir && existsSync(dir)) {
    const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]);
    const hit = walk(dir).find(p => /\/MacOS\/firefox$|\/firefox\/firefox$|\\firefox\.exe$/.test(p));
    if (hit) return hit;
  }
  return find('FIREFOX', ['/Applications/Firefox.app/Contents/MacOS/firefox', '/usr/bin/firefox']);
}

export const available = {
  brave: () => find('BRAVE', ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/brave-browser']),
  firefox: firefoxBin,
  safari: () => (MAC && existsSync('/usr/bin/safaridriver') ? '/usr/bin/safaridriver' : undefined),
};

async function puppeteerDriver(name) {
  const puppeteer = (await import('puppeteer-core')).default;
  const exe = available[name]();
  const browser = await puppeteer.launch(name === 'firefox'
    ? { browser: 'firefox', executablePath: exe, headless: true }
    : { executablePath: exe, headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1300, height: 800 });
  const logs = [];
  page.on('console', m => logs.push(m.text()));
  page.on('pageerror', e => logs.push('PAGEERROR ' + e.message));
  const keys = async (combo, fn) => { // 'Control+End' -> hold the modifiers, press the last key
    const parts = combo.split('+'), last = parts.pop();
    for (const k of parts) await page.keyboard.down(k);
    await fn(last);
    for (const k of parts.reverse()) await page.keyboard.up(k);
  };
  return {
    name, logs, consoleLogs: true,
    open: u => page.goto(u),
    block: async part => { await page.setRequestInterception(true); page.on('request', r => (r.url().includes(part) ? r.abort() : r.continue())); },
    reload: () => page.reload(),
    eval: (fn, ...a) => page.evaluate(fn, ...a),
    move: (x, y) => page.mouse.move(x, y),
    drag: async (x1, y1, x2, y2) => { await page.mouse.move(x1, y1); await page.mouse.down(); for (let i = 1; i <= 8; i++) { await page.mouse.move(x1 + (x2 - x1) * i / 8, y1 + (y2 - y1) * i / 8); await sleep(15); } await page.mouse.up(); },
    click: async (x, y, n = 1) => { for (let i = 1; i <= n; i++) { await page.mouse.click(x, y, { clickCount: i }); if (i < n) await sleep(30); } }, // one press per click: Blink counts double clicks itself on Linux
    type: t => page.keyboard.type(t),
    press: c => keys(c, k => page.keyboard.press(k)),
    shot: path => page.screenshot({ path }),
    close: () => browser.close(),
  };
}

const WD_KEYS = { Enter: '', End: '', Home: '', Escape: '', Tab: '', Backspace: '', Control: '', Meta: '', Shift: '', Alt: '', ArrowUp: '', ArrowDown: '' };

async function safariDriver() {
  const port = 4400 + Math.floor(Math.random() * 400);
  const drv = spawn('/usr/bin/safaridriver', ['-p', String(port)], { stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 40; i++) { try { if ((await fetch(base + '/status')).ok) break; } catch {} await sleep(250); }
  const req = async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await r.json();
    if (j.value && j.value.error) throw new Error(`${j.value.error}: ${j.value.message}`);
    return j.value;
  };
  let sid;
  try {
    sid = (await req('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari' } } })).sessionId;
  } catch (e) { drv.kill(); throw new Error('Safari did not start an automation session. Run `sudo safaridriver --enable`, and in Safari turn on Develop > Allow Remote Automation. (' + e.message + ')'); }
  const s = (m, p, b) => req(m, `/session/${sid}${p}`, b);
  await s('POST', '/window/rect', { width: 1300, height: 900 }).catch(() => {});
  const actions = (id, type, list) => s('POST', '/actions', { actions: [{ type, id, ...(type === 'pointer' ? { parameters: { pointerType: 'mouse' } } : {}), actions: list }] });
  const k = n => WD_KEYS[n] || n;
  const down = n => [{ type: 'keyDown', value: k(n) }, { type: 'keyUp', value: k(n) }];
  // Key actions go to the top-level context: when the focus sits in an iframe, step into it first.
  const inFocusedFrame = async fn => {
    const focused = await s('POST', '/execute/sync', { script: 'var a=document.activeElement; return a && a.localName === "iframe" ? a : null', args: [] });
    if (!focused) return fn();
    await s('POST', '/frame', { id: focused });
    try { return await fn(); } finally { await s('POST', '/frame/parent', {}); }
  };
  // Safari's synthetic key actions change the text inside a frame without any DOM event the page could react to.
  // Inserting through the editing command is what the browser itself does for typed text, and fires input.
  const type = async t => {
    const inFrame = await s('POST', '/execute/sync', { script: 'var a=document.activeElement; return !!a && a.localName === "iframe"', args: [] });
    if (!inFrame) return actions('kb', 'key', [...t].flatMap(down));
    return inFocusedFrame(() => s('POST', '/execute/sync', { script: 'return document.execCommand("insertText", false, arguments[0])', args: [t] }));
  };
  const press = combo => {
    const parts = combo.split('+'), last = parts.pop();
    return inFocusedFrame(() => actions('kb', 'key', [...parts.map(m => ({ type: 'keyDown', value: k(m) })), ...down(last), ...parts.reverse().map(m => ({ type: 'keyUp', value: k(m) }))]));
  };
  return {
    name: 'safari', logs: [], consoleLogs: false,
    open: u => s('POST', '/url', { url: u }),
    reload: () => s('POST', '/refresh', {}),
    eval: async (fn, ...a) => {
      const src = fn.toString();
      if (fn.constructor.name === 'AsyncFunction') {
        return s('POST', '/execute/async', { script: `var a=Array.prototype.slice.call(arguments),done=a.pop();(${src}).apply(null,a).then(done,function(e){done({__error:String(e)})})`, args: a });
      }
      return s('POST', '/execute/sync', { script: `return (${src}).apply(null, arguments)`, args: a });
    },
    move: (x, y) => actions('m', 'pointer', [{ type: 'pointerMove', x: Math.round(x), y: Math.round(y), origin: 'viewport', duration: 0 }]),
    drag: (x1, y1, x2, y2) => actions('m', 'pointer', [{ type: 'pointerMove', x: Math.round(x1), y: Math.round(y1), origin: 'viewport', duration: 0 }, { type: 'pointerDown', button: 0 }, ...Array.from({ length: 8 }, (_, i) => ({ type: 'pointerMove', x: Math.round(x1 + (x2 - x1) * (i + 1) / 8), y: Math.round(y1 + (y2 - y1) * (i + 1) / 8), origin: 'viewport', duration: 20 })), { type: 'pointerUp', button: 0 }]),
    click: (x, y, n = 1) => actions('m', 'pointer', [{ type: 'pointerMove', x: Math.round(x), y: Math.round(y), origin: 'viewport', duration: 0 }, ...Array.from({ length: n }, () => [{ type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }]).flat()]),
    type, press,
    shot: async path => writeFileSync(path, Buffer.from(await s('GET', '/screenshot'), 'base64')),
    close: async () => { try { await s('DELETE', ''); } catch {} drv.kill(); },
  };
}

export const launch = name => (name === 'safari' ? safariDriver() : puppeteerDriver(name));
export { sleep };
