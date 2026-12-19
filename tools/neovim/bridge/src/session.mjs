import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";

// Publish only after listen succeeds. Never include this file in the web build.
export async function publishSession(session, root = NodeOS.homedir()) {
  const dir = NodePath.join(root, ".local/state/t3-neovim");
  await NodeFSP.mkdir(dir, { mode: 0o700, recursive: true });
  const stat = await NodeFSP.lstat(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077) {
    throw new Error("Neovim session directory must be private to this user");
  }
  const file = NodePath.join(dir, "session.json");
  const tmp = file + "." + process.pid;
  const contents = JSON.stringify(session);
  await NodeFSP.writeFile(tmp, contents, { flag: "wx", mode: 0o600 });
  await NodeFSP.rename(tmp, file);
  return async () => {
    if ((await NodeFSP.readFile(file, "utf8").catch(() => null)) === contents)
      await NodeFSP.unlink(file);
  };
}
