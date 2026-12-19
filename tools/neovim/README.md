# Neovim in tabbed-t3

The local file editor can send normal, visual and command-line input to a real
`nvim --embed` process. T3 handles text input, including IME composition, and
synchronizes edits with Neovim. One editable local file can be connected at a time.

## Set up the desktop frontend

Skip this step if the desktop app already uses a build of this fork with Neovim.
From the repository root, use the Node.js and pnpm versions pinned by the repository.

```sh
pnpm install --frozen-lockfile
pnpm --filter @t3tools/web build
```

In T3 Code, choose **View → Use Custom Frontend…** and select `apps/web/dist`.
Use a trusted checkout compatible with your desktop version. See the
[custom frontend guide](../../docs/user/custom-frontends.md) for details.

## Start the bridge

Install Neovim on your PATH (tested with 0.11.5). The bridge is optional and has
its own npm lockfile. From the repository root, run the following with Node.js 20 or newer.

```sh
cd tools/neovim
npm ci
```

**Automatic connection on macOS.** Run `npm run autostart` once. It starts the
bridge immediately and registers a per-user LaunchAgent for future logins. Open a
local file in source view and look for **NORMAL** at the bottom. Under
**Settings → General → Neovim**, control automatic connection and jump highlighting
independently. Turning off automatic connection leaves the service running.

Run `npm run autostart:remove` from the same directory to stop and unregister the
service. Do this before moving the checkout or switching installations. Reinstall
the service after changing the Node.js or Neovim executable path.

**Manual pairing.** With the login service stopped, run `npm run bridge`, click
**Neovim** below the editor and paste the token from the terminal. Keep that
terminal open. The manual connection uses `127.0.0.1:17373`. To troubleshoot plugin
conflicts, restart with `npm run bridge -- --clean` and use the new token.

The login service picks a loopback port and rotates credentials on startup.
The desktop custom frontend reads `~/.local/state/t3-neovim/session.json` through
T3's local file access. Other clients with access to your home directory may
also be able to read it. Keep the file and pairing token private. A connected
client can run local commands through Neovim.

## Edit a file

Try `ciw`, type a word, press Escape, then use `w.` to repeat the change.
Use `u` to undo and Ctrl+R to redo. Click **Neovim** or use `:q` to disconnect.

**T3 autosave stays active.** The dot on the tab indicates a pending save.
`:w` requests an immediate save through T3. Check the editor for save errors.
Even `:q!` leaves changes in T3. Undo unwanted edits before disconnecting.

The bridge loads your normal Neovim configuration with `vim.g.t3code == 1`.
If you use [vim-sneak](https://github.com/justinmk/vim-sneak), try `swo` to
jump to the next `wo`, or `Swo` to go backwards. Highlights follow the search
as you type. The toggle only changes the highlights. Install and configure the
plugin in Neovim to enable the motion. Plugin windows and terminal UIs are
unsupported, and some insert-mode mappings may be handled by T3.

## Verify

From this directory, run `npm test` for bridge, session and input tests.
With the web workspace dependencies installed, run `npm run test:panel` to
exercise the editor against a clean Neovim process using simulated T3 file I/O.
Run `npm run test:panel -- --user-config --sneak` to include your own configuration
and vim-sneak. The panel tests use a temporary bridge and do not register a login service.

Parts of the runtime are adapted from
[vscode-neovim](https://github.com/vscode-neovim/vscode-neovim)
under the [MIT license](docs/vscode-neovim-LICENSE.txt).
