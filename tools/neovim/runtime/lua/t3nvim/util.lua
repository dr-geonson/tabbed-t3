-- Utility helpers shared by the t3-neovim Lua runtime.
--
-- Adapted from vscode-neovim's runtime/lua/vscode/util.lua (MIT license):
-- https://github.com/vscode-neovim/vscode-neovim

local M = {}

local fn, api = vim.fn, vim.api

---@param line string
---@param byte_col integer 1-based byte column
---@param buf integer
---@return string|nil
function M.get_char_at(line, byte_col, buf)
  if not buf or buf == 0 then
    buf = api.nvim_get_current_buf()
  end
  local line_str = fn.getbufoneline(buf, line)
  local char_idx = fn.charidx(line_str, byte_col - 1)
  local char_nr = fn.strgetchar(line_str, char_idx)
  if char_nr ~= -1 then
    return fn.nr2char(char_nr)
  end
  return nil
end

---Returns the zero-indexed line `row` of `bufnr` (or "").
---@param bufnr integer
---@param row integer zero-indexed line number
---@return string
function M.get_line(bufnr, row)
  local lines = api.nvim_buf_get_lines(bufnr, row, row + 1, false)
  return lines[1] or ""
end

local str_utf16index = fn.has("nvim-0.11") == 1
    and function(text, byte_col)
      return vim.str_utfindex(text, "utf-16", byte_col)
    end
  or function(text, byte_col)
    return select(2, vim.str_utfindex(text, byte_col))
  end

---Convert a zero-based byte column to a zero-based UTF-16 column.
---@param text string the line the column belongs to
---@param byte_col integer zero-indexed byte column, clamped to `text`
---@return integer
function M.utf16_col(text, byte_col)
  byte_col = math.max(0, math.min(byte_col, #text))
  return byte_col == 0 and 0 or str_utf16index(text, byte_col)
end

---Byte column just past the character `byte_col` points into.
---@param text string
---@param byte_col integer zero-indexed byte column
---@return integer
local function byte_after_char(text, byte_col)
  byte_col = math.max(0, math.min(byte_col, #text))
  if byte_col == #text then
    return byte_col
  end
  return byte_col + vim.str_utf_end(text, byte_col + 1) + 1
end

---@param buf integer
---@param line integer one-indexed line
---@param byte_col integer zero-indexed byte column
---@return {line: integer, character: integer}
function M.lsp_position(buf, line, byte_col)
  return {
    line = line - 1,
    character = M.utf16_col(M.get_line(buf, line - 1) or "", byte_col),
  }
end

---Convert an inclusive Nvim byte range to an exclusive LSP range.
---@param buf integer
---@param start_line integer one-indexed
---@param start_col integer zero-indexed byte column
---@param end_line integer one-indexed
---@param end_col integer zero-indexed byte column, inclusive
---@return {start: table, ["end"]: table}
function M.lsp_range(buf, start_line, start_col, end_line, end_col)
  local end_text = M.get_line(buf, end_line - 1) or ""
  if vim.o.selection ~= "exclusive" then
    -- Step over the whole character: adding one UTF-16 unit splits a surrogate pair.
    end_col = byte_after_char(end_text, end_col)
  end
  local end_char = M.utf16_col(end_text, end_col)
  return {
    start = M.lsp_position(buf, start_line, start_col),
    ["end"] = { line = end_line - 1, character = end_char },
  }
end

---@param a {line: integer, character: integer}
---@param b {line: integer, character: integer}
---@return -1|0|1
function M.compare_position(a, b)
  if a.line > b.line then
    return 1
  elseif a.line == b.line and a.character > b.character then
    return 1
  elseif a.line == b.line and a.character == b.character then
    return 0
  end
  return -1
end

-- Since Nvim 0.10.0 virtcol2col returns the first byte of a multibyte
-- character. We need the column of the last byte, which matches the selected
-- region in Nvim. See https://github.com/neovim/neovim/issues/29786
if fn.has("nvim-0.10.0") == 0 then
  M.virtcol2col = fn.virtcol2col
else
  M.virtcol2col = function(winid, lnum, virtcol)
    local byte_idx = fn.virtcol2col(winid, lnum, virtcol) - 1
    local buf = api.nvim_win_get_buf(winid)
    local line = M.get_line(buf, lnum - 1) or ""
    local char_idx = fn.charidx(line, byte_idx)
    local prefix = fn.strcharpart(line, 0, char_idx + 1)
    return #prefix
  end
end

---Convert a zero-based UTF-16 column to a zero-based byte column.
---@param text string
---@param character integer
---@return integer
function M.byte_col(text, character)
  character = math.max(0, character or 0)
  if character == 0 or #text == 0 then
    return 0
  end
  local utf16_len = M.utf16_col(text, #text)
  character = math.min(character, utf16_len)
  local ok, byte_col = pcall(vim.str_byteindex, text, character, true)
  if not ok or type(byte_col) ~= "number" then
    -- Character index past the end of the line: clamp to the line length.
    byte_col = #text
  end
  return math.max(0, math.min(byte_col, #text))
end

return M
