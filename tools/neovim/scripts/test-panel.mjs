// Run against the checkout's browser harness. T3 file I/O is mocked by its existing fixture.
import * as NodeURL from "node:url";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { NeovimBridge } from "../bridge/src/nvim-bridge.mjs";
import { generatePairingToken, startBridgeServer } from "../bridge/src/server.mjs";
const repo = NodeURL.fileURLToPath(new URL("../../../", import.meta.url));
const dir = "apps/web/src/components/files/";
const source = await NodeFSP.readFile(
  NodePath.resolve(repo, dir + "FilePreviewPanel.browser.test.tsx"),
  "utf8",
);
const extra = await NodeFSP.readFile(
  new URL("../test/panel.fixture.tsx.txt", import.meta.url),
  "utf8",
);
const bridge = new NeovimBridge({ clean: !process.argv.includes("--user-config") });
const token = generatePairingToken();
const proof = generatePairingToken();
const manual = process.argv.includes("--manual");
const test = dir + "NeovimLocal" + process.pid + ".browser.test.tsx";
let server;
let created = false;
try {
  await bridge.start();
  server = await startBridgeServer({ bridge, token, proof, port: manual ? 17373 : 0 });
  const credentials = JSON.stringify({ port: server.port, token, proof });
  const fixture = manual
    ? source
    : source
        .replace(
          "const noConfig = Atom.make(null);",
          'const noConfig = Atom.make({ homeDirectory: "/home/test", environment: { capabilities: {}, platform: { os: "darwin" } } });',
        )
        .replace(
          "useProjectFileQuery: () => {",
          "useProjectFileQuery: (_id, cwd, relative, enabled) => {",
        )
        .replace(
          "data: optimistic ?? state.file,",
          `data: enabled && cwd === "/home/test" && relative === ".local/state/t3-neovim/session.json" ? { contents: ${JSON.stringify(credentials)} } : optimistic ?? state.file,`,
        );
  const shot = NodePath.resolve(repo, "apps/web/node_modules/.cache/neovim-test.png");
  await NodeFSP.writeFile(
    NodePath.resolve(repo, test),
    fixture +
      "\n" +
      extra
        .replaceAll("__MANUAL__", String(manual))
        .replaceAll("__SNEAK__", String(process.argv.includes("--sneak")))
        .replace("__PAIR__", token)
        .replace("__LANDSHOT__", shot.replace("test.png", "landed.png"))
        .replace("__HINTSHOT__", shot.replace("test.png", "sneak.png"))
        .replace("__SHOT__", shot),
    { flag: "wx", mode: 0o600 },
  );
  created = true;
  const runner = NodeChildProcess.spawn(
    "./node_modules/.bin/vp",
    ["test", "run", test, "-t", "pairs a real Neovim", "--testTimeout=25000"],
    { cwd: repo, stdio: "inherit" },
  );
  process.exitCode = await new Promise((r) => runner.once("exit", (code) => r(code ?? 1)));
} finally {
  if (created) await NodeFSP.unlink(NodePath.resolve(repo, test)).catch(() => {});
  await server?.close();
  await bridge.stop();
}
