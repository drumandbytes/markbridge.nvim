-- HTTP side: a tiny server on 127.0.0.1. Every nvim API call is deferred with
-- vim.schedule because libuv callbacks can't touch the editor state.
local uv = vim.uv
local M = {}

local ROOT = vim.fs.dirname(vim.fs.dirname(vim.fs.dirname(debug.getinfo(1, 'S').source:sub(2))))
local TYPES = { svg = 'image/svg+xml', js = 'application/javascript', mjs = 'application/javascript', css = 'text/css', json = 'application/json', woff2 = 'font/woff2', html = 'text/html; charset=utf-8' }
local IMAGES = { png = 'image/png', jpg = 'image/jpeg', jpeg = 'image/jpeg', gif = 'image/gif', webp = 'image/webp', svg = 'image/svg+xml' }
-- Served from the previewed file's folder: what an HTML file links to besides images.
local FILES = vim.tbl_extend('force', IMAGES, { css = 'text/css', woff2 = 'font/woff2', woff = 'font/woff', ttf = 'font/ttf', otf = 'font/otf' })

-- No script but our own files: raw HTML in a document (inline handlers, javascript: links, <script>)
-- can't run in the page, so it can't reach the session token. Styles may be inline (KaTeX needs it);
-- images and fonts may come from the web because documents link to them, but nothing can be sent
-- out by script (connect-src is ourselves only).
M.CSP = table.concat({
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline' https: http:",
  "img-src 'self' data: https: http:", "font-src 'self' data: https: http:", "connect-src 'self'",
  "frame-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
}, '; ')

local function read(path)
  local f = io.open(path, 'rb')
  if not f then return nil end
  local s = f:read '*a'
  f:close()
  return s
end

local function respond(client, status, ctype, body, extra)
  if client:is_closing() then return end
  client:write(('HTTP/1.1 %s\r\nContent-Type: %s\r\nContent-Length: %d\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n%sConnection: close\r\n\r\n%s'):format(status, ctype, #body, extra or '', body))
  client:shutdown(function()
    if not client:is_closing() then client:close() end
  end)
end

local function json(client, status, tbl) respond(client, status, 'application/json', vim.json.encode(tbl)) end

-- Parses one request, then calls on_request(client, req). `st` is the plugin state table.
function M.listen(st, on_request)
  -- A busy preferred port falls back to a free one (the caller is told which it got).
  local function try(port)
    local s = uv.new_tcp()
    local ok = s:bind('127.0.0.1', port)
    if ok then ok = s:listen(32, function(e) st.accept(s, e) end) end
    if not ok then
      s:close()
      return nil
    end
    return s
  end
  local server = try(st.port or 0)
  if not server and (st.port or 0) ~= 0 then
    server = try(0)
    st.fell_back = true
  end
  if not server then return nil, 'cannot listen on 127.0.0.1' end
  st.clients = {}
  st.accept = function(srv, e)
    if e or st.server ~= srv then return end
    local client = uv.new_tcp()
    srv:accept(client)
    st.clients[client] = true
    local buf = ''
    client:read_start(function(rerr, chunk)
      if rerr or not chunk then
        st.clients[client] = nil
        if not client:is_closing() then client:close() end
        return
      end
      buf = buf .. chunk
      local hend = buf:find('\r\n\r\n', 1, true)
      if not hend then
        if #buf > 65536 then return respond(client, '431 Request Header Fields Too Large', 'text/plain', 'too large') end
        return
      end
      local head = buf:sub(1, hend - 1)
      local len = tonumber(head:lower():match 'content%-length:%s*(%d+)') or 0
      if len > 25 * 1024 * 1024 then -- refuse before buffering it
        client:read_stop()
        return respond(client, '413 Payload Too Large', 'text/plain', 'too large')
      end
      if #buf - (hend + 3) < len then return end
      client:read_stop()
      local method, target = head:match '^(%u+) (%S+)'
      local path, query = (target or ''):match '^([^?]*)%??(.*)$'
      on_request(client, {
        method = method,
        path = path,
        query = query,
        token = head:lower():match '\r\nx%-token:%s*(%x+)',
        cookie = head:match '\r\n[Cc]ookie:%s*([^\r\n]+)',
        host = head:lower():match '\r\nhost:%s*([^\r\n]+)',
        ctype = head:lower():match '\r\ncontent%-type:%s*([^\r\n;]+)',
        body = buf:sub(hend + 4, hend + 3 + len),
      })
    end)
  end
  return server
end

-- Static files: the page, its scripts and the vendored libraries. Whitelisted dirs only.
function M.static(client, path)
  local rel = path:match '^/(web/[%w%._%-/]+)$' or path:match '^/(vendor/[%w%._%-/]+)$'
  local ctype = rel and not rel:find('..', 1, true) and TYPES[rel:match '%.(%w+)$']
  if not ctype then return false end
  local data = read(ROOT .. '/' .. rel)
  if data then respond(client, '200 OK', ctype, data) else respond(client, '404 Not Found', 'text/plain', 'not found') end
  return true
end

-- abs path and content type of a servable file inside `dir`; nil when the path is not one,
-- false when it escapes the folder or does not exist.
function M.resolve(dir, path)
  local ext = path:match '%.(%w+)$'
  local ctype = ext and FILES[ext:lower()]
  if not ctype or not dir then return nil end
  local abs = uv.fs_realpath(dir .. '/' .. vim.uri_decode(path))
  local root = uv.fs_realpath(dir)
  if not abs or not root or abs:sub(1, #root + 1) ~= root .. '/' then return false end
  return abs, ctype
end

-- Images and stylesheets referenced by the document, from the previewed file's folder only.
-- The resource policy header keeps other websites from loading them into their pages.
-- `data` replaces the file's bytes (an unsaved nvim buffer).
function M.image(client, dir, path, data)
  local abs, ctype = M.resolve(dir, path)
  if abs == nil then return false end
  if not abs then
    respond(client, '404 Not Found', 'text/plain', 'not found')
    return true
  end
  data = data or read(abs)
  -- An SVG opened in a frame must not run script on our origin, or hold frames:
  -- a <foreignObject><iframe> would get past the page's frame-src.
  local sandbox = ctype == 'image/svg+xml' and "Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; sandbox\r\n" or ''
  if data then respond(client, '200 OK', ctype, data, 'Cross-Origin-Resource-Policy: same-origin\r\n' .. sandbox) else respond(client, '404 Not Found', 'text/plain', 'not found') end
  return true
end

-- The file's name goes into <title> here, so the tab is named before any script runs.
function M.page(client, name, cookie)
  local html = read(ROOT .. '/web/index.html')
  if not html then return respond(client, '404 Not Found', 'text/plain', 'web/index.html missing') end
  local esc = (name or ''):gsub('&', '&amp;'):gsub('<', '&lt;'):gsub('>', '&gt;')
  if esc ~= '' then html = html:gsub('<title>[^<]*</title>', function() return '<title>' .. esc .. ' · markbridge</title>' end, 1) end
  respond(client, '200 OK', 'text/html; charset=utf-8', html, 'Content-Security-Policy: ' .. M.CSP .. '\r\nX-Frame-Options: DENY\r\n' .. (cookie and ('Set-Cookie: %s; Path=/; HttpOnly; SameSite=Strict\r\n'):format(cookie) or ''))
end

M.respond, M.json = respond, json

return M
