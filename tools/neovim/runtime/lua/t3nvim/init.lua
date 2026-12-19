-- t3-neovim Lua runtime.
--
-- Runs inside the user's own Neovim (loaded through `--cmd` before init.lua).
-- The bridge drives it over Msgpack-RPC. Buffer synchronization, visual range
-- reporting and dot-repeat replay are adapted from vscode-neovim (MIT):
-- https://github.com/vscode-neovim/vscode-neovim

local api, fn = vim.api, vim.fn

local Util = require("t3nvim.util")
local Sneak = require("t3nvim.sneak")

local M = {}

local function classify_mode(mode)
  local first = mode:sub(1, 1)
  if first == "i" then
    return "insert", nil
  elseif first == "R" then
    return "replace", nil
  elseif mode == "v" then
    return "visual", "char"
  elseif mode == "V" then
    return "visual", "line"
  elseif mode == "\22" then
    return "visual", "block"
  elseif first == "c" then
    return "command", nil
  elseif first == "t" then
    return "terminal", nil
  elseif first == "s" or first == "S" or mode == "\19" then
    return "select", nil
  end
  return "normal", nil
end

---@param ev table
local function on_buf_write(ev)
  local buf = ev.buf
  local current_name = vim.fs.normalize(api.nvim_buf_get_name(buf))
  local target_name = ev.match ~= "" and vim.fs.normalize(ev.match) or current_name
  local path = vim.fs.normalize(vim.b[buf].t3_path or current_name)

  if target_name ~= current_name and target_name ~= path then
    api.nvim_echo({ { "T3 Code: writing to another path is not supported", "ErrorMsg" } }, false, {})
    return
  end

  vim.rpcnotify(vim.g.t3_channel, "t3-action", {
    name = "save_buffer",
    buf = buf,
    bang = vim.v.cmdbang == 1,
    path = path,
  })

  -- T3 confirms persistence separately. Do not report success before it writes.
  api.nvim_echo({ { "Save requested" } }, false, {})
end

function M.setup()
  Sneak.setup()
end

---@param buf integer
---@param path string
---@param name string
---@param lines string[]
function M.init_buffer(buf, path, name, lines)
  path = path or ""
  name = name or path

  api.nvim_buf_set_var(buf, "t3_buffer", true)
  api.nvim_buf_set_var(buf, "t3_path", path)
  api.nvim_buf_set_var(buf, "t3_name", name)

  local bufname = path
  if bufname == "" then
    bufname = name ~= "" and name or ("t3://" .. buf)
  end
  local ok = pcall(api.nvim_buf_set_name, buf, bufname)
  if not ok then
    -- E95: another (symlinked) buffer already owns the name. Keep the
    -- basename so filetype detection still works.
    local dir = vim.fs.dirname(bufname)
    local filename = vim.fs.basename(bufname)
    pcall(api.nvim_buf_set_name, buf, vim.fs.joinpath(dir, string.format("t3_%d_%s", buf, filename)))
  end

  -- Loading the host snapshot is not an edit. Otherwise the first 'u' can
  -- replace the file with the empty staging buffer and trigger T3 autosave.
  local undo = api.nvim_get_option_value("undolevels", { buf = buf, scope = "local" })
  api.nvim_set_option_value("undolevels", -1, { buf = buf, scope = "local" })
  api.nvim_buf_set_lines(buf, 0, -1, false, lines)
  api.nvim_set_option_value("undolevels", undo, { buf = buf, scope = "local" })

  vim.bo[buf].buftype = "acwrite"
  vim.bo[buf].buflisted = true
  vim.bo[buf].modifiable = true
  vim.bo[buf].modified = false
  vim.bo[buf].swapfile = false
  vim.bo[buf].undofile = false
  vim.bo[buf].fileencoding = "utf-8"

  local final_name = api.nvim_buf_get_name(buf)
  local ok_ft, matched = pcall(vim.filetype.match, { filename = final_name, buf = buf })
  if ok_ft and matched and matched ~= "" then
    vim.bo[buf].filetype = matched
  end

  local group = api.nvim_create_augroup("t3nvim.buf." .. buf, { clear = true })
  api.nvim_create_autocmd("BufWriteCmd", {
    group = group,
    buffer = buf,
    callback = on_buf_write,
  })

  return buf
end

