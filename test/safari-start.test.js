// The Safari start-up of the e2e driver, against a stand-in safaridriver: no browser is opened.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TIMEOUT = 'Could not create a session: The session timed out while connecting to a Safari instance.';

// Each driver logs its pid and arguments; the first STUB_FAILS session requests, over all drivers, are refused.
const stub = `#!${process.execPath}
const fs = require('fs'), log = __dirname + '/log';
fs.appendFileSync(log, 'driver ' + process.pid + ' ' + process.argv.slice(2).join(' ') + '\\n');
// Slow to stop, so that a second driver started without the wait shows up in the log before 'stopped'.
process.on('SIGTERM', () => setTimeout(() => { fs.appendFileSync(log, 'stopped\\n'); process.exit(); }, 100));
require('http').createServer((q, r) => {
  let value = null;
  if (q.method === 'POST' && q.url === '/session') {
    fs.appendFileSync(log, 'session\\n');
    const n = fs.readFileSync(log, 'utf8').split('session\\n').length - 1;
    value = n > Number(process.env.STUB_FAILS) ? { sessionId: 's' } : { error: 'session not created', message: process.env.STUB_MESSAGE };
  } else if (q.url.endsWith('/execute/sync')) value = '1';
  r.end(JSON.stringify({ value }));
}).listen(Number(process.argv[3]), '127.0.0.1');
`;

async function start(t, fails, message = TIMEOUT) {
  const { launch, screenLocked } = await import('./e2e/driver.mjs');
  if (screenLocked()) return t.skip('the screen is locked');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-safaridriver-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'safaridriver'), stub, { mode: 0o755 });
  const env = { SAFARIDRIVER: path.join(dir, 'safaridriver'), CI: 'true', STUB_FAILS: String(fails), STUB_MESSAGE: message, GITHUB_OUTPUT: path.join(dir, 'output') };
  const old = Object.keys(env).map(k => [k, process.env[k]]);
  Object.assign(process.env, env);
  const logged = t.mock.method(console, 'log', () => {});
  let browser, error;
  try { browser = await launch('safari'); } catch (e) { error = e.message; } finally {
    for (const [k, v] of old) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  await browser?.close();
  const log = fs.readFileSync(path.join(dir, 'log'), 'utf8').split('\n');
  const output = fs.existsSync(env.GITHUB_OUTPUT) ? fs.readFileSync(env.GITHUB_OUTPUT, 'utf8') : '';
  const drivers = log.filter(l => l.startsWith('driver '));
  const alive = pid => { try { return process.kill(pid, 0); } catch { return false; } };
  const pids = drivers.map(l => Number(l.split(' ')[1]));
  // A driver left running would also keep this test file from exiting.
  t.after(() => pids.filter(alive).forEach(pid => process.kill(pid)));
  assert.ok(drivers.every(l => l.endsWith('--diagnose')), drivers.join());
  for (let i = 0; i < 40 && pids.some(alive); i++) await new Promise(r => setTimeout(r, 25));
  assert.deepStrictEqual(pids.filter(alive), [], 'every driver is stopped');
  const order = log.map(l => l.split(' ')[0]).filter(w => w === 'driver' || w === 'stopped');
  return { error, output, order, drivers: drivers.length, warnings: logged.mock.calls.map(c => c.arguments[0]).filter(l => l.startsWith('::warning::')) };
}

test('a slow first Safari launch gets one more driver, with a warning', async t => {
  const r = await start(t, 1);
  if (!r) return;
  assert.strictEqual(r.error, undefined);
  assert.strictEqual(r.drivers, 2);
  assert.deepStrictEqual(r.order.slice(0, 3), ['driver', 'stopped', 'driver']);
  assert.strictEqual(r.warnings.length, 1);
  assert.strictEqual(r.output, 'safari_retried=true\n');
  assert.match(r.warnings[0], /timed out while connecting/);
});

test('a second slow launch fails, without the setup advice', async t => {
  const r = await start(t, 2);
  if (!r) return;
  assert.strictEqual(r.drivers, 2);
  assert.strictEqual(r.warnings.length, 1);
  assert.strictEqual(r.output, 'safari_retried=true\n');
  assert.match(r.error, /timed out while connecting/);
  assert.doesNotMatch(r.error, /--enable/);
});

test('any other session error fails at once, with the setup advice', async t => {
  const r = await start(t, 1, 'Could not create a session: remote automation is off.');
  if (!r) return;
  assert.strictEqual(r.drivers, 1);
  assert.strictEqual(r.warnings.length, 0);
  assert.strictEqual(r.output, '');
  assert.match(r.error, /--enable/);
});
