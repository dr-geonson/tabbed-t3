import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { NeovimBridge } from "../src/nvim-bridge.mjs";

async function open(t) {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-neovim-test-"));
  const bridge = new NeovimBridge({ clean: true });
  t.after(async () => {
    await bridge.stop();
    await NodeFSP.rm(dir, { force: true, recursive: true });
  });
  await bridge.start();
  const events = [];
  bridge.on("event", (e) => events.push(e));
  const file = { path: NodePath.join(dir, "example.txt"), lines: ["hello world", "second"] };
  const { bufferId: id, state } = await bridge.attachBuffer("owner", file);
  NodeAssert.ok(state.active);
  const key = (k) => bridge.input("owner", id, k).then((r) => r.state);
  const lines = () => bridge.client.request("nvim_buf_get_lines", [id, 0, -1, false]);
  return { bridge, id, events, key, lines, file, dir };
}

NodeTest.test("undo stops at the T3 snapshot and redo preserves edits", async (t) => {
  const { file, key, lines, events } = await open(t);
  events.length = 0;
  await key("u");
  NodeAssert.deepEqual(await lines(), file.lines);
  NodeAssert.equal(
    events.some((event) => event.method === "bufferLines"),
    false,
  );
  await key("x");
  NodeAssert.deepEqual(await lines(), ["ello world", "second"]);
  await key("u");
  await key("u");
  NodeAssert.deepEqual(await lines(), file.lines);
  await key("<C-R>");
  NodeAssert.deepEqual(await lines(), ["ello world", "second"]);
});

NodeTest.test("per-key ciw, UTF-8 byte patch, dot repeat, visual and host :w", async (t) => {
  const { bridge, id, events, key, lines, dir } = await open(t);
  for (const k of ["j", "k", "l", "h", "c", "i"]) await key(k);
  NodeAssert.equal((await key("w")).kind, "insert");
  NodeAssert.deepEqual(await lines(), [" world", "second"]);
  NodeAssert.ok(events.some((e) => e.method === "bufferLines" && e.params.lines[0] === " world"));
  events.length = 0;
  await bridge.syncChanges("owner", id, [[0, 0, 0, 0, ["안"]]], { line: 0, character: 1 });
  await bridge.syncChanges("owner", id, [[0, 3, 0, 3, ["녕"]]], { line: 0, character: 2 });
  NodeAssert.equal(
    events.some((e) => e.method === "bufferLines"),
    false,
  );
  await bridge.dotRepeat("owner", id, "안녕", 0);
  await key("<Esc>");
  await key("w");
  await key(".");
  NodeAssert.deepEqual(await lines(), ["안녕 안녕", "second"]);
  await key("0");
  await key("v");
  await key("i");
  const visual = await key("w");
  NodeAssert.equal(visual.kind, "visual");
  NodeAssert.equal(visual.selections[0].head.character, 2);
  await key("<Esc>");
  for (const k of [":", "w", "<CR>"]) await key(k);
  NodeAssert.ok(
    events.some(
      (e) => e.method === "action" && e.params.name === "save_buffer" && e.clientId === "owner",
    ),
  );
  NodeAssert.deepEqual(await NodeFSP.readdir(dir), []);
});

NodeTest.test("detach during pending motion, exclusive ownership and reconnect", async (t) => {
  const { bridge, id, file, key } = await open(t);
  await NodeAssert.rejects(bridge.input("other", id, "x"));
  await NodeAssert.rejects(bridge.attachBuffer("other", file));
  await key("c");
  await key("i");
  await bridge.detachClient("owner");
  NodeAssert.equal(bridge.buffers.size, 0);
  const next = await bridge.attachBuffer("other", file);
  NodeAssert.equal(next.state.rawMode, "n");
  NodeAssert.ok(next.state.active);
  await bridge.detachBuffer("other", next.bufferId);
  NodeAssert.equal(bridge.buffers.size, 0);
});
