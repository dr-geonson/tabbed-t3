-- vim-sneak supplies the prompt lifecycle and the completed search pattern.
-- Preview word starts until the user supplies a character. Do not run a
-- search motion here: changing the view or search register breaks repeats.
local api, fn = vim.api, vim.fn
local utf16 = require("t3nvim.util").utf16_col
local M = {}
local prompting = false
local pending

function M.setup()
  local group = api.nvim_create_augroup("t3nvim.sneak", { clear = true })
  api.nvim_create_autocmd("User", {
    group = group,
    pattern = { "SneakEnter", "SneakLeave" },
    callback = function(ev)
      prompting = ev.match == "SneakEnter"
      if prompting then pending = nil end
    end,
  })
  api.nvim_create_autocmd("BufLeave", {
    group = group,
    callback = function()
      prompting, pending = false, nil
    end,
  })
end

local function targets(buf, reverse, pattern, landed, prefix)
  local cursor = api.nvim_win_get_cursor(0)
  local row, col = cursor[1], cursor[2]
  local first = reverse and math.max(1, row - 150) or row
  local last = reverse and row or math.min(api.nvim_buf_line_count(buf), row + 150)
  local matches = fn.matchbufline(buf, pattern, first, last)
  local result = {}
  local line, text
  for i = 1, #matches do
    local hit = matches[reverse and (#matches - i + 1) or i]
    local at_cursor = hit.lnum == row and hit.byteidx == col
    if hit.lnum ~= row or (landed and at_cursor)
      or (reverse and hit.byteidx < col) or (not reverse and hit.byteidx > col) then
      if line ~= hit.lnum then
        line = hit.lnum
        text = api.nvim_buf_get_lines(buf, line - 1, line, false)[1]
      end
      -- Only match the first character in prefix mode, so both occurrences
      -- in "www" remain eligible even if the first is under the cursor.
      local finish = hit.byteidx + #hit.text
      if prefix then finish = finish + #fn.matchstr(text, ".", finish) end
      table.insert(result, {
        line = line - 1,
        start = utf16(text, hit.byteidx),
        finish = utf16(text, finish),
        current = at_cursor,
      })
      if #result >= 1000 then break end
    end
  end
  return result
end

function M.update(buf, key)
  if prompting then
    if not pending then
      if key ~= "s" and key ~= "S" then return end
      pending = { reverse = key == "S" }
      return targets(buf, pending.reverse, [[\<\k\k\?]], false)
    end
    local char = key == "<lt>" and "<" or key
    if fn.strchars(char) ~= 1 then return end
    local case = fn["sneak#search#get_cs"](char, vim.g.sneak_opt.use_ic_scs)
    return targets(buf, pending.reverse, case .. [[\V]] .. fn.escape(char, "\\"), false, true)
  end

  local done = pending ~= nil
  pending = nil
  if not done and key ~= ";" and key ~= "," then return end
  if key == "<Esc>" or key == "<C-C>" or key == "<C-G>" or key == "<BS>" or key == "<Del>" then return end
  if fn.exists("#sneak#CursorMoved") == 0 then return end
  local search = vim.g["sneak#search#instance"]
  if search and search._searchpattern and search._searchpattern ~= "" then
    return targets(buf, search._search_options:find("b") ~= nil, search._searchpattern, true)
  end
end

return M