---Make `buf` the buffer of the focused normal window for host-initiated input.
---Stays put when the user is interacting with a Neovim plugin window (float or
---prompt/help/nofile window), so pickers such as Telescope keep working.
---@param buf integer
function M.focus_for_input(buf)
  if not api.nvim_buf_is_valid(buf) then
    return false
  end
  local cur_win = api.nvim_get_current_win()
  local cur_buf = api.nvim_win_get_buf(cur_win)
  if cur_buf == buf then
    return true
  end

  local cfg = api.nvim_win_get_config(cur_win)
  local bt = vim.bo[cur_buf].buftype
  if cfg.relative ~= "" or (vim.bo[cur_buf].filetype ~= "alpha" and bt ~= "" and bt ~= "acwrite") then
    -- The user is in a plugin UI (floating picker, prompt, help, ...).
    return false
  end

  for _, win in ipairs(api.nvim_list_wins()) do
    local wcfg = api.nvim_win_get_config(win)
    if wcfg.relative == "" and api.nvim_win_get_buf(win) == buf then
      api.nvim_set_current_win(win)
      return true
    end
  end

  api.nvim_win_set_buf(cur_win, buf)
  return true
end

---Move the cursor of the current window to a zero-based UTF-16 position.
---@param buf integer
---@param line integer
---@param character integer
function M.set_cursor(buf, line, character)
  local line_count = api.nvim_buf_line_count(buf)
  if line_count == 0 then
    return
  end
  line = math.max(0, math.min(line or 0, line_count - 1))
  local text = Util.get_line(buf, line) or ""
  local byte_col = Util.byte_col(text, character or 0)
  api.nvim_win_set_cursor(0, { line + 1, byte_col })
end

---Set the cursor only when the current window is displaying `buf`.
---@param buf integer
---@param line integer
---@param character integer
---@return boolean
function M.set_cursor_if_active(buf, line, character)
  if api.nvim_get_current_buf() ~= buf then
    return false
  end
  M.set_cursor(buf, line, character)
  return true
end

---Apply host (T3 editor) document changes to the Neovim buffer.
---
---`changes` are `{start_row, start_col_byte, end_row, end_col_byte, lines}`
---tuples whose positions are all relative to the document *before* the batch
---and sorted ascending. They are applied bottom-up so earlier positions stay
---valid. When `cursor` is given, move the cursor to the editor's post-change
---position (zero-based line, UTF-16 column).
---@param buf integer
---@param changes table[]
---@param cursor? {line: integer, character: integer}
---@return integer changedtick
function M.handle_changes(buf, changes, cursor)
  local ro = vim.bo[buf].readonly
  local ma = vim.bo[buf].modifiable
  vim.bo[buf].readonly = false
  vim.bo[buf].modifiable = true

  local ok, err = pcall(function()
    for i = #changes, 1, -1 do
      local change = changes[i]
      local start_row = math.max(0, change[1])
      local start_col = math.max(0, change[2])
      local end_row = math.max(0, change[3])
      local end_col = math.max(0, change[4])
      api.nvim_buf_set_text(buf, start_row, start_col, end_row, end_col, change[5] or {})
    end
  end)

  vim.bo[buf].readonly = ro
  vim.bo[buf].modifiable = ma

  if not ok then
    error(err)
  end

  if type(cursor) == "table" and api.nvim_get_current_buf() == buf then
    M.set_cursor(buf, cursor.line, cursor.character)
  end

  return api.nvim_buf_get_changedtick(buf)
end

