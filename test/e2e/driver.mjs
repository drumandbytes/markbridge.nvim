// One small browser API for the e2e cases, implemented twice: puppeteer-core for Chromium and Firefox,
// and a bare W3C WebDriver client for Safari (safaridriver has no puppeteer support).
//   eval(fn, ...args)  run a function in the page, return its JSON result (fn may be async)
//   move/click(x, y)   viewport coordinates; click takes a count (2 = double click)
//   drag(x1, y1, x2, y2)   press, move in steps, release
//   type(text), press('Control+End')
import { createServer } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { appendFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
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

// One browser serves many cases: each session() is a private context with its own storage, cache and tabs.
async function puppeteerBrowser(name) {
  const puppeteer = (await import('puppeteer-core')).default;
  const exe = available[name]();
  const browser = await puppeteer.launch(name === 'firefox'
    ? { browser: 'firefox', executablePath: exe, headless: true, extraPrefsFirefox: { 'dom.disable_open_during_load': true } }
    : { executablePath: exe, headless: true, args: ['--no-sandbox'], ignoreDefaultArgs: ['--disable-popup-blocking'] });
  return { session: () => puppeteerSession(name, browser), alive: () => browser.connected, close: () => browser.close() };
}

async function puppeteerSession(name, browser) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1300, height: 800 });
  const logs = [];
  page.on('console', m => logs.push(m.text()));
  page.on('pageerror', e => logs.push('PAGEERROR ' + e.message));
  // the link question lives in a closed shadow root: keep a handle on it for the tests
  await page.evaluateOnNewDocument(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (o) { const r = attach.call(this, o); if (o.mode === 'closed') window.mbShade = r; return r; };
  });
  const keys = async (combo, fn) => { // 'Control+End' -> hold the modifiers, press the last key
    const parts = combo.split('+'), last = parts.pop();
    for (const k of parts) await page.keyboard.down(k);
    await fn(last);
    for (const k of parts.reverse()) await page.keyboard.up(k);
  };
  return {
    name, logs, consoleLogs: true,
    sibling: () => puppeteerSession(name, browser),
    open: u => page.goto(u),
    block: async part => { await page.setRequestInterception(true); page.on('request', r => (r.url().includes(part) ? r.abort() : r.continue())); },
    reload: () => page.reload(),
    eval: (fn, ...a) => page.evaluate(fn, ...a),
    move: (x, y) => page.mouse.move(x, y),
    drag: async (x1, y1, x2, y2) => { await page.mouse.move(x1, y1); await page.mouse.down(); for (let i = 1; i <= 8; i++) { await page.mouse.move(x1 + (x2 - x1) * i / 8, y1 + (y2 - y1) * i / 8); await sleep(15); } await page.mouse.up(); },
    click: (x, y, n = 1) => page.mouse.click(x, y, { count: n }),
    type: t => page.keyboard.type(t),
    modClick: async (x, y, key = MOD) => { await page.keyboard.down(key); await page.mouse.click(x, y); await page.keyboard.up(key); },
    press: c => keys(c, k => page.keyboard.press(k)),
    midClick: (x, y) => page.mouse.click(x, y, { button: 'middle' }),
    wheel: async (x, y, deltaY) => { await page.mouse.move(x, y); await page.mouse.wheel({ deltaY }); },
    front: () => page.bringToFront(), // a followed link opened a tab over this one
    tabs: async () => (await context.pages()).length,
    shot: path => page.screenshot({ path }),
    close: () => context.close(),
  };
}

const WD_KEYS = { Enter: '', End: '', Home: '', Escape: '', Tab: '', Backspace: '', Control: '', Meta: '', Shift: '', Alt: '', ArrowUp: '', ArrowDown: '' };

// A locked screen gives Safari's window no focus: typing and saving then fail all over the place.
export const screenLocked = () => {
  try { return MAC && /CGSSessionScreenIsLocked<\/key>\s*<true/.test(execFileSync('/usr/sbin/ioreg', ['-n', 'Root', '-d1', '-a'], { encoding: 'utf8' })); } catch { return false; }
};

const slowLaunch = e => e.message.includes('session not created') && e.message.includes('timed out while connecting to a Safari instance');

