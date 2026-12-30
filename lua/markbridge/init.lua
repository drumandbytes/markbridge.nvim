local server = require 'markbridge.server'
local merge = require 'markbridge.merge'
local uv = vim.uv
local M = {}

---@class markbridge.Config
---@field port integer preferred port (default 6274); if it is busy a free one is used. 0 always picks a free one
---@field open boolean|fun(url: string) open the browser on start (or call your own function)
---@field follow boolean retarget the preview when you enter another markdown buffer
---@field scroll_sync boolean scroll the page to the block under the nvim cursor
---@field watch boolean reload the buffer when the file changes on disk (never over unsaved edits)
---@field friendly_url boolean open http://markbridge.localhost:<port> instead of 127.0.0.1 (set false if your browser can't resolve *.localhost)
---@field theme 'auto'|'light'|'dark' page theme; auto follows the OS. The page's own button overrides it per browser
---@field safari_edit boolean let Safari edit the rendered HTML page: its sandbox gets allow-scripts and a CSP that blocks every script (Safari delivers no events to a script-less frame)
---@field remote_css 'ask'|'auto'|'never' remote stylesheets of an HTML page: load a read-only copy on click (ask), at once (auto), or never
---@field images_dir string folder, relative to the markdown file, where pasted images are saved
M.config = { port = 6274, open = true, follow = true, scroll_sync = true, watch = true, theme = 'auto', friendly_url = true, images_dir = 'assets', remote_css = 'ask', safari_edit = false }

local S -- running state

-- The file as nvim last read or wrote it, per buffer: the common ancestor when the buffer and
-- the file on disk have both changed.
local bases = {}
local function snap(buf) bases[buf] = vim.api.nvim_buf_get_lines(buf, 0, -1, false) end

local AUG = 'markbridge'

local THEMES = { auto = true, light = true, dark = true }

function M.setup(opts)
  M.config = vim.tbl_deep_extend('force', M.config, opts or {})
  for key, ok in pairs { theme = THEMES, remote_css = { ask = true, auto = true, never = true } } do
    if not ok[M.config[key]] then
      local names = vim.tbl_keys(ok)
      table.sort(names)
      vim.notify(("markbridge: %s must be one of %s, got '%s'"):format(key, table.concat(names, ', '), tostring(M.config[key])), vim.log.levels.WARN)
      M.config[key] = key == 'theme' and 'auto' or 'ask'
    end
  end
end

---Set the page's default theme; open pages adopt it on their next poll.
function M.set_theme(theme)
  if not THEMES[theme] then return vim.notify('markbridge: theme must be auto, light or dark', vim.log.levels.ERROR) end
  M.config.theme = theme
end

function M.is_running() return S ~= nil end

function M.url()
  if not S then return end
  local host = M.config.friendly_url and 'markbridge.localhost' or '127.0.0.1'
  return ('http://%s:%d/?t=%s'):format(host, S.port, S.token)
end

local FT = { markdown = true, html = true }

-- Text of an open nvim buffer for this file (unsaved edits included), else nil.
local function buffer_for(abs)
  local hit = vim.fn.bufnr(abs)
  if hit > 0 and vim.api.nvim_buf_is_loaded(hit) and uv.fs_realpath(vim.api.nvim_buf_get_name(hit)) == abs then return hit end
  for _, b in ipairs(vim.api.nvim_list_bufs()) do
    local n = vim.api.nvim_buf_get_name(b)
    if n ~= '' and vim.api.nvim_buf_is_loaded(b) and uv.fs_realpath(n) == abs then return b end
  end
end

-- Cheap version of a linked stylesheet: changes with unsaved buffer edits and with the file on disk.
local function dep_ver(rel)
  local abs = server.resolve(S.dir, '/' .. rel:gsub('^/+', ''))
  if not abs then return nil end
  local b, st = buffer_for(abs), uv.fs_stat(abs)
  return ('%s.%s'):format(b and vim.api.nvim_buf_get_changedtick(b) or 0, st and (st.mtime.sec .. st.mtime.nsec) or 0)
