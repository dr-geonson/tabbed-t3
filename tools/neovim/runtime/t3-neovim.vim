" t3-neovim runtime entry.
"
" Sourced by the bridge through `--cmd` before the user's init.lua runs, so
" `g:t3code` is already set when user configuration is evaluated.
"
" Portions of this runtime are adapted from vscode-neovim (MIT):
" https://github.com/vscode-neovim/vscode-neovim

let g:t3code = 1
let g:t3_neovim_runtime = fnamemodify(resolve(expand('<sfile>:p')), ':h')

lua << EOF
local runtime = vim.g.t3_neovim_runtime
vim.opt.rtp:prepend(runtime)

-- Lazy plugin managers (LazyVim/AstroNvim) may replace 'runtimepath' while
-- loading. Re-add our runtime directory once they are done.
local group = vim.api.nvim_create_augroup("t3nvim.rtp", { clear = true })
vim.api.nvim_create_autocmd("User", {
  group = group,
  pattern = "LazyDone",
  callback = function()
    vim.opt.rtp:prepend(runtime)
  end,
})

require("t3nvim").setup()
EOF

" ---------------------------------------------------------------------------
" RPC helpers
" ---------------------------------------------------------------------------

function! T3Notify(name, ...)
  call rpcnotify(g:t3_channel, 't3-action', {'name': a:name, 'args': a:000, 'buf': bufnr('%')})
endfunction

" ---------------------------------------------------------------------------
" Command overrides
"
" In the embedded Neovim, :q would exit the process, :e would load a file the
" host does not know about, and :w would fail because buffers are acwrite.
" Route these commands to the host or show a message instead.
" ---------------------------------------------------------------------------

function! s:t3Edit(command) abort
  echohl WarningMsg
  echomsg 'T3 Code: open files from the T3 file tree (' . a:command . ' is handled by T3).'
  echohl None
endfunction

function! s:t3SaveAndQuit(...) abort
  call T3Notify('save_buffer', 0)
  call T3Notify('quit', 0)
endfunction

function! s:t3Quit(...) abort
  call T3Notify('quit', a:0 > 0 ? a:1 : 0)
endfunction

command! -complete=file -bang -nargs=? Edit call <SID>t3Edit('edit')
command! -complete=file -bang -nargs=? Ex call <SID>t3Edit('edit')
command! -bang -nargs=? Enew call <SID>t3Edit('enew')
command! -bang -nargs=? Find call <SID>t3Edit('find')
command! -bang -nargs=? Quit call <SID>t3Quit(<q-bang> ==# '!')
command! -bang -nargs=? Wq call <SID>t3SaveAndQuit()
command! -bang -nargs=? Xit call <SID>t3SaveAndQuit()
command! -bang -nargs=? Qall call <SID>t3Quit(<q-bang> ==# '!')
command! -bang -nargs=? Wqall call <SID>t3SaveAndQuit()
command! -bang -nargs=? Xall call <SID>t3SaveAndQuit()

" Minimal altercmd (from vscode-neovim) so abbreviations like :q, :wq, :e and
" :x resolve to the host-aware commands above.
function! s:altercmd_define(...)
  let [buffer, original_name, alternate_name]
  \ = (a:000[0] ==? '<buffer>' ? [] : ['']) + a:000

  if original_name =~ '\['
    let [original_name_head, original_name_tail] = split(original_name, '[')
    let original_name_tail = substitute(original_name_tail, '\]', '', '')
  else
    let original_name_head = original_name
    let original_name_tail = ''
  endif

  let original_name_tail = ' ' . original_name_tail
  for i in range(len(original_name_tail))
    let lhs = original_name_head . original_name_tail[1:i]
    execute 'cnoreabbrev <expr>' buffer lhs
    \ '(getcmdtype() == ":" && getcmdline() ==# "' . lhs  . '")'
    \ '?' ('"' . alternate_name . '"')
    \ ':' ('"' . lhs . '"')
  endfor
endfunction

command! -bar -complete=command -nargs=* AlterCommand call s:altercmd_define(<f-args>)

AlterCommand e[dit] Edit
AlterCommand ex Ex
AlterCommand ene[w] Enew
AlterCommand fin[d] Find
AlterCommand q[uit] Quit
AlterCommand wq Wq
AlterCommand x[it] Xit
AlterCommand qa[ll] Qall
AlterCommand wqa[ll] Wqall
AlterCommand xa[ll] Xall

nnoremap ZZ <Cmd>Wq<CR>
nnoremap ZQ <Cmd>Quit<CR>
