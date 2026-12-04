// A real headless nvim with the plugin loaded and a set of files on disk; the cases drive it with --remote-expr.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function fixture(files, { open, ft = 'markdown', config = '' }) {
  const dir = mkdtempSync(join(tmpdir(), 'mb-e2e-'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  const sock = join(dir, '.sock'), urlFile = join(dir, '.url');
  writeFileSync(join(dir, '.init.lua'), `vim.opt.rtp:prepend('${ROOT}') vim.o.swapfile = false vim.cmd 'runtime plugin/markbridge.lua'
require('markbridge').setup { port = 0, open = function(u) local f = io.open('${urlFile}', 'w') f:write(u) f:close() end ${config} }
vim.cmd.edit('${join(dir, open)}') vim.bo.filetype = '${ft}' require('markbridge').start()`);
  const nvim = spawn('nvim', ['--headless', '--listen', sock, '-u', 'NONE', '-S', join(dir, '.init.lua')], { stdio: process.env.E2E_DEBUG ? 'inherit' : 'ignore' });
  for (let i = 0; i < 80 * (Number(process.env.E2E_SLOW) || 1) && !existsSync(urlFile); i++) await sleep(100);
  if (!existsSync(urlFile)) { nvim.kill(); throw new Error('nvim did not start the preview'); }
  const url = readFileSync(urlFile, 'utf8');
  const expr = e => execFileSync('nvim', ['--server', sock, '--remote-expr', e]).toString();
  return {
    dir, url, expr,
    port: new URL(url).port, token: new URL(url).searchParams.get('t'),
    lines: () => JSON.parse(expr(`json_encode(getline(1, '$'))`)),
    text: () => JSON.parse(expr(`json_encode(getline(1, '$'))`)).join('\n'),
    ex: cmd => expr(`execute(${JSON.stringify(cmd)})`),
    disk: name => readFileSync(join(dir, name), 'utf8'),
    write: (name, text) => writeFileSync(join(dir, name), text),
    stop: () => nvim.kill(),
  };
}