end

-- Local @imports in a served stylesheet get ?v=<version> of the file they name, so a browser that caches imported
-- sheets (Firefox does) fetches the new one when it changes; the file in the editor is not touched.
local function version_imports(text, path)
  local base = vim.fs.dirname(path)
  local function ver(imp)
    if imp:match '^%a[%w+.-]*:' or imp:match '^//' then return nil end
    local clean = imp:gsub('[?#].*$', '')
    local v = dep_ver(vim.fs.normalize(base .. '/' .. clean))
    return v and (clean .. '?v=' .. v)
  end
  local function rewrite(pre, q, imp, post)
    local r = ver(imp)
    if r then return pre .. q .. r .. q .. post end
  end
  text = text:gsub('(@import%s+)(["\'])([^"\']+)%2()', function(pre, q, imp, pos) return rewrite(pre, q, imp, '') end)
  text = text:gsub('(@import%s+url%(%s*)(["\']?)([^"\')%s]+)%2', function(pre, q, imp) return rewrite(pre, q, imp, '') end)
  return text
end

local function snapshot(buf, bare)
  return {
    ft = vim.bo[buf].filetype,
    tick = vim.api.nvim_buf_get_changedtick(buf),
    id = buf,
    lines = not bare and vim.api.nvim_buf_get_lines(buf, 0, -1, false) or nil,
    name = vim.fn.fnamemodify(vim.api.nvim_buf_get_name(buf), ':t'),
  }
end

local function stop_watcher()
  if S and S.watcher then
    S.watcher:stop()
    if not S.watcher:is_closing() then S.watcher:close() end
    if S.wtimer and not S.wtimer:is_closing() then S.wtimer:close() end
    S.watcher, S.wtimer = nil, nil
  end
end

-- The file watcher only ever calls :checktime, so nvim's own rules decide: an unmodified
-- buffer reloads (autoread), a modified one is never touched and the page is told instead.
local function on_disk_change()
  if not S or not vim.api.nvim_buf_is_valid(S.buf) then return end
  if vim.bo[S.buf].modified then
    if not S.disk_changed then
      S.disk_changed = true
      vim.notify('markbridge: file changed on disk but the buffer has unsaved edits', vim.log.levels.WARN)
    end
    return
  end
  vim.cmd(('silent! checktime %d'):format(S.buf))
end

local function arm_watcher()
  stop_watcher()
  if not (S and M.config.watch) then return end
  local path = vim.api.nvim_buf_get_name(S.buf)
  if path == '' then return end
  local dir, base = vim.fs.dirname(path), vim.fs.basename(path)
  local w = uv.new_fs_event()
  local timer = uv.new_timer()
  -- Watch the directory: editors and tools replace files by rename, which kills a file watch.
  local ok = w:start(dir, {}, function(err, fname)
    if err or fname ~= base then return end
    timer:stop()
    timer:start(100, 0, vim.schedule_wrap(on_disk_change))
  end)
  if ok == 0 or ok == true then
    S.watcher, S.wtimer = w, timer
    vim.bo[S.buf].autoread = true
  else
    w:close()
    timer:close()
  end
end

local function retarget(buf)
  local name = vim.api.nvim_buf_get_name(buf)
  S.name = vim.fn.fnamemodify(name, ':t')
  if not bases[buf] then
    -- A buffer that is already modified: the disk is the best guess at what it started from.
    if vim.bo[buf].modified and name ~= '' and vim.fn.filereadable(name) == 1 then bases[buf] = vim.fn.readfile(name) else snap(buf) end
  end
  if S.buf ~= buf then S.extra = {} end
  S.buf, S.disk_changed, S.dir = buf, false, name ~= '' and vim.fs.dirname(vim.fn.fnamemodify(name, ':p')) or nil
  S.cursor = vim.api.nvim_buf_call(buf, function() return vim.fn.line '.' end)
  arm_watcher()
end

