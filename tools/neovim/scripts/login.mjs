import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

if (!NodeFS.existsSync("/bin/launchctl")) throw new Error("Requires macOS launchd");
const label = "local.t3-neovim.bridge";
const domain = "gui/" + process.getuid();
const file = NodePath.join(NodeOS.homedir(), "Library/LaunchAgents", label + ".plist");
const cli = NodeURL.fileURLToPath(new URL("../bridge/src/cli.mjs", import.meta.url));
const run = (...args) => NodeChildProcess.execFileSync("/bin/launchctl", args, { stdio: "pipe" });
if (NodeFS.existsSync(file)) {
  const current = JSON.parse(
    NodeChildProcess.execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", file]),
  );
  if (current.Label !== label || current.ProgramArguments[1] !== cli) {
    throw new Error("This LaunchAgent belongs to another installation.");
  }
  let loaded = false;
  try {
    run("print", domain + "/" + label);
    loaded = true;
  } catch {}
  if (loaded) run("bootout", domain + "/" + label);
}
if (process.argv.includes("--remove")) {
  NodeFS.rmSync(file, { force: true });
  console.log("Removed Neovim login service.");
} else {
  const nvim = NodeChildProcess.execFileSync("/usr/bin/which", ["nvim"], {
    encoding: "utf8",
  }).trim();
  const plist = {
    Label: label,
    ProgramArguments: [process.execPath, cli, "--managed", "--nvim", nvim],
    WorkingDirectory: NodeOS.homedir(),
    RunAtLoad: true,
    KeepAlive: true,
    ThrottleInterval: 4,
    ProcessType: "Background",
    EnvironmentVariables: {
      PATH: [
        NodePath.dirname(nvim),
        NodePath.dirname(process.execPath),
        "/opt/homebrew/bin",
        "/usr/local/bin",
        NodePath.join(NodeOS.homedir(), ".local/bin"),
        "/usr/bin",
        "/bin",
        "/usr/sbin",
        "/sbin",
      ].join(":"),
    },
  };
  const xml = NodeChildProcess.execFileSync(
    "/usr/bin/plutil",
    ["-convert", "xml1", "-o", "-", "-"],
    {
      input: JSON.stringify(plist),
    },
  );
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  const tmp = file + "." + process.pid;
  NodeFS.writeFileSync(tmp, xml, { flag: "wx", mode: 0o600 });
  NodeFS.renameSync(tmp, file);
  run("bootstrap", domain, file);
  console.log("Installed Neovim login service.");
}
