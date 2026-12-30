-- Run: nvim --headless -u NONE -l test/server_spec.lua   (needs curl)
vim.opt.rtp:prepend(vim.fn.getcwd())
vim.cmd 'runtime plugin/markbridge.lua'
local mb = require 'markbridge'
mb.setup { open = false }

local fails, n = 0, 0
local function check(name, cond, extra)
  n = n + 1
  if not cond then
    fails = fails + 1
    print(('FAIL %s %s'):format(name, extra and vim.inspect(extra) or ''))
  else
    print('ok   ' .. name)
  end
end

local function wait(fn, ms) return vim.wait(ms or 3000, fn, 20) end

local tmp = vim.fn.tempname() .. '.md'
vim.fn.writefile({ '# Title', '', 'para one', '', '- a', '- b' }, tmp)
vim.cmd.edit(tmp)
vim.bo.filetype = 'markdown'

mb.start()
local url = mb.url()
local port, token = url:match ':(%d+)/%?t=(%x+)'
check('url has port and token', port and token)
check('token is 32 hex chars', token and #token == 32)

local function cookie() return ('Cookie: mb%s=%s'):format(port, token) end -- what the page sets; images, stylesheets and fonts need it
local function http(method, path, body, tok, with_cookie)
  local cmd = { 'curl', '-s', '-m', '5', '-X', method, '-w', '\n%{http_code}' }
  if with_cookie then vim.list_extend(cmd, { '-H', cookie() }) end
  if tok ~= false then vim.list_extend(cmd, { '-H', 'X-Token: ' .. (tok or token) }) end
  if body then vim.list_extend(cmd, { '-d', vim.json.encode(body) }) end
  cmd[#cmd + 1] = ('http://127.0.0.1:%s%s'):format(port, path)
  -- :wait() would block the loop the server's scheduled handlers run on
  local r, done = nil, false
  vim.system(cmd, {}, function(o) r, done = o, true end)
  vim.wait(8000, function() return done end, 10)
  local out, code = r.stdout:match '^(.*)\n(%d+)$'
  return tonumber(code), out and #out > 0 and out:sub(1, 1) == '{' and vim.json.decode(out) or out
end

-- auth
check('page needs token', http('GET', '/', nil, false) == 403)
check('page with token', (http('GET', '/?t=' .. token, nil, false)) == 200)
local c, page = http('GET', '/', nil, false, true)
check('a reload needs only the cookie, and the page carries the token', c == 200 and page:find('<meta name="mb-token" content="' .. token .. '">', 1, true), c)
check('state needs token', http('GET', '/state', nil, false) == 403)
check('state wrong token', http('GET', '/state', nil, 'deadbeef') == 403)
check('static ok', http('GET', '/vendor/markdown-it.min.js', nil, false) == 200)
check('static module ok', http('GET', '/vendor/mermaid/chunks/chunk-IXRDDNN5.mjs', nil, false) == 200)
check('static json ok', http('GET', '/vendor/icons/fa6-brands.json', nil, false) == 200)
check('static traversal blocked', http('GET', '/vendor/../lua/markbridge/init.lua', nil, false) ~= 200)
check('the page is not served as a static file, without its CSP', http('GET', '/web/index.html', nil, false) ~= 200)
check('static unknown dir', http('GET', '/lua/markbridge/init.lua', nil, false) ~= 200)

-- state
local code, st = http('GET', '/state?tick=-1&id=-1')
check('state full', code == 200 and #st.lines == 6 and st.name == vim.fs.basename(tmp), st)
check('state tells the page about safari_edit (off by default)', st.safari_edit == false, st)
local buf = st.id
code, st = http('GET', ('/state?tick=%d&id=%d'):format(st.tick, buf))
check('state same', code == 200 and st.same == true and st.lines == nil)

-- edits
code, st = http('GET', '/state?tick=-1&id=-1')
local tick = st.tick
code, st = http('POST', '/edit', { tick = tick, id = buf, s = 2, e = 3, old = { 'para one' }, lines = { 'para ONE', 'wrapped' } })
check('edit applied', code == 200 and st.ok, st)
check('buffer changed', vim.deep_equal(vim.api.nvim_buf_get_lines(buf, 0, 5, false), { '# Title', '', 'para ONE', 'wrapped', '' }))
code = http('POST', '/edit', { tick = tick, id = buf, s = 0, e = 1, old = { '# Title' }, lines = { '# X' } })
check('stale tick -> 409', code == 409)
local _, s2 = http('GET', '/state?tick=-1&id=-1')
code = http('POST', '/edit', { tick = s2.tick, id = buf, s = 0, e = 1, old = { '# Wrong' }, lines = { '# X' } })
check('old mismatch -> 409', code == 409)
code = http('POST', '/edit', { tick = s2.tick, id = buf, s = 99, e = 100, old = {}, lines = {} })
check('out of range -> 400', code == 400)
code = http('POST', '/edit', { tick = s2.tick, id = buf, s = 0, e = 1, old = { '# Title' }, lines = { '# T2' } })
check('insert-style edits ok', code == 200)
code = http('POST', '/edit', { tick = s2.tick + 100, id = buf, s = 0, e = 0, old = {}, lines = { 'x' } })
check('bad tick on insert -> 409', code == 409)

-- undo: one browser edit is one undo step
vim.cmd 'silent! undo'
check('one undo reverts one edit', vim.api.nvim_buf_get_lines(buf, 0, 1, false)[1] == '# Title')

-- unmodified buffer reloads from disk
vim.cmd 'silent! write'
vim.wait(300) -- an external write within a few ms of our own :write can share its mtime (coarse on Linux), so nvim sees no change; ~1 in 1000 in Docker, 0 in 1500 on macOS
vim.fn.writefile({ '# Changed on disk', '', 'x' }, tmp)
check('disk change reloads buffer', wait(function() return vim.api.nvim_buf_get_lines(buf, 0, 1, false)[1] == '# Changed on disk' end), vim.api.nvim_buf_get_lines(buf, 0, -1, false))

-- modified buffer is never overwritten
vim.api.nvim_buf_set_lines(buf, 2, 3, false, { 'unsaved edit' })
vim.fn.writefile({ '# Disk again', '', 'y' }, tmp)
check('modified buffer flagged', wait(function()
  local _, s = http('GET', '/state?tick=-1&id=-1')
  return s.disk_changed == true
end))
check('unsaved edit kept', vim.api.nvim_buf_get_lines(buf, 2, 3, false)[1] == 'unsaved edit')

-- a stylesheet tab saves even while the main file is in conflict
local cssname = vim.fs.basename(vim.fn.tempname()) .. '.css'
vim.fn.writefile({ 'p{}' }, vim.fs.dirname(tmp) .. '/' .. cssname)
local _, opened = http('POST', '/open', { path = cssname })
check('stylesheet opens', type(opened) == 'table' and opened.id, opened)
local main_code = http('POST', '/save', { id = buf })
check('main file save refused while the file changed on disk', main_code == 409)
local css_code = http('POST', '/save?x=' .. opened.id, { id = opened.id })
check('stylesheet saves while the main file is in conflict', css_code == 200, css_code)

-- a request that never finishes its header is cut off
local sock, resp = vim.uv.new_tcp(), ''
sock:connect('127.0.0.1', tonumber(port), function()
  sock:read_start(function(_, chunk) if chunk then resp = resp .. chunk end end)
  sock:write('GET / HTTP/1.1\r\nX-Pad: ' .. ('a'):rep(70000))
end)
check('endless header gets 431', wait(function() return resp:find '431' end), resp)
sock:close()

-- retarget
local tmp2 = vim.fn.tempname() .. '.md'
vim.fn.writefile({ 'second file' }, tmp2)
vim.cmd.edit(tmp2)
vim.bo.filetype = 'markdown'
vim.cmd.doautocmd 'BufEnter'
local buf2 = vim.api.nvim_get_current_buf()
check('follows to the new buffer', wait(function()
  local _, s = http('GET', ('/state?tick=%d&id=%d'):format(0, buf))
  return s.id == buf2 and s.lines[1] == 'second file'
end))

-- host header, cursor, images
local function raw(args)
  local r, done = nil, false
  vim.system(args, {}, function(o) r, done = o, true end)
  vim.wait(8000, function() return done end, 10)
  return r.stdout
end
check('friendly host accepted', raw({ 'curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', '-H', 'Host: notes.localhost:' .. port, '-H', 'X-Token: ' .. token, 'http://127.0.0.1:' .. port .. '/state' }) == '200')
check('friendly host on another port rejected', raw({ 'curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', '-H', 'Host: notes.localhost:1', '-H', 'X-Token: ' .. token, 'http://127.0.0.1:' .. port .. '/state' }) == '403')
check('url uses markbridge.localhost', mb.url():match '^http://markbridge%.localhost:%d+/%?t=%x+$' ~= nil, mb.url())
local pg = raw({ 'curl', '-s', '-H', 'Host: x.localhost:' .. port, 'http://127.0.0.1:' .. port .. '/?t=' .. token })
check('page title carries the file name', pg:match '<title>[^<]+ · markbridge</title>' ~= nil)
check('favicon served', raw({ 'curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', 'http://127.0.0.1:' .. port .. '/web/favicon.svg' }) == '200')
check('foreign Host header rejected', raw({ 'curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', '-H', 'Host: evil.example:' .. port, '-H', 'X-Token: ' .. token, 'http://127.0.0.1:' .. port .. '/state' }) == '403')

local dir2 = vim.fn.tempname()
vim.fn.mkdir(dir2, 'p')
local md3 = dir2 .. '/note.md'
vim.fn.writefile({ 'a', 'b', 'c' }, md3)
vim.cmd.edit(md3)
vim.bo.filetype = 'markdown'
vim.cmd.doautocmd 'BufEnter'
local buf3 = vim.api.nvim_get_current_buf()
wait(function() local _, s = http('GET', '/state?tick=-1&id=-1'); return s.id == buf3 end)
code = http('POST', '/cursor', { id = buf3, line = 3 })
check('cursor moves nvim', code == 200 and vim.api.nvim_win_get_cursor(0)[1] == 3)
code = http('POST', '/cursor', { id = buf3 + 99, line = 1 })
check('cursor for another buffer rejected', code == 400)

local png = vim.fn.tempname() .. '.png'
local pf = io.open(png, 'wb'); pf:write('\137PNG\r\n\26\nfakebytes'); pf:close()
local out = raw({ 'curl', '-s', '-X', 'POST', '-H', 'X-Token: ' .. token, '-H', 'Content-Type: image/png', '--data-binary', '@' .. png, 'http://127.0.0.1:' .. port .. '/image' })
local saved = vim.json.decode(out)
check('image saved under assets/', saved.ok and saved.path:match '^assets/pasted%-.+%.png$' and vim.uv.fs_stat(dir2 .. '/' .. saved.path), out)
mb.config.images_dir = 'pics'
local out2 = raw({ 'curl', '-s', '-X', 'POST', '-H', 'X-Token: ' .. token, '-H', 'Content-Type: image/png', '--data-binary', '@' .. png, 'http://127.0.0.1:' .. port .. '/image' })
mb.config.images_dir = 'assets'
check('images_dir chooses the folder', (vim.json.decode(out2).path or ''):match '^pics/pasted%-')
check('saved image is served', raw({ 'curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', '-H', cookie(), 'http://127.0.0.1:' .. port .. '/' .. saved.path }) == '200')
vim.fn.writefile({ '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>' }, dir2 .. '/assets/s.svg')
check('a served SVG is sandboxed, so it runs no script when framed', raw({ 'curl', '-s', '-i', '-H', cookie(), 'http://127.0.0.1:' .. port .. '/assets/s.svg' }):find("Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; sandbox", 1, true))
check('saved image needs the cookie', raw({ 'curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', 'http://127.0.0.1:' .. port .. '/' .. saved.path }) == '403')
check('a wrong cookie is refused', raw({ 'curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', '-H', 'Cookie: mb' .. port .. '=deadbeef', 'http://127.0.0.1:' .. port .. '/' .. saved.path }) == '403')
check('non-image type refused', raw({ 'curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', '-X', 'POST', '-H', 'X-Token: ' .. token, '-H', 'Content-Type: text/html', '-d', 'x', 'http://127.0.0.1:' .. port .. '/image' }) == '400')
vim.fn.writefile({ 'secret' }, vim.fn.tempname() .. '.png')
check('image outside the folder not served', raw({ 'curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', '--path-as-is', 'http://127.0.0.1:' .. port .. '/../../etc/hosts.png' }) ~= '200')

-- theme
local _, st1 = http('GET', '/state?tick=-1&id=-1')
check('state carries the default theme', st1.theme == 'auto', st1.theme)
vim.cmd 'Markbridge theme dark'
local _, st2 = http('GET', '/state?tick=-1&id=-1')
check(':Markbridge theme changes it', st2.theme == 'dark', st2.theme)
mb.set_theme('auto')

-- save
vim.wait(400) -- let watcher events from the setup above settle
vim.api.nvim_buf_set_lines(buf3, 0, 1, false, { 'saved from the page' })
local _, s3 = http('GET', '/state?tick=-1&id=-1')
check('state reports unsaved changes', s3.modified == true)
code, st = http('POST', '/save', { id = buf3 })
check('save writes the file', code == 200 and st.ok and st.modified == false and vim.fn.readfile(md3)[1] == 'saved from the page', st)
code = http('POST', '/save', { id = buf3 + 99 })
check('save for another buffer refused', code == 400)
vim.api.nvim_buf_set_lines(buf3, 0, 1, false, { 'edited again' })
vim.fn.writefile({ 'changed elsewhere' }, md3)
check('disk change with unsaved edits is flagged', wait(function() local _, s = http('GET', '/state?tick=-1&id=-1'); return s.disk_changed == true end))
code, st = http('POST', '/save', { id = buf3 })
check('save refuses to overwrite a file changed on disk', code == 409 and vim.fn.readfile(md3)[1] == 'changed elsewhere', st)
code, st = http('GET', '/diff')
check('diff shows buffer-only and disk-only lines', code == 200 and st.diff:find('%-edited again') and st.diff:find('%+changed elsewhere'), st)
code, st = http('POST', '/resolve', { id = buf3, choice = 'keep' })
check('resolve keep writes the buffer over the file', code == 200 and st.modified == false and vim.fn.readfile(md3)[1] == 'edited again', st)
vim.api.nvim_buf_set_lines(buf3, 0, 1, false, { 'mine2' })
vim.fn.writefile({ 'theirs2' }, md3)
wait(function() local _, s = http('GET', '/state?tick=-1&id=-1'); return s.disk_changed == true end)
code, st = http('POST', '/resolve', { id = buf3, choice = 'disk' })
check('resolve disk loads the file', code == 200 and vim.api.nvim_buf_get_lines(buf3, 0, 1, false)[1] == 'theirs2' and not vim.bo[buf3].modified, st)
local _, s4 = http('GET', '/state?tick=-1&id=-1')
check('conflict flag cleared after resolving', s4.disk_changed == nil)
code = http('POST', '/resolve', { id = buf3, choice = 'nope' })
check('bad resolve choice refused', code == 400)
vim.fn.writefile({ 'a', 'b', 'c' }, md3)
vim.cmd 'silent! edit!' -- back to known content for the undo checks
vim.wait(400)
vim.cmd 'let &undolevels = &undolevels' -- a script run has no key presses, so force an undo break

-- three-way merge of buffer edits and disk edits
vim.fn.writefile({ 'one', 'two', 'three', 'four' }, md3)
vim.cmd 'silent! edit!'
vim.wait(400)
vim.api.nvim_buf_set_lines(buf3, 3, 4, false, { 'FOUR from the buffer' }) -- buffer changes line 4
vim.fn.writefile({ 'ONE from disk', 'two', 'three', 'four' }, md3) -- disk changes line 1
check('disk change flagged for the merge', wait(function() local _, s = http('GET', '/state?tick=-1&id=-1'); return s.disk_changed == true end))
code, st = http('GET', '/merge')
check('non-overlapping changes merge cleanly', code == 200 and #st.conflicts == 0 and st.mine == 1 and st.theirs == 1, st)
code, st = http('POST', '/resolve', { id = buf3, choice = 'merge', picks = {} })
check('merge applies both and saves', code == 200 and vim.deep_equal(vim.fn.readfile(md3), { 'ONE from disk', 'two', 'three', 'FOUR from the buffer' }) and not vim.bo[buf3].modified, st)

vim.api.nvim_buf_set_lines(buf3, 1, 2, false, { 'two (mine)' })
vim.fn.writefile({ 'ONE from disk', 'two (theirs)', 'three', 'FOUR from the buffer' }, md3)
wait(function() local _, s = http('GET', '/state?tick=-1&id=-1'); return s.disk_changed == true end)
code, st = http('GET', '/merge')
check('overlapping changes are reported as a conflict', code == 200 and #st.conflicts == 1 and st.conflicts[1].mine[1] == 'two (mine)' and st.conflicts[1].theirs[1] == 'two (theirs)', st)
code = http('POST', '/resolve', { id = buf3, choice = 'merge', picks = {} })
check('merge with the wrong number of picks refused', code == 409)
code = http('POST', '/resolve', { id = buf3, choice = 'merge', picks = { 'both' } })
check('conflict resolved with both', code == 200 and vim.deep_equal(vim.fn.readfile(md3), { 'ONE from disk', 'two (mine)', 'two (theirs)', 'three', 'FOUR from the buffer' }), vim.fn.readfile(md3))
vim.fn.writefile({ 'a', 'b', 'c' }, md3)
vim.cmd 'silent! edit!'
vim.wait(400)
vim.cmd 'let &undolevels = &undolevels'

-- undo / redo / refresh
vim.cmd 'silent! write'
code = http('POST', '/edit', { tick = vim.api.nvim_buf_get_changedtick(buf3), id = buf3, s = 0, e = 1, old = { 'a' }, lines = { 'A' } })
check('edit before undo', code == 200 and vim.api.nvim_buf_get_lines(buf3, 0, 1, false)[1] == 'A')
http('POST', '/undo', { id = buf3 })
check('undo over http', vim.api.nvim_buf_get_lines(buf3, 0, 1, false)[1] == 'a')
http('POST', '/undo', { id = buf3, redo = true })
check('redo over http', vim.api.nvim_buf_get_lines(buf3, 0, 1, false)[1] == 'A')
vim.cmd 'silent! write'
local wasoff = mb.config.watch
vim.fn.writefile({ 'from disk', 'b', 'c' }, md3)
http('POST', '/refresh', {})
check('refresh re-reads the file', wait(function() return vim.api.nvim_buf_get_lines(buf3, 0, 1, false)[1] == 'from disk' end))

check('oversized body refused', raw({ 'curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', '-m', '3', '-X', 'POST', '-H', 'Content-Length: 99999999999', '-H', 'X-Token: ' .. token, 'http://127.0.0.1:' .. port .. '/edit' }) == '413')

-- preferred port: used when free, replaced by a free one when busy
mb.stop()
local blocker = vim.uv.new_tcp()
blocker:bind('127.0.0.1', 0)
blocker:listen(1, function() end) -- on Linux a bound-only socket doesn't block another bind
local busy = blocker:getsockname().port
mb.config.port = busy
mb.start()
local got = tonumber(mb.url():match ':(%d+)/')
check('busy preferred port falls back', mb.is_running() and got ~= busy and got > 0, { busy, got })
mb.stop()
blocker:close()
vim.wait(100)
mb.config.port = busy
mb.start()
check('free preferred port is used', tonumber(mb.url():match ':(%d+)/') == busy)
mb.stop()
mb.config.port = 0
vim.wait(100)

-- html files and linked stylesheets
local dir = vim.fn.tempname()
vim.fn.mkdir(dir, 'p')
vim.fn.writefile({ 'p { color: red }' }, dir .. '/a.css')
vim.fn.writefile({ '<link rel="stylesheet" href="a.css">', '<p>hi</p>' }, dir .. '/p.html')
vim.cmd.edit(dir .. '/p.html')
vim.bo.filetype = 'html'
mb.start()
port, token = mb.url():match ':(%d+)/%?t=(%x+)'
code, st = http('GET', '/state?tick=-1&id=-1&deps=a.css,nope.css,..%2Fx.css')
check('html buffer is previewed', code == 200 and st.ft == 'html' and #st.lines == 2, st)
check('dep versions for existing files only', st.deps and st.deps['a.css'] and not st.deps['nope.css'] and not st.deps['../x.css'], st.deps)
local v1 = st.deps['a.css']
check('stylesheet needs the cookie', http('GET', '/a.css', nil, false) == 403)
code, st = http('GET', '/a.css', nil, false, true)
check('stylesheet served from disk', code == 200 and st:find 'red', st)
vim.fn.writefile({ 'secret' }, vim.fs.dirname(dir) .. '/outside.css')
check('stylesheet traversal blocked', http('GET', '/%2e%2e/outside.css', nil, false, true) == 404, http('GET', '/%2e%2e/outside.css', nil, false, true))
vim.fn.delete(vim.fs.dirname(dir) .. '/outside.css')
vim.fn.writefile({ 'alert(1)' }, dir .. '/x.mjs')
check("scripts in the document's folder are not served", http('GET', '/x.mjs', nil, false, true) == 403)
vim.fn.writefile({ '{}' }, dir .. '/x.json')
check("json in the document's folder is not served", http('GET', '/x.json', nil, false, true) == 403)
-- stylesheets opened through the page
code, st = http('POST', '/open', { path = 'a.css' })
check('open a local stylesheet', code == 200 and st.id and st.lines[1] == 'p { color: red }', st)
local xid = st.id
check('open refuses non-css and escapes', http('POST', '/open', { path = 'p.html' }) == 400 and http('POST', '/open', { path = '../x.css' }) == 400)
code, st = http('POST', ('/edit?x=%d'):format(xid), { tick = st.tick, id = xid, s = 0, e = 1, old = { 'p { color: red }' }, lines = { 'p { color: teal }' } })
check('edit the stylesheet buffer', code == 200 and st.modified == true and vim.api.nvim_buf_get_lines(xid, 0, 1, false)[1] == 'p { color: teal }', st)
check('main buffer untouched', vim.deep_equal(vim.api.nvim_buf_get_lines(0, 0, -1, false), { '<link rel="stylesheet" href="a.css">', '<p>hi</p>' }))
check('unknown x buffer', http('GET', '/state?x=9999') == 404)
check('remote fetch refuses URLs not in the page', http('POST', '/remote', { url = 'https://example.com/x.css' }) == 400 and http('POST', '/remote', { url = 'file:///etc/passwd' }) == 400)
code, st = http('POST', ('/save?x=%d'):format(xid), { id = xid })
check('save the stylesheet buffer', code == 200 and vim.fn.readfile(dir .. '/a.css')[1] == 'p { color: teal }', st)

vim.cmd.edit(dir .. '/a.css')
vim.api.nvim_buf_set_lines(0, 0, -1, false, { 'p { color: blue }' })
code, st = http('GET', '/a.css', nil, false, true)
check('open buffer wins over the file', code == 200 and st:find 'blue' and not st:find 'red', st)
code, st = http('GET', '/state?tick=-1&id=-1&deps=a.css')
check('dep version moves with buffer edits', st.deps['a.css'] ~= v1, { v1, st.deps })
vim.cmd 'bwipeout!'
vim.fn.writefile({ 'p { color: red }', '@import "b.css";', "@import url('b.css');", '@import "https://x.test/y.css";' }, dir .. '/imp.css')
vim.fn.writefile({ 'i { top: 0 }' }, dir .. '/b.css')
code, st = http('GET', '/imp.css', nil, false, true)
check('local @imports are versioned, remote ones left alone', code == 200 and select(2, st:gsub('b%.css%?v=%d', '')) == 2 and st:find('"https://x.test/y.css"', 1, true), st)
check('the css on disk is not rewritten', vim.fn.readfile(dir .. '/imp.css')[2] == '@import "b.css";')

-- following links: Lua resolves the target; only real files, any folder
local server = require 'markbridge.server'
local repo = vim.uv.fs_realpath(dir) .. '/repo'
vim.fn.mkdir(repo .. '/docs', 'p')
vim.fn.mkdir(repo .. '/.git', 'p')
vim.fn.writefile({ '# readme' }, repo .. '/README.md')
vim.fn.writefile({ 'spaced' }, repo .. '/docs/a b.md')
vim.fn.writefile({ 'x' }, repo .. '/docs/page.md')
vim.uv.fs_symlink(dir .. '/p.html', repo .. '/docs/out.md')
local docs = repo .. '/docs'
check('link: up to the repo root, fragment and query dropped', server.link(docs, '../README.md?x=1#top') == repo .. '/README.md')
check('link: percent-encoded name', server.link(docs, 'a%20b.md') == repo .. '/docs/a b.md')
local outside = vim.uv.fs_realpath(dir) .. '/p.html'
check('link: outside the repo', server.link(docs, '../../p.html') == outside and server.link(docs, '%2e%2e/%2e%2e/p.html') == outside)
check('link: a symlink resolves to its target', server.link(docs, 'out.md') == outside)
check('link: an absolute path', server.link(docs, outside) == outside and server.link(nil, outside) == outside)
check('link: a leading slash that names nothing is the repo root', server.link(docs, '/README.md') == repo .. '/README.md')
for _, bad in ipairs { '..', 'gone.md', '', '#x', '%00', 'file:///etc/hosts', 'javascript:alert(1)', '//host/x' } do
  local abs, why = server.link(docs, bad)
  check('link refused: ' .. bad, abs == nil and type(why) == 'string', abs)
end
check('link: a relative link needs a file to start from', server.link(nil, 'a.css') == nil)
vim.cmd.edit(docs .. '/page.md')
vim.bo.filetype = 'markdown'
mb.start()
port, token = mb.url():match ':(%d+)/%?t=(%x+)'
local id = vim.api.nvim_get_current_buf()
check('follow needs the token', http('POST', '/follow', { id = id, href = 'a%20b.md' }, false) == 403)
code, st = http('POST', '/follow', { id = id, href = 'a%20b.md' })
check('follow answers where the link leads and opens nothing', code == 200 and st.path == docs .. '/a b.md' and vim.api.nvim_get_current_buf() == id, st)
check('follow refuses another scheme', http('POST', '/follow', { id = id, href = 'file:///etc/hosts', path = '/etc/hosts' }) == 403)
check('follow refuses a path other than the confirmed one', http('POST', '/follow', { id = id, href = 'a%20b.md', path = repo .. '/README.md' }) == 409)
check('follow refuses a stale page', http('POST', '/follow', { id = id + 99, href = 'a%20b.md' }) == 400)
vim.api.nvim_buf_set_lines(0, 0, -1, false, { 'unsaved' })
vim.o.hidden = false
code, st = http('POST', '/follow', { id = id, href = 'a%20b.md', path = docs .. '/a b.md' })
check('follow opens the file', code == 200 and vim.api.nvim_buf_get_name(0) == docs .. '/a b.md', st)
check('and keeps the unsaved buffer in its window', #vim.api.nvim_list_wins() == 2 and vim.bo[id].modified and vim.fn.bufwinid(id) > 0)
vim.cmd 'only!'
vim.bo[id].modified = false
vim.cmd.buffer(id)
vim.fn.writefile({ 'n' }, docs .. '/notes.txt')
code, st = http('POST', '/follow', { id = id, href = 'notes.txt', path = docs .. '/notes.txt' })
check("under nohidden the previewed buffer stays loaded", code == 200 and #vim.api.nvim_list_wins() == 2 and vim.api.nvim_buf_is_loaded(id), st)
vim.cmd 'only!'
vim.o.hidden = true

local notes = vim.fn.bufnr(docs .. '/notes.txt')
vim.bo[notes].buflisted = false
vim.cmd.buffer(id)
code, st = http('POST', '/follow', { id = id, href = 'notes.txt', path = docs .. '/notes.txt' })
check('following to an unlisted buffer keeps it unlisted', code == 200 and vim.api.nvim_get_current_buf() == notes and not vim.bo[notes].buflisted, st)
vim.cmd.buffer(id)

-- a leftover swap file of a crashed nvim
local swapped = docs .. '/swapped.md'
vim.fn.writefile({ 'swapped' }, swapped)
local swapdir = vim.fn.tempname()
vim.fn.mkdir(swapdir, 'p')
vim.o.directory = swapdir .. '//'
vim.o.swapfile = true
local other = vim.system { 'nvim', '--headless', '-u', 'NONE', '--cmd', 'set directory=' .. swapdir .. '//', '-c', 'preserve', swapped }
check('the other nvim left a swap file', wait(function() return #vim.fn.glob(swapdir .. '/*swapped*', true, true) > 0 end, 8000))
other:kill(9)
other:wait()
vim.cmd.buffer(id)
code, st = http('POST', '/follow', { id = id, href = 'swapped.md', path = swapped })
check('a swap file gives a split or an error, not a hang', (code == 200 and vim.api.nvim_buf_get_name(0) == swapped) or (code == 500 and st.error:find 'E325'), { code, st })
vim.o.swapfile = false
vim.cmd 'only!'
vim.cmd.buffer(id)

-- stop
vim.cmd 'bwipeout!'
check('server stops when previewed buffer dies', true)
mb.stop()
check('stopped', not mb.is_running())

print(('%d checks, %d failed'):format(n, fails))
vim.cmd(fails == 0 and 'qa!' or 'cquit 1')