-- Show a followed file. Split instead of replacing unsaved edits, a terminal, a float,
-- a winfixbuf window, or the previewed buffer under 'nohidden'.
local function show(abs, from)
  local b = buffer_for(abs)
  if not b then
    b = vim.fn.bufadd(abs)
    vim.bo[b].buflisted = true
  end
  local win = vim.fn.bufwinid(b)
  if win > 0 then return vim.api.nvim_set_current_win(win) end
  win = vim.fn.bufwinid(from)
  if win > 0 then vim.api.nvim_set_current_win(win) end
  local cur = vim.api.nvim_get_current_buf()
  if vim.bo[cur].modified or (cur == from and not vim.o.hidden) or vim.bo[cur].buftype ~= '' or vim.wo.winfixbuf or vim.api.nvim_win_get_config(0).relative ~= '' then
    vim.cmd 'botright split'
  end
  vim.api.nvim_set_current_buf(b)
end

local EXT = { ['image/png'] = 'png', ['image/jpeg'] = 'jpg', ['image/gif'] = 'gif', ['image/webp'] = 'webp' }
local MAX_IMAGE = 20 * 1024 * 1024

local function handle(client, req)
  if not S then return end
  -- DNS rebinding guard: only our own origin is served. *.localhost is always loopback, so it's safe.
  local h = req.host or ''
  local ok_host = h == ('127.0.0.1:%d'):format(S.port) or h == ('localhost:%d'):format(S.port)
    or (h:match('^[%w%-]+%.localhost:(%d+)$') == tostring(S.port))
  if not ok_host then
    return server.respond(client, '403 Forbidden', 'text/plain', 'forbidden')
  end
  -- set with the page; another local user, or another website, doesn't have it
  local has_cookie = (req.cookie or ''):find(('mb%d=%s'):format(S.port, S.token), 1, true)
  if req.method == 'GET' and req.path == '/' then
    -- the page drops ?t= from its address, so a reload comes with the cookie only
    if req.query:match 't=(%x+)' ~= S.token and not has_cookie then return server.respond(client, '403 Forbidden', 'text/plain', 'forbidden') end
    return server.page(client, S.name, ('mb%d=%s'):format(S.port, S.token), S.token)
  end
  if req.method == 'GET' and server.static(client, req.path) then return end
  if req.method == 'GET' and S.dir then
    -- The preview frame fetches the file's images, stylesheets and fonts itself and can't send a header, so they
    -- ride on the cookie.
    local abs, ctype = server.resolve(S.dir, req.path)
    if abs ~= nil and not has_cookie then return server.respond(client, '403 Forbidden', 'text/plain', 'forbidden') end
    if abs and ctype == 'text/css' then -- an open buffer wins over the file: stylesheets update as you type
      return vim.schedule(function()
        if not S then return end
        local b, text = buffer_for(abs), nil
        if b then
          text = table.concat(vim.api.nvim_buf_get_lines(b, 0, -1, false), '\n') .. '\n'
        else
          local f = io.open(abs, 'rb')
          if f then text = f:read '*a'; f:close() end
        end
        server.image(client, S.dir, req.path, text and version_imports(text, req.path))
      end)
    end
    if server.image(client, S.dir, req.path) then return end
  end
  vim.schedule(function()
    if not S then return end
    if not req.token or req.token ~= S.token then return server.respond(client, '403 Forbidden', 'text/plain', 'forbidden') end
    -- ?x=<id> addresses a stylesheet buffer opened with /open; everything else is the previewed buffer.
    local x = tonumber(req.query:match 'x=(%d+)')
    local buf = S.buf
    if not vim.api.nvim_buf_is_valid(buf) then
      M.stop()
      return server.respond(client, '410 Gone', 'text/plain', 'buffer closed')
    end
    local main = buf
    if x then
      if not (S.extra[x] and vim.api.nvim_buf_is_valid(x)) then return server.respond(client, '404 Not Found', 'text/plain', 'unknown buffer') end
      buf = x
    end
    -- A poll that is up to date gets no lines, and the buffer is not copied for it.
    local same = req.method == 'GET' and req.path == '/state' and tonumber(req.query:match 'tick=(%d+)') == vim.api.nvim_buf_get_changedtick(buf) and tonumber(req.query:match 'id=(%d+)') == buf
    local snap = snapshot(buf, same)
    local extra = {
      theme = M.config.theme,
      remote_css = M.config.remote_css,
      safari_edit = M.config.safari_edit == true,
      modified = vim.bo[buf].modified,
      cursor = M.config.scroll_sync and buf == main and S.cursor or nil,
      disk_changed = (buf == main and S.disk_changed and vim.bo[buf].modified) or nil,
    }
    if req.method == 'GET' and req.path == '/state' then
      snap.same = same or nil
      local deps = req.query:match 'deps=([^&]+)'
      if deps and S.dir then
        extra.deps = {}
        for d in vim.gsplit(deps, ',', { plain = true }) do
          d = vim.uri_decode(d)
          extra.deps[d] = dep_ver(d)
        end
      end
      return server.json(client, '200 OK', vim.tbl_extend('force', snap, extra))
    end
    if req.method == 'POST' and req.path == '/edit' then
      local ok, r = pcall(vim.json.decode, req.body)
      r = ok and type(r) == 'table' and r or {}
      local s, e = r.s, r.e
      if not (type(s) == 'number' and type(e) == 'number' and s % 1 == 0 and e % 1 == 0 and s >= 0 and s <= e and e <= #snap.lines and type(r.lines) == 'table' and type(r.old) == 'table') then
        return server.respond(client, '400 Bad Request', 'text/plain', 'bad edit')
      end
      -- Stale if nvim changed since the page last synced, or the block no longer matches.
      local stale = r.tick ~= snap.tick or r.id ~= buf or not vim.deep_equal(r.old, vim.list_slice(snap.lines, s + 1, e)) or not vim.bo[buf].modifiable
      if stale then return server.json(client, '409 Conflict', vim.tbl_extend('force', snap, extra)) end
      local new = {}
      for _, l in ipairs(r.lines) do
        for _, part in ipairs(vim.split(tostring(l), '\n', { plain = true })) do
          new[#new + 1] = part
        end
      end
      if not pcall(vim.api.nvim_buf_set_lines, buf, s, e, false, new) then
        return server.json(client, '409 Conflict', vim.tbl_extend('force', snapshot(buf), extra))
      end
      return server.json(client, '200 OK', { ok = true, tick = vim.api.nvim_buf_get_changedtick(buf), modified = vim.bo[buf].modified })
    end
    -- A stylesheet linked from the previewed HTML: loaded as a hidden nvim buffer so the page edits it
    -- through the same /edit, undo and save paths. Only .css inside the file's folder.
    if req.method == 'POST' and req.path == '/open' then
      local ok, r = pcall(vim.json.decode, req.body)
      r = ok and type(r) == 'table' and r or {}
      local abs, ctype = server.resolve(S.dir, '/' .. tostring(r.path):gsub('^/+', ''))
      if not abs or ctype ~= 'text/css' then return server.respond(client, '400 Bad Request', 'text/plain', 'not a local stylesheet') end
      local b = buffer_for(abs)
      if not b then
        b = vim.fn.bufadd(abs)
        vim.fn.bufload(b)
        vim.bo[b].buflisted = true
      end
      S.extra[b] = true
      local sn = snapshot(b)
      sn.modified = vim.bo[b].modified
      return server.json(client, '200 OK', sn)
    end
    -- Read-only copy of a remote stylesheet. Only a URL that appears in the previewed buffer, only on request:
    -- the page can't make nvim fetch an arbitrary address.
    if req.method == 'POST' and req.path == '/remote' then
      local ok, r = pcall(vim.json.decode, req.body)
      r = ok and type(r) == 'table' and r or {}
      local url = tostring(r.url or '')
      if M.config.remote_css == 'never' then return server.respond(client, '403 Forbidden', 'text/plain', 'remote_css = never') end
      local text = table.concat(vim.api.nvim_buf_get_lines(main, 0, -1, false), '\n')
      if not url:match '^https?://[%w%-%._~:/%?#%[%]@!$&\'()*+,;=%%]+$' or not text:find(url, 1, true) then
        return server.respond(client, '400 Bad Request', 'text/plain', 'not a stylesheet of this page')
      end
      -- Redirects are followed only for a click: 'auto' fetches without being asked, so a document can't bounce nvim to an internal address.
      local cmd = { 'curl', '-sS', '-m', '8', '--max-filesize', '2000000', '--proto', '=http,https' }
      if M.config.remote_css ~= 'auto' then vim.list_extend(cmd, { '-L', '--proto-redir', '=http,https' }) end
      vim.system(vim.list_extend(cmd, { url }), { text = true }, vim.schedule_wrap(function(o)
        if o.code ~= 0 then return server.json(client, '502 Bad Gateway', { error = (o.stderr or 'fetch failed'):gsub('%s+$', '') }) end
        server.json(client, '200 OK', { text = o.stdout })
      end))
      return
    end
    -- A link followed in the page. Without `path` it only answers where the link leads, for the page to confirm;
    -- with it, the file opens if the link still leads there.
    if req.method == 'POST' and req.path == '/follow' then
      local ok, r = pcall(vim.json.decode, req.body)
      r = ok and type(r) == 'table' and r or {}
      if r.id ~= main or type(r.href) ~= 'string' then return server.json(client, '400 Bad Request', { error = 'the preview changed, try the link again' }) end
      local abs, why = server.link(S.dir, r.href)
      if not abs then return server.json(client, '403 Forbidden', { error = why }) end
      if r.path == nil then return server.json(client, '200 OK', { path = abs }) end
      if r.path ~= abs then return server.json(client, '409 Conflict', { error = 'the link leads somewhere else now, try it again' }) end
      local done, err = pcall(show, abs, main)
      if not done then return server.json(client, '500 Internal Server Error', { error = tostring(err) }) end
      return server.json(client, '200 OK', { ok = true })
    end
    if req.method == 'POST' and req.path == '/cursor' then
      local ok, r = pcall(vim.json.decode, req.body)
      r = ok and type(r) == 'table' and r or {}
      if r.id ~= buf or type(r.line) ~= 'number' then return server.respond(client, '400 Bad Request', 'text/plain', 'bad cursor') end
      local line = math.max(1, math.min(math.floor(r.line), vim.api.nvim_buf_line_count(buf)))
      S.cursor = line
      local win = vim.fn.bufwinid(buf)
      if win > 0 then pcall(vim.api.nvim_win_set_cursor, win, { line, 0 }) end
      return server.json(client, '200 OK', { ok = true })
    end
    if req.method == 'POST' and (req.path == '/undo' or req.path == '/refresh') then
      if req.path == '/refresh' then
        if not vim.bo[buf].modified then vim.cmd(('silent! checktime %d'):format(buf)) end
        return server.json(client, '200 OK', { ok = true, modified = vim.bo[buf].modified })
      end
      local ok, r = pcall(vim.json.decode, req.body)
      r = ok and type(r) == 'table' and r or {}
      if r.id ~= buf then return server.respond(client, '400 Bad Request', 'text/plain', 'bad buffer') end
      vim.api.nvim_buf_call(buf, function() vim.cmd(r.redo and 'silent! redo' or 'silent! undo') end)
      return server.json(client, '200 OK', { ok = true })
    end
    if req.method == 'GET' and req.path == '/diff' then
      local name = vim.api.nvim_buf_get_name(buf)
      if name == '' or vim.fn.filereadable(name) == 0 then return server.json(client, '404 Not Found', { error = 'no file on disk to compare with' }) end
      local mine = table.concat(vim.api.nvim_buf_get_lines(buf, 0, -1, false), '\n') .. '\n'
      local disk = table.concat(vim.fn.readfile(name), '\n') .. '\n'
      -- '-' lines exist only in the buffer, '+' lines only on disk
      return server.json(client, '200 OK', { diff = vim.diff(mine, disk, { result_type = 'unified', ctxlen = 2 }), name = vim.fn.fnamemodify(name, ':t') })
    end
    if req.method == 'GET' and req.path == '/merge' then
      local name = vim.api.nvim_buf_get_name(buf)
      if not bases[buf] or name == '' or vim.fn.filereadable(name) == 0 then return server.json(client, '200 OK', { no_base = true }) end
      local segs, stats = merge.merge3(bases[buf], vim.api.nvim_buf_get_lines(buf, 0, -1, false), vim.fn.readfile(name))
      local conflicts = {}
      for _, s in ipairs(segs) do
        if s.type == 'conflict' then conflicts[#conflicts + 1] = { mine = s.mine, theirs = s.theirs, base = s.base } end
      end
      return server.json(client, '200 OK', { name = vim.fn.fnamemodify(name, ':t'), mine = stats.mine, theirs = stats.theirs, conflicts = conflicts })
    end
    if req.method == 'POST' and req.path == '/resolve' then
      local ok, r = pcall(vim.json.decode, req.body)
      r = ok and type(r) == 'table' and r or {}
      if r.id ~= buf or (r.choice ~= 'keep' and r.choice ~= 'disk' and r.choice ~= 'merge') then return server.respond(client, '400 Bad Request', 'text/plain', 'bad resolve') end
      if r.choice == 'merge' then
        -- Recomputed now: if either side moved since the dialog opened the picks no longer line up.
        local name = vim.api.nvim_buf_get_name(buf)
        if not bases[buf] or name == '' or type(r.picks) ~= 'table' then return server.respond(client, '400 Bad Request', 'text/plain', 'cannot merge') end
        local segs = merge.merge3(bases[buf], vim.api.nvim_buf_get_lines(buf, 0, -1, false), vim.fn.readfile(name))
        local merged = merge.build(segs, r.picks)
        if not merged then return server.json(client, '409 Conflict', { error = 'the buffer or the file changed again: reopen the dialog' }) end
        local done, err = pcall(vim.api.nvim_buf_call, buf, function()
          vim.api.nvim_buf_set_lines(buf, 0, -1, false, merged) -- one undo step
          vim.cmd 'silent write!'
        end)
        if not done then return server.json(client, '500 Internal Server Error', { error = tostring(err) }) end
        S.disk_changed = false
        return server.json(client, '200 OK', { ok = true, modified = vim.bo[buf].modified })
      end
      local cmd = r.choice == 'keep' and 'silent write!' or 'silent edit!' -- edit! is undoable (undoreload)
      local done, err = pcall(vim.api.nvim_buf_call, buf, function() vim.cmd(cmd) end)
      if not done then return server.json(client, '500 Internal Server Error', { error = tostring(err) }) end
      S.disk_changed = false
      return server.json(client, '200 OK', { ok = true, modified = vim.bo[buf].modified })
    end
    if req.method == 'POST' and req.path == '/save' then
      local ok, r = pcall(vim.json.decode, req.body)
      r = ok and type(r) == 'table' and r or {}
      if r.id ~= buf then return server.respond(client, '400 Bad Request', 'text/plain', 'bad buffer') end
      if vim.api.nvim_buf_get_name(buf) == '' then return server.json(client, '400 Bad Request', { error = 'this buffer has no file name: :w <name> in nvim first' }) end
      -- :write on a file that changed on disk stops at a y/n prompt nobody can answer from the page.
      if buf == main and S.disk_changed then return server.json(client, '409 Conflict', { error = 'the file changed on disk: resolve it in nvim (:w! or :e!)' }) end
      local wrote, err = pcall(vim.api.nvim_buf_call, buf, function() vim.cmd 'silent write' end)
      if not wrote then return server.json(client, '500 Internal Server Error', { error = tostring(err):gsub('^.-E%d+:', 'E') }) end
      return server.json(client, '200 OK', { ok = true, modified = vim.bo[buf].modified })
    end
    if req.method == 'POST' and req.path == '/image' then
      local ext = EXT[req.ctype or '']
      if not ext or not S.dir or #req.body == 0 or #req.body > MAX_IMAGE then return server.respond(client, '400 Bad Request', 'text/plain', 'cannot save this image') end
      local sub = M.config.images_dir
      local dir = vim.fs.joinpath(S.dir, sub)
      vim.fn.mkdir(dir, 'p')
      local name = ('pasted-%s-%04d.%s'):format(os.date '%Y%m%d-%H%M%S', math.random(0, 9999), ext)
      local f = io.open(vim.fs.joinpath(dir, name), 'wb')
      if not f then return server.respond(client, '500 Internal Server Error', 'text/plain', 'cannot write') end
      f:write(req.body)
      f:close()
      return server.json(client, '200 OK', { ok = true, path = sub .. '/' .. name })
    end
    server.respond(client, '404 Not Found', 'text/plain', 'not found')
  end)
end

function M.stop()
  if not S then return end
  local st = S
  stop_watcher()
  S = nil
  pcall(vim.api.nvim_del_augroup_by_name, AUG)
  if not st.server:is_closing() then st.server:close() end
  for c in pairs(st.clients) do
    if not c:is_closing() then c:close() end
  end
  vim.notify 'markbridge: stopped'
end

local function open(url)
  local o = M.config.open
  if type(o) == 'function' then o(url) elseif o then vim.ui.open(url) end
end

---Start previewing the current markdown or html buffer. When already running, retargets to it.
function M.start()
  local buf = vim.api.nvim_get_current_buf()
  if not FT[vim.bo[buf].filetype] then return vim.notify('markbridge: not a markdown or html buffer', vim.log.levels.WARN) end
  if S then
    retarget(buf)
    return open(M.url())
  end
  local st = { extra = {}, port = M.config.port, token = uv.random(16):gsub('.', function(c) return ('%02x'):format(c:byte()) end) }
  st.server = server.listen(st, handle)
  if not st.server then return vim.notify('markbridge: cannot listen on 127.0.0.1:' .. tostring(M.config.port), vim.log.levels.ERROR) end
  st.port = st.server:getsockname().port
  if st.fell_back then vim.notify(('markbridge: port %d is busy, using %d'):format(M.config.port, st.port), vim.log.levels.INFO) end
  S = st
  retarget(buf)
  local g = vim.api.nvim_create_augroup(AUG, { clear = true })
  vim.api.nvim_create_autocmd({ 'BufWipeout', 'BufDelete' }, {
    group = g,
    callback = function(a)
      if S and a.buf == S.buf then M.stop() end
    end,
  })
  vim.api.nvim_create_autocmd('VimLeavePre', { group = g, callback = M.stop })
  vim.api.nvim_create_autocmd({ 'CursorMoved', 'CursorHold' }, {
    group = g,
    callback = function(a)
      if S and a.buf == S.buf then S.cursor = vim.fn.line '.' end
    end,
  })
  vim.api.nvim_create_autocmd({ 'BufWritePost', 'FileChangedShellPost', 'BufReadPost' }, {
    group = g,
    callback = function(a)
      if bases[a.buf] then snap(a.buf) end
      if S and a.buf == S.buf then S.disk_changed = false end
    end,
  })
  vim.api.nvim_create_autocmd('BufWipeout', { group = g, callback = function(a) bases[a.buf] = nil end })
  vim.api.nvim_create_autocmd('BufEnter', {
    group = g,
    callback = function(a)
      if S and M.config.follow and a.buf ~= S.buf and FT[vim.bo[a.buf].filetype] then retarget(a.buf) end
    end,
  })
  vim.notify('markbridge: ' .. M.url())
  open(M.url())
end

function M.toggle()
  if S then M.stop() else M.start() end
end

return M