---Report the editor selections for the current window, in the same shape as
---vscode-neovim's `get_selections`: a list of ranges whose `start`/`end`
---directions encode the visual anchor and cursor.
---@param win? integer
---@return table[]
function M.get_selections(win)
  win = win or api.nvim_get_current_win()
  local buf = api.nvim_win_get_buf(win)
  local mode = api.nvim_get_mode().mode
  local is_visual = mode:match("[vV\x16]")

  local function wincall(cb)
    return api.nvim_win_call(win, cb)
  end

  if not is_visual then
    local cursor = api.nvim_win_get_cursor(win)
    local pos = Util.lsp_position(buf, cursor[1], cursor[2])
    return { { start = pos, ["end"] = pos } }
  end

  -- linewise / charwise visual
  if mode:lower() == "v" then
    local start_pos, end_pos
    wincall(function()
      start_pos = { fn.line("v"), fn.col("v") - 1 }
      end_pos = { fn.line("."), fn.col(".") - 1 }
    end)
    local start_from_left = true

    if start_pos[1] > end_pos[1] or (start_pos[1] == end_pos[1] and start_pos[2] > end_pos[2]) then
      start_from_left = false
      start_pos, end_pos = end_pos, start_pos
    end

    if mode == "V" then
      start_pos = { start_pos[1], 0 }
      end_pos = { end_pos[1], #(fn.getbufline(buf, end_pos[1])[1] or "") }
    end

    local range = Util.lsp_range(buf, start_pos[1], start_pos[2], end_pos[1], end_pos[2])
    if not start_from_left then
      range = { start = range["end"], ["end"] = range.start }
    end
    return { range }
  end

  -- blockwise visual
  local ranges = {}
  local start_line_1, end_line_1, start_vcol, end_vcol
  wincall(function()
    start_line_1 = fn.line("v")
    end_line_1 = fn.line(".")
    start_vcol = fn.virtcol("v")
    end_vcol = fn.virtcol(".")
  end)
  local curr_line_1 = end_line_1
  local top_to_bottom = start_line_1 < end_line_1
    or (start_line_1 == end_line_1 and start_vcol <= end_vcol)
  local start_from_left = end_vcol >= start_vcol
  if start_line_1 > end_line_1 then
    start_line_1, end_line_1 = end_line_1, start_line_1
  end
  if start_vcol > end_vcol then
    start_vcol, end_vcol = end_vcol, start_vcol
  end

  for line_1 = start_line_1, end_line_1 do
    local line_0 = line_1 - 1
    local line_text = fn.getbufline(buf, line_1)[1] or ""
    local line_diswidth = wincall(function()
      return fn.strdisplaywidth(line_text)
    end)
    if start_vcol > line_diswidth then
      if line_1 == curr_line_1 then
        local pos = { line = line_0, character = Util.utf16_col(line_text, #line_text) }
        table.insert(ranges, { start = pos, ["end"] = pos })
      end
    else
      local start_col = Util.virtcol2col(win, line_1, start_vcol)
      local end_col = Util.virtcol2col(win, line_1, end_vcol)
      local start_col_offset = fn.strlen(Util.get_char_at(line_1, start_col, buf) or "")
      local end_col_offset = fn.strlen(Util.get_char_at(line_1, end_col, buf) or "")
      local range = Util.lsp_range(
        buf,
        line_1,
        math.max(0, start_col - start_col_offset),
        line_1,
        math.max(0, end_col - end_col_offset)
      )
      if not start_from_left then
        range = { start = range["end"], ["end"] = range.start }
      end
      table.insert(ranges, range)
    end
  end

  if #ranges == 0 then
    local cursor = api.nvim_win_get_cursor(win)
    local pos = Util.lsp_position(buf, cursor[1], cursor[2])
    return { { start = pos, ["end"] = pos } }
  end

  if top_to_bottom then
    local ret = {}
    for i = #ranges, 1, -1 do
      table.insert(ret, ranges[i])
    end
    return ret
  end
  return ranges
end

---Start a visual selection matching the host's selection.
---@param buf integer
---@param anchor {line: integer, character: integer}
---@param active {line: integer, character: integer}
---@return boolean
function M.start_visual(buf, anchor, active)
  if buf ~= api.nvim_get_current_buf() then
    return false
  end

  local anchor_line = anchor.line + 1
  local active_line = active.line + 1
  local anchor_text = Util.get_line(buf, anchor.line) or ""
  local active_text = Util.get_line(buf, active.line) or ""
  local anchor_col = Util.byte_col(anchor_text, anchor.character)
  local active_col = Util.byte_col(active_text, active.character)

  -- Vim's visual end is inclusive of the character under the cursor; the host
  -- range is end-exclusive. Step back one character when the positions differ.
  if anchor.line ~= active.line or anchor.character ~= active.character then
    if anchor.line > active.line or (anchor.line == active.line and anchor.character > active.character) then
      anchor_col = math.max(0, M._prev_char_byte(anchor_text, anchor_col))
    else
      active_col = math.max(0, M._prev_char_byte(active_text, active_col))
    end
  end

  local v = fn.visualmode(1)
  pcall(api.nvim_buf_set_mark, buf, "<", anchor_line, anchor_col, {})
  pcall(api.nvim_buf_set_mark, buf, ">", active_line, active_col, {})
  api.nvim_feedkeys((v == "V" or v == "\22") and "gvv" or "gv", "n", false)
  return true
end

---Byte index of the character preceding `byte_col` (0 when at line start).
---@param text string
---@param byte_col integer
---@return integer
function M._prev_char_byte(text, byte_col)
  if byte_col <= 0 then
    return 0
  end
  local idx = fn.charidx(text, byte_col - 1)
  if idx <= 0 then
    return 0
  end
  local prefix = fn.strcharpart(text, 0, idx)
  return #prefix
end

---Return the current Neovim state for `buf`.
---@param buf integer
---@return table
function M.get_state(buf, key)
  local mode_info = api.nvim_get_mode()
  local mode = mode_info.mode
  local kind, visual = classify_mode(mode)
  local active = api.nvim_get_current_buf() == buf

  local cursor_pos = { line = 0, character = 0 }
  local selections = {}
  if active then
    local cursor = api.nvim_win_get_cursor(0)
    cursor_pos = Util.lsp_position(buf, cursor[1], cursor[2])
    selections = M.get_selections()
  end

  -- A missing or changed plugin API must never interrupt editing.
  local ok, hints = false, nil
  if active and key then ok, hints = pcall(Sneak.update, buf, key) end
  return {
    sneak = ok and hints or nil,
    active = active,
    bufferId = buf,
    rawMode = mode,
    kind = kind,
    visual = visual,
    blocking = mode_info.blocking,
    cursor = cursor_pos,
    selections = selections,
    changedtick = api.nvim_buf_get_changedtick(buf),
    modified = vim.bo[buf].modified,
  }
end

--

---Replay an insert-mode edit record in a temporary buffer so Neovim's `.`
---repeat works. Adapted from vscode-neovim's internal.lua: the bridge calls
---`dotrepeat_sync`, then (after Neovim has processed the queued keys) calls
---`dotrepeat_restore` to close the temporary window and return.
do
  local _curr_win, _temp_buf, _temp_win, _replaying
  local _block_insert = false

  local group = api.nvim_create_augroup("t3nvim.dotrepeat", { clear = true })
  api.nvim_create_autocmd("ModeChanged", {
    group = group,
    pattern = "*:i*",
    callback = function()
      _block_insert = vim.v.event.old_mode == "\22"
    end,
  })
  api.nvim_create_autocmd("InsertLeave", {
    group = group,
    callback = function()
      _block_insert = false
    end,
  })

  ---@param buf integer
  ---@param edits string
  ---@param deletes integer
  function M.dotrepeat_sync(buf, edits, deletes)
    if _block_insert then
      return
    end
    if api.nvim_buf_is_valid(buf) then
      M.focus_for_input(buf)
    end
    _replaying = true
    local ei = vim.opt.eventignore:get()
    vim.opt.eventignore = "all"

    _curr_win = api.nvim_get_current_win()
    _temp_buf = api.nvim_create_buf(false, true)
    _temp_win = api.nvim_open_win(_temp_buf, true, { external = true, width = 100, height = 50 })

    if deletes and deletes > 0 then
      api.nvim_buf_set_lines(_temp_buf, 0, -1, false, { ("x"):rep(deletes) })
      api.nvim_win_set_cursor(_temp_win, { 1, deletes })
      local bs = api.nvim_replace_termcodes(("<BS>"):rep(deletes), true, true, true)
      api.nvim_feedkeys(bs, "n", false)
    end
    api.nvim_feedkeys(edits or "", "n", true)

    vim.opt.eventignore = ei
  end

  function M.dotrepeat_restore()
    if not _replaying then
      return
    end
    _replaying = false
    local ei = vim.opt.eventignore:get()
    vim.opt.eventignore = "all"

    if _curr_win and api.nvim_win_is_valid(_curr_win) then
      api.nvim_set_current_win(_curr_win)
    end
    if _temp_win and api.nvim_win_is_valid(_temp_win) then
      pcall(api.nvim_win_close, _temp_win, true)
    end
    if _temp_buf and api.nvim_buf_is_valid(_temp_buf) then
      pcall(api.nvim_buf_delete, _temp_buf, { force = true })
    end

    vim.opt.eventignore = ei
  end
end

---Delete a buffer created by the bridge.
---@param buf integer
function M.delete_buffer(buf)
  pcall(api.nvim_buf_delete, buf, { force = true })
end

return M
