import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { attach } from "neovim";

const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
export const RUNTIME_ENTRY = NodePath.resolve(__dirname, "../../runtime/t3-neovim.vim");

const DEFAULT_INPUT_FLUSH_TIMEOUT_MS = 32;
const STARTUP_TIMEOUT_MS = 20000;

function defaultLog() {}

function makeNvimLogger(log) {
  const write = (level, args) => {
    log(
      `[nvim:${level}] ${args.map((value) => (typeof value === "string" ? value : safeInspect(value))).join(" ")}`,
    );
  };
  return {
    level: "error",
    debug: (...args) => write("debug", args),
    info: (...args) => write("info", args),
    warn: (...args) => write("warn", args),
    error: (...args) => write("error", args),
  };
}

function safeInspect(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Normalize the Lua state table into the wire shape shared with the frontend. */
export function normalizeState(raw, bufferId) {
  const selections = Array.isArray(raw?.selections) ? raw.selections : [];
  return {
    active: Boolean(raw?.active),
    sneak: Array.isArray(raw?.sneak) ? raw.sneak : undefined,
    bufferId: typeof raw?.bufferId === "number" ? raw.bufferId : bufferId,
    rawMode: typeof raw?.rawMode === "string" ? raw.rawMode : "n",
    kind: typeof raw?.kind === "string" ? raw.kind : "normal",
    visual:
      raw?.visual === "char" || raw?.visual === "line" || raw?.visual === "block"
        ? raw.visual
        : null,
    blocking: Boolean(raw?.blocking),
    cursor: {
      line: Number.isFinite(raw?.cursor?.line) ? raw.cursor.line : 0,
      character: Number.isFinite(raw?.cursor?.character) ? raw.cursor.character : 0,
    },
    selections: selections
      .map((range) => ({
        anchor: {
          line: Number.isFinite(range?.start?.line) ? range.start.line : 0,
          character: Number.isFinite(range?.start?.character) ? range.start.character : 0,
        },
        head: {
          line: Number.isFinite(range?.end?.line) ? range.end.line : 0,
          character: Number.isFinite(range?.end?.character) ? range.end.character : 0,
        },
      }))
      .filter(Boolean),
    changedtick: Number.isFinite(raw?.changedtick) ? raw.changedtick : 0,
    modified: Boolean(raw?.modified),
  };
}

function severityOfKind(kind) {
  if (typeof kind !== "string") return "info";
  const lower = kind.toLowerCase();
  if (lower === "emsg" || lower === "echoerr" || lower === "lua_error" || lower.includes("error"))
    return "error";
  if (lower === "wmsg" || lower.includes("warn")) return "warning";
  return "info";
}

export class NeovimBridge extends NodeEvents.EventEmitter {
  constructor(options = {}) {
    super();
    this.nvimPath = options.nvimPath || process.env.T3_NEOVIM_NVIM || "nvim";
    this.clean = options.clean ?? false;
    this.extraArgs = options.extraArgs ?? [];
    this.log = options.log || defaultLog;
    this.runtimeEntry = options.runtimeEntry || RUNTIME_ENTRY;
    this.flushTimeoutMs = options.flushTimeoutMs ?? DEFAULT_INPUT_FLUSH_TIMEOUT_MS;

    /** @type {Map<number, {id: number, clientId: string|null, path: string, name: string, suppress: number}>} */
    this.buffers = new Map();
    /** @type {Map<string, Set<number>>} */
    this.clientBuffers = new Map();
    /** Serializes all requests that touch the Neovim UI/buffer state. */
    this.queue = Promise.resolve();

    this.proc = null;
    this.client = null;
    this.channelId = null;
    this.stopped = false;
    this.ready = false;
    this.nvimVersion = null;

    // UI state accumulated from redraw notifications until the next flush.
    this.ui = { cmdline: null, message: null, showcmd: "" };
    this.messageEntries = [];
    this.messageSeq = 0;
    this.lastUiJson = "";
    /** @type {Array<{resolve: (v: boolean) => void, timer: NodeJS.Timeout}>} */
    this.flushWaiters = [];
  }

  async start() {
    const args = [
      "-N",
      "--embed",
      "--cmd",
      `execute 'source' fnameescape('${this.runtimeEntry.replaceAll("'", "''")}')`,
    ];
    if (this.clean) args.push("--clean");
    args.push(...this.extraArgs);

    this.log(`starting ${this.nvimPath} ${args.join(" ")}`);
    const proc = NodeChildProcess.spawn(this.nvimPath, args, { stdio: ["pipe", "pipe", "pipe"] });
    this.proc = proc;

    let stderr = "";
    proc.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
      this.log(`[nvim stderr] ${String(chunk).trimEnd()}`);
    });

    const spawnPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Neovim did not spawn within ${STARTUP_TIMEOUT_MS}ms`)),
        STARTUP_TIMEOUT_MS,
      );
      proc.once("spawn", () => {
        clearTimeout(timer);
        resolve();
      });
      proc.once("error", (error) => {
        clearTimeout(timer);
        reject(new Error(`Failed to spawn Neovim (${this.nvimPath}): ${error.message}`));
      });
    });
    await spawnPromise;

    proc.on("exit", (code, signal) => {
      if (this.stopped) return;
      this.stopped = true;
      this.ready = false;
      const reason = `Neovim exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"})${stderr ? `: ${stderr.trim().split("\n").slice(-3).join(" | ")}` : ""}`;
      this.emit("exit", new Error(reason));
      this.#rejectAllWaiters();
    });
    proc.on("error", (error) => {
      this.log(`[nvim proc error] ${error.message}`);
    });

    const client = attach({ proc, options: { logger: makeNvimLogger(this.log) } });
    this.client = client;

    client.on("notification", (method, args) => {
      try {
        this.#onNotification(method, args);
      } catch (error) {
        this.log(`notification handler error (${method}): ${error?.stack ?? error}`);
      }
    });
    client.on("disconnect", () => {
      if (this.stopped) return;
      this.stopped = true;
      this.ready = false;
      this.emit("exit", new Error("Neovim disconnected"));
      this.#rejectAllWaiters();
    });
    client.on("request", (method, args, response) => {
      // The bridge does not implement any Neovim-initiated requests.
      try {
        response.send(`Unsupported request: ${method}`, true);
      } catch {
        // ignore
      }
    });

    this.channelId = await client.channelId;
    const [, version] = await client.request("nvim_get_api_info", []);
    this.nvimVersion = version?.version ?? null;

    await client.request("nvim_set_var", ["t3_channel", this.channelId]);
    await client.uiAttach(160, 50, {
      rgb: true,
      ext_cmdline: true,
      ext_messages: true,
      ext_linegrid: true,
      ext_multigrid: true,
    });
    // Prime the Lua module after user config has loaded.
    await this.#lua("setup", []);
    this.ready = true;
    this.log(
      `Neovim ${this.nvimVersion ? JSON.stringify(this.nvimVersion) : ""} ready (channel ${this.channelId})`,
    );
    return { channelId: this.channelId, nvimVersion: this.nvimVersion };
  }

  async stop() {
    this.stopped = true;
    this.ready = false;
    this.#rejectAllWaiters();
    const proc = this.proc;
    this.proc = null;
    this.client = null;
    if (proc && proc.exitCode === null) {
      try {
        proc.kill("SIGTERM");
      } catch {
        // ignore
      }
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try {
            proc.kill("SIGKILL");
          } catch {
            // ignore
          }
          resolve();
        }, 800);
        proc.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  attachBuffer(clientId, params) {
    return this.#run(async () => {
      // The embedded UI has one global mode and one input stream.
      if (this.buffers.size) throw new Error("Another file is using Neovim");
      const filePath = typeof params?.path === "string" ? params.path : "";
      const name = typeof params?.name === "string" ? params.name : filePath;
      const lines =
        Array.isArray(params?.lines) && params.lines.length > 0
          ? params.lines.map((line) => String(line))
          : [""];

      const bufObj = await this.client.request("nvim_create_buf", [true, false]);
      const bufferId = bufObj.data;
      const meta = { id: bufferId, clientId, path: filePath, name, suppress: 0 };
      this.buffers.set(bufferId, meta);
      this.#addClientBuffer(clientId, bufferId);

      try {
        await this.#lua("init_buffer", [bufferId, filePath, name, lines]);
        await this.#lua("focus_for_input", [bufferId]);
        if (params?.cursor && Number.isFinite(params.cursor.line)) {
          await this.#lua("set_cursor_if_active", [
            bufferId,
            params.cursor.line,
            params.cursor.character ?? 0,
          ]);
        }

        // Registering the callback also sends nvim_buf_attach(false). Requests
        // on the channel are ordered, so the state request below runs after it.
        bufObj.listen("lines", (...args) => this.#onBufLines(bufferId, args));

        const state = await this.#getStateInternal(bufferId);
        meta.state = state;
        return { bufferId, state, ui: this.#snapshotUi() };
      } catch (error) {
        this.buffers.delete(bufferId);
        this.#removeClientBuffer(clientId, bufferId);
        await this.#lua("delete_buffer", [bufferId]).catch(() => {});
        throw error;
      }
    });
  }

  detachBuffer(clientId, bufferId) {
    return this.#run(async () => {
      const meta = this.buffers.get(bufferId);
      if (!meta || (meta.clientId !== null && meta.clientId !== clientId)) return { ok: true };
      await this.#leaveMode();
      this.buffers.delete(bufferId);
      this.#removeClientBuffer(clientId, bufferId);
      await this.#lua("delete_buffer", [bufferId]).catch(() => {});
      return { ok: true };
    });
  }

  detachClient(clientId) {
    return this.#run(async () => {
      const ids = [...(this.clientBuffers.get(clientId) ?? [])];
      if (ids.length) await this.#leaveMode();
      for (const bufferId of ids) {
        this.buffers.delete(bufferId);
        await this.#lua("delete_buffer", [bufferId]).catch(() => {});
      }
      this.clientBuffers.delete(clientId);
      return { ok: true, detached: ids.length };
    }).catch((error) => {
      this.log(`detachClient failed: ${error?.message ?? error}`);
    });
  }

  async #leaveMode() {
    // A partially typed text object (ci, vi) blocks normal Lua calls until the next key.
    // Ctrl-C can interrupt a plugin's getchar() and leave a hit-enter prompt.
    await this.#sendInput("<Esc>");
  }

  async #sendInput(keys) {
    // Register before sending: Neovim may answer with a flush immediately.
    this.returnPrompt = false;
    const flush = this.#expectFlush();
    await this.client.request("nvim_input", [keys]);
    await flush;
    let check = await this.client.request("nvim_get_mode", []);
    // ext_messages can turn a plugin's repeated echoes (vim-sneak) into
    // hit-enter. Acknowledge only that notice, never confirm() or input().
    if (check.mode === "r" && check.blocking && this.returnPrompt) {
      const resume = this.#expectFlush();
      await this.client.request("nvim_input", ["<CR>"]);
      await resume;
      check = await this.client.request("nvim_get_mode", []);
    }
    return check;
  }

  input(clientId, bufferId, keys, cursor) {
    return this.#run(async () => {
      const meta = this.#requireBuffer(clientId, bufferId);
      // Only fast RPCs (input/get_mode) are safe while Nvim is waiting for a key.
      if (!meta.state?.blocking) {
        await this.#lua("focus_for_input", [bufferId]);
        if (cursor && Number.isFinite(cursor.line)) {
          await this.#lua("set_cursor_if_active", [bufferId, cursor.line, cursor.character ?? 0]);
        }
      }
      if (typeof keys !== "string" || keys.length === 0) {
        return { state: meta.state, ui: this.#snapshotUi() };
      }

      const check = await this.#sendInput(keys);
      meta.state = check.blocking
        ? { ...meta.state, sneak: undefined, blocking: true, rawMode: check.mode }
        : await this.#getStateInternal(bufferId, keys);
      return { state: meta.state, ui: this.#snapshotUi() };
    });
  }

  syncChanges(clientId, bufferId, changes, cursor) {
    return this.#run(async () => {
      const meta = this.#requireBuffer(clientId, bufferId);
      if (meta.state.blocking) throw new Error("Edit during pending Vim command");
      if (!Array.isArray(changes) || changes.length === 0) {
        return { tick: 0 };
      }
      meta.suppress += 1;
      try {
        await this.#lua("focus_for_input", [bufferId]);
        const args =
          cursor && Number.isFinite(cursor.line)
            ? [bufferId, changes, { line: cursor.line, character: cursor.character ?? 0 }]
            : [bufferId, changes];
        const tick = await this.#lua("handle_changes", args);
        return { tick };
      } finally {
        meta.suppress -= 1;
      }
    });
  }

  setCursor(clientId, bufferId, line, character) {
    return this.#run(async () => {
      this.#requireBuffer(clientId, bufferId);
      const active = await this.#lua("set_cursor_if_active", [bufferId, line ?? 0, character ?? 0]);
      return { active: Boolean(active) };
    });
  }

  startVisual(clientId, bufferId, anchor, head) {
    return this.#run(async () => {
      this.#requireBuffer(clientId, bufferId);
      await this.#lua("focus_for_input", [bufferId]);
      const flush = this.#expectFlush();
      const started = await this.#lua("start_visual", [bufferId, anchor, head]);
      if (!started) {
        // Nothing was fed to Neovim; resolve the waiter early.
        flush.cancel();
      } else {
        await flush;
      }
      return { state: await this.#getStateInternal(bufferId), ui: this.#snapshotUi() };
    });
  }

  dotRepeat(clientId, bufferId, edits, deletes) {
    return this.#run(async () => {
      this.#requireBuffer(clientId, bufferId);
      // Split across two RPC calls: Neovim processes the replayed keys queued in
      // the temporary window between handling the two requests, then the
      // restore request closes it (same trick as vscode-neovim).
      await this.#lua("dotrepeat_sync", [
        bufferId,
        typeof edits === "string" ? edits : "",
        deletes ?? 0,
      ]);
      await this.#lua("dotrepeat_restore", [bufferId]);
      return { ok: true };
    });
  }

  getState(clientId, bufferId) {
    return this.#run(async () => {
      const meta = this.#requireBuffer(clientId, bufferId);
      return {
        state: meta.state.blocking ? meta.state : await this.#getStateInternal(bufferId),
        ui: this.#snapshotUi(),
      };
    });
  }

  #run(task) {
    if (this.stopped || !this.client) {
      return Promise.reject(new Error("Neovim is not running"));
    }
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  #lua(fn, args = []) {
    const code =
      'local m = package.loaded["t3nvim"]; if not m then vim.opt.rtp:prepend(vim.g.t3_neovim_runtime); m = require("t3nvim") end; ' +
      `return m[${JSON.stringify(fn)}](...)`;
    return this.client.lua(code, args);
  }

  async #getStateInternal(bufferId, key) {
    const raw = await this.#lua("get_state", key ? [bufferId, key] : [bufferId]);
    return normalizeState(raw, bufferId);
  }

  #requireBuffer(clientId, bufferId) {
    const meta = this.buffers.get(bufferId);
    if (!meta) throw new Error(`Unknown buffer: ${bufferId}`);
    if (meta.clientId !== null && meta.clientId !== clientId) {
      throw new Error(`Buffer ${bufferId} belongs to another client`);
    }
    return meta;
  }

  #addClientBuffer(clientId, bufferId) {
    let set = this.clientBuffers.get(clientId);
    if (!set) {
      set = new Set();
      this.clientBuffers.set(clientId, set);
    }
    set.add(bufferId);
  }

  #removeClientBuffer(clientId, bufferId) {
    const set = this.clientBuffers.get(clientId);
    if (!set) return;
    set.delete(bufferId);
    if (set.size === 0) this.clientBuffers.delete(clientId);
  }

  #onBufLines(bufferId, args) {
    const meta = this.buffers.get(bufferId);
    if (!meta || meta.suppress > 0) return;
    // node-client invokes listeners with (buffer, changedtick, firstline, lastline, linedata, more)
    const tick = args[1];
    const firstLine = args[2];
    const lastLine = args[3];
    const lines = Array.isArray(args[4]) ? args[4] : [];
    const more = Boolean(args[5]);
    this.emit("event", {
      clientId: meta.clientId,
      method: "bufferLines",
      params: { bufferId, tick, firstLine, lastLine, lines, more },
    });
  }

  #onNotification(method, args) {
    if (method === "redraw") {
      this.#handleRedraw(args);
      return;
    }
    if (method === "t3-action") {
      const payload = args?.[0];
      if (!payload || typeof payload.name !== "string") return;
      const bufferId = typeof payload.buf === "number" ? payload.buf : null;
      const meta = bufferId !== null ? this.buffers.get(bufferId) : null;
      if (bufferId !== null && !meta) return;
      this.emit("event", {
        clientId: meta?.clientId ?? null,
        method: "action",
        params: {
          name: payload.name,
          bufferId: meta?.id ?? null,
          bang: Boolean(payload.bang),
          path: typeof payload.path === "string" ? payload.path : null,
          args: payload.args ?? [],
        },
      });
    }
  }

  #handleRedraw(events) {
    if (!Array.isArray(events)) return;
    for (const event of events) {
      if (!Array.isArray(event) || typeof event[0] !== "string") continue;
      const name = event[0];
      for (let index = 1; index < event.length; index += 1) {
        const call = event[index];
        switch (name) {
          case "cmdline_show":
            this.#onCmdlineShow(call);
            break;
          case "cmdline_pos":
            this.#onCmdlinePos(call);
            break;
          case "cmdline_hide":
            this.ui.cmdline = null;
            break;
          case "msg_show":
            this.#onMsgShow(call);
            break;
          case "msg_clear":
            this.messageEntries = [];
            this.ui.message = null;
            break;
          case "msg_showcmd":
            this.#onMsgShowcmd(call);
            break;
          case "flush":
            this.#onFlush();
            break;
          default:
            break;
        }
      }
    }
  }

  #onCmdlineShow(call) {
    if (!Array.isArray(call)) return;
    const [content, pos, firstc, prompt, _indent, level] = call;
    const text = Array.isArray(content)
      ? content
          .map((chunk) => (Array.isArray(chunk) ? String(chunk[1] ?? "") : String(chunk ?? "")))
          .join("")
      : "";
    this.ui.cmdline = {
      content: text,
      pos: Number.isFinite(pos) ? pos : text.length,
      firstc: typeof firstc === "string" ? firstc : "",
      prompt: typeof prompt === "string" ? prompt : "",
      level: Number.isFinite(level) ? level : 1,
    };
  }

  #onCmdlinePos(call) {
    if (!Array.isArray(call) || !this.ui.cmdline) return;
    const [pos, level] = call;
    if (Number.isFinite(level) && level !== this.ui.cmdline.level) return;
    if (Number.isFinite(pos)) this.ui.cmdline = { ...this.ui.cmdline, pos };
  }

  #onMsgShow(call) {
    if (!Array.isArray(call)) return;
    const [kind, content, replaceLast, _history, append] = call;
    if (kind === "return_prompt") {
      this.returnPrompt = true;
      return;
    }
    if (kind === "empty") return;
    const text = Array.isArray(content)
      ? content
          .map((chunk) => (Array.isArray(chunk) ? String(chunk[1] ?? "") : String(chunk ?? "")))
          .join("")
      : "";
    if (text.length === 0) return;
    const severity = severityOfKind(kind);
    const last = this.messageEntries.at(-1);
    if (!last) {
      this.messageEntries.push({ text, severity });
    } else if (replaceLast) {
      this.messageEntries[this.messageEntries.length - 1] = { text, severity };
    } else if (append) {
      last.text += text;
      if (severity === "error") last.severity = "error";
      else if (severity === "warning" && last.severity === "info") last.severity = "warning";
    } else {
      this.messageEntries.push({ text, severity });
    }
    if (this.messageEntries.length > 12) {
      this.messageEntries = this.messageEntries.slice(-12);
    }
    const severityOrder = { info: 0, warning: 1, error: 2 };
    const worst = this.messageEntries.reduce(
      (current, entry) =>
        severityOrder[entry.severity] > severityOrder[current] ? entry.severity : current,
      "info",
    );
    this.messageSeq += 1;
    this.ui.message = {
      text: this.messageEntries.map((entry) => entry.text).join("\n"),
      kind: worst,
      seq: this.messageSeq,
    };
  }

  #onMsgShowcmd(call) {
    if (!Array.isArray(call)) return;
    const entries = call[0];
    if (!Array.isArray(entries)) {
      this.ui.showcmd = "";
      return;
    }
    this.ui.showcmd = entries
      .map((entry) => (Array.isArray(entry) ? String(entry[1] ?? "") : String(entry ?? "")))
      .join("");
  }

  #snapshotUi() {
    return {
      cmdline: this.ui.cmdline ? { ...this.ui.cmdline } : null,
      message: this.ui.message ? { ...this.ui.message } : null,
      showcmd: this.ui.showcmd,
    };
  }

  #emitUiIfChanged() {
    const snapshot = this.#snapshotUi();
    const json = JSON.stringify(snapshot);
    if (json === this.lastUiJson) return;
    this.lastUiJson = json;
    this.emit("event", { clientId: null, method: "ui", params: snapshot });
  }

  #onFlush() {
    const waiters = this.flushWaiters.splice(0);
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(true);
    }
    this.#emitUiIfChanged();
  }

  #expectFlush() {
    let waiter;
    const promise = new Promise((resolve) => {
      const timer = setTimeout(() => {
        const index = this.flushWaiters.indexOf(waiter);
        if (index >= 0) this.flushWaiters.splice(index, 1);
        resolve(false);
      }, this.flushTimeoutMs);
      waiter = { resolve, timer };
      this.flushWaiters.push(waiter);
    });
    promise.cancel = () => this.#cancelExpectedFlush(waiter);
    return promise;
  }

  #cancelExpectedFlush(waiter) {
    const index = this.flushWaiters.indexOf(waiter);
    if (index >= 0) this.flushWaiters.splice(index, 1);
    clearTimeout(waiter.timer);
    waiter.resolve(false);
  }

  #rejectAllWaiters() {
    const waiters = this.flushWaiters.splice(0);
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(false);
    }
  }
}