async function safariBrowser() {
  if (screenLocked()) throw new Error('the screen is locked, and Safari cannot be driven then: unlock it and run again');
  const start = async () => {
    const port = 4400 + Math.floor(Math.random() * 400);
    // --diagnose logs to ~/Library/Logs/com.apple.WebDriver/, which ci.yml uploads
    // SAFARIDRIVER: a stand-in for test/safari-start.test.js
    const drv = spawn(process.env.SAFARIDRIVER || '/usr/bin/safaridriver', ['-p', String(port), ...(process.env.CI ? ['--diagnose'] : [])], { stdio: 'ignore' });
    const base = `http://127.0.0.1:${port}`;
    let up = false;
    for (let i = 0; i < 400 && !up; i++) { try { up = (await fetch(base + '/status')).ok; } catch {} if (!up) await sleep(25); }
    if (!up) { drv.kill(); throw new Error('safaridriver did not start'); }
    return { drv, base };
  };
  const probe = async () => {
    const d = await start();
    try { return { ...d, storageLost: await losesStorage(d.drv, d.base) }; } catch (e) {
      // Safari allows one session at a time: let this driver exit before another starts.
      const gone = d.drv.exitCode !== null || d.drv.signalCode !== null || new Promise(r => d.drv.once('exit', r));
      d.drv.kill();
      await Promise.race([gone, new Promise(r => setTimeout(r, 2000).unref())]);
      throw e;
    }
  };
  // A CI runner's first Safari launch can outlast safaridriver's wait: retry that one error once, with a new driver.
  const { drv, base, storageLost } = await probe().catch(e => {
    if (!slowLaunch(e)) throw e;
    console.log(`::warning::Safari did not start, trying once more with a new safaridriver: ${e.message.replace(/\s+/g, ' ')}`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'safari_retried=true\n');
    return probe();
  });
  if (storageLost) console.log('! Safari is losing localStorage between script calls: the page then redraws on every poll, so focus and\n  "remembered" cases fail. Quit Safari, run `pkill safaridriver`, and run again.');
  return { session: () => safariSession(drv, base), alive: () => !drv.killed && drv.exitCode === null && drv.signalCode === null, close: () => drv.kill(), storageLost };
}

async function losesStorage(drv, base) {
  const srv = createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end('<p>storage check</p>'); }).listen(0, '127.0.0.1');
  let b;
  try {
    b = await safariSession(drv, base);
    await b.open(`http://127.0.0.1:${srv.address().port}/`);
    await b.eval(() => localStorage.setItem('mb-check', '1'));
    return (await b.eval(() => localStorage.getItem('mb-check'))) !== '1';
  } finally { await b?.close(); srv.closeAllConnections(); srv.close(); }
}

async function safariSession(drv, base) {
  const req = async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await r.json();
    if (j.value && j.value.error) throw new Error(`${j.value.error}: ${j.value.message}`);
    return j.value;
  };
  let sid;
  try {
    sid = (await req('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari' } } })).sessionId;
  } catch (e) {
    const advice = slowLaunch(e) ? '' : ' Run `sudo safaridriver --enable`, and in Safari turn on Develop > Allow Remote Automation.';
    throw new Error(`Safari did not start an automation session.${advice} (${e.message})`);
  }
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
    midClick: (x, y) => actions('m', 'pointer', [{ type: 'pointerMove', x: Math.round(x), y: Math.round(y), origin: 'viewport', duration: 0 }, { type: 'pointerDown', button: 1 }, { type: 'pointerUp', button: 1 }]),
    modClick: async (x, y, mod = MOD) => {
      const key = type => actions('kb', 'key', [{ type, value: k(mod) }]);
      await key('keyDown');
      await actions('m', 'pointer', [{ type: 'pointerMove', x: Math.round(x), y: Math.round(y), origin: 'viewport', duration: 0 }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }]);
      await key('keyUp');
    },
    shot: async path => writeFileSync(path, Buffer.from(await s('GET', '/screenshot'), 'base64')),
    // Safari allows one session at a time: one that will not close takes the driver with it, and the next case starts another
    close: async () => { try { await s('DELETE', ''); } catch { drv.kill(); } },
  };
}

export const launch = name => (name === 'safari' ? safariBrowser() : puppeteerBrowser(name));
export { sleep };
