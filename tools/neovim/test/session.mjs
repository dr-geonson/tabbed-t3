import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import { publishSession } from "../bridge/src/session.mjs";
import { readPairing } from "../../../apps/web/src/components/files/neovim/connection.ts";

const data = { port: 53500, token: "a".repeat(43), proof: "b".repeat(43) };

NodeTest.test(
  "private session can rotate and a previous process cannot clear the new file",
  async (t) => {
    const home = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "nvim-agent-test-"));
    t.after(() => NodeFSP.rm(home, { force: true, recursive: true }));
    const dir = NodePath.join(home, ".local/state/t3-neovim");
    const file = NodePath.join(dir, "session.json");
    const first = await publishSession(data, home);
    NodeAssert.equal((await NodeFSP.stat(dir)).mode & 0o777, 0o700);
    NodeAssert.equal((await NodeFSP.stat(file)).mode & 0o777, 0o600);
    NodeAssert.deepEqual(readPairing(await NodeFSP.readFile(file, "utf8")), data);
    const next = { ...data, port: 53501 };
    const second = await publishSession(next, home);
    await first();
    NodeAssert.deepEqual(readPairing(await NodeFSP.readFile(file, "utf8")), next);
    await second();
    await NodeAssert.rejects(NodeFSP.stat(file), { code: "ENOENT" });
    await NodeFSP.chmod(dir, 0o755);
    await NodeAssert.rejects(publishSession(data, home), /private/);
  },
);

NodeTest.test(
  "invalid discovery data cannot redirect connections or downgrade authentication",
  () => {
    for (const value of [
      "",
      "x".repeat(513),
      "{",
      "null",
      ...[
        { ...data, port: -1 },
        { ...data, port: 65536 },
        { ...data, port: "1234/other" },
        { ...data, proof: undefined },
        { ...data, token: "bad" },
      ].map((entry) => JSON.stringify(entry)),
    ])
      NodeAssert.equal(readPairing(value), undefined);
  },
);
