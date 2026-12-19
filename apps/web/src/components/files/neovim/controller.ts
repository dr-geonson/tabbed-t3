import type { Editor, Position } from "@pierre/diffs/edit";
import { connect, type Pairing } from "./connection";
import { createSneakHighlights, type SneakTarget } from "./sneak";
import { nvimKey, textChange } from "./keys";

type Surface = Pick<
  Editor<"file">,
  "applyEdits" | "getText" | "getViewState" | "setSelections" | "focus"
>;
type Ui = {
  cmdline?: { firstc: string; prompt: string; content: string } | null;
  message?: { text: string; kind: string } | null;
  showcmd?: string;
};
type Result = {
  bufferId: number;
  state: {
    kind: string;
    sneak?: SneakTarget[];
    cursor: Position;
    selections: { anchor: Position; head: Position }[];
    active: boolean;
  };
  ui: Ui;
};
interface Options {
  root: HTMLElement;
  editor: Surface;
  path: string;
  pairing: Pairing;
  focus: boolean;
  status: (mode: string, detail: string) => void;
  flush: () => void;
  finish: (error?: string, retry?: boolean) => void;
}

const encoder = new TextEncoder();
const normalize = (s: string) => s.replace(/\r\n?/g, "\n");
let current: (() => void) | undefined;

export function startNeovim({
  root,
  editor,
  path,
  pairing,
  focus,
  status,
  flush,
  finish,
}: Options) {
  // One embedded UI has a single current window, mode and command line.
  current?.();
  current = end;
  const view = root.ownerDocument.defaultView!;
  const hints = createSneakHighlights(root);
  let disposed = false;
  let bufferId = 0;
  let mode = "";
  let command = "";
  let shadow = "";
  let insertStart: string | undefined;
  let applying = false;
  let leaving = false;
  let queue = Promise.resolve();
  const read = () => normalize(editor.getText() ?? "");
  function caret() {
    const s = editor.getViewState().selections?.at(-1);
    return s ? (s.direction === -1 ? s.start : s.end) : { line: 0, character: 0 };
  }
  const client = connect(pairing, event, () => end("Check the bridge and pairing token", true));
  function dispose() {
    if (current === end) current = undefined;
    disposed = true;
    view.removeEventListener("keydown", keydown, true);
    hints.clear();
    client.close();
  }
  function end(error?: string, retry = false) {
    if (disposed) return;
    dispose();
    finish(error, retry);
  }
  function enqueue(task: () => Promise<void>) {
    queue = queue
      .then(() => (disposed ? undefined : task()))
      .catch(() => end("Neovim disconnected", !bufferId));
  }
  function display(ui: Ui) {
    const cmd = ui.cmdline;
    command = cmd?.firstc === ":" ? cmd.content.trim() : "";
    status(
      mode,
      cmd ? (cmd.firstc || cmd.prompt) + cmd.content : ui.showcmd || ui.message?.text || "",
    );
  }
  function reflect({ state, ui }: Result) {
    if (disposed) return;
    if (!state.active) return end("Neovim switched buffers");
    if (state.kind === "insert" && mode !== "insert") insertStart = shadow;
    if (state.kind !== "insert") insertStart = undefined;
    mode = state.kind;
    hints.show(state.sneak);
    display(ui);
    if (mode === "command") return;
    const selected = mode === "visual" && state.selections.length > 0;
    const ranges = selected
      ? state.selections.map(({ anchor, head }) => ({ start: anchor, end: head }))
      : [{ start: state.cursor, end: state.cursor }];
    if (root.contains(root.ownerDocument.activeElement)) {
      editor.setSelections(
        ranges.map((range) => ({ ...range, direction: selected ? "forward" : "none" })),
      );
    }
  }

  function event(name: string, raw: unknown) {
    if (name === "welcome") {
      enqueue(async () => {
        shadow = read();
        const result = await client.request<Result>("attach", {
          path,
          lines: shadow.split("\n"),
          cursor: caret(),
        });
        if (disposed) return;
        if (read() !== shadow) return end("File changed while connecting. Try again.");
        bufferId = result.bufferId;
        view.addEventListener("keydown", keydown, true);
        if (focus)
          editor.focus({
            lineNumber: result.state.cursor.line + 1,
            character: result.state.cursor.character,
          });
        reflect(result);
      });
      return;
    }
    if (!bufferId) return;
    if (name === "ui") return display(raw as Ui);
    const data = raw as {
      bufferId: number;
      name: string;
      firstLine: number;
      lastLine: number;
      lines: string[];
    };
    if (data.bufferId !== bufferId) return;
    if (name === "action") {
      if (data.name === "save_buffer") flush();
      if (data.name === "quit") end();
    }
    if (name !== "bufferLines") return;
    // Never overwrite an unsent local edit (including a reload from disk).
    if (read() !== shadow) return end("Concurrent edit. Reconnect Neovim.");
    const rows = shadow.split("\n");
    const after = rows
      .slice(0, data.firstLine)
      .concat(data.lines, rows.slice(data.lastLine))
      .join("\n");
    const edit = textChange(shadow, after);
    if (!edit) return;
    applying = true;
    try {
      editor.applyEdits([{ range: { start: edit.start, end: edit.end }, newText: edit.text }]);
      shadow = after;
      if (read() !== after) end("Editor changed. Reconnect Neovim.");
    } finally {
      applying = false;
    }
  }

  function changed() {
    if (disposed || applying || !bufferId) return;
    hints.show();
    const next = read();
    enqueue(async () => {
      const change = textChange(shadow, next);
      if (!change) return;
      const lines = shadow.split("\n");
      const byte = (p: Position) => encoder.encode(lines[p.line]?.slice(0, p.character)).length;
      const { start, end, text } = change;
      const changes = [[start.line, byte(start), end.line, byte(end), text.split("\n")]];
      shadow = next;
      await client.request("syncChanges", { bufferId, changes, cursor: caret() });
    });
  }

  function keydown(e: KeyboardEvent) {
    if (e.defaultPrevented || !e.composedPath().includes(root)) return;
    const target = e.composedPath()[0] as HTMLElement | undefined;
    if (!target?.closest?.("[data-content]")) return;
    const native = mode === "insert" && !leaving;
    const keys = nvimKey(e, native);
    if (keys === null) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (native) leaving = true;
    enqueue(async () => {
      // A custom init may disable command abbreviations. Leave the shared process running.
      if (keys === "<CR>" && /^(q(uit)?|wq|x(it)?)!?$/.test(command)) {
        await client.request("input", { bufferId, keys: "<C-C>" });
        flush();
        end();
        return;
      }
      const cursor = mode === "normal" || mode === "insert" ? caret() : undefined;
      if (mode === "insert" && insertStart !== undefined) {
        const delta = textChange(insertStart, shadow);
        if (delta) {
          await client.request("dotRepeat", {
            bufferId,
            edits: delta.text,
            deletes: Array.from(delta.deleted).length,
          });
        }
        insertStart = shadow;
      }
      const result = await client.request<Result>("input", { bufferId, keys, cursor });
      leaving = false;
      reflect(result);
    });
  }

  return { dispose, changed, setHighlights: hints.setEnabled };
}
