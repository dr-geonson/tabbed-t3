#!/usr/bin/env node
// t3-neovim bridge CLI.

import { NeovimBridge } from "./nvim-bridge.mjs";
import { publishSession } from "./session.mjs";
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  generatePairingToken,
  isLocalHost,
  startBridgeServer,
} from "./server.mjs";

const HELP = `t3-neovim bridge

Usage: t3-neovim-bridge [options]

Options:
  --port <port>     WebSocket port (default: ${DEFAULT_PORT}, env T3_NEOVIM_PORT)
  --host <host>     Address to bind (default: ${DEFAULT_HOST}, env T3_NEOVIM_HOST)
  --nvim <path>     Neovim executable (default: nvim, env T3_NEOVIM_NVIM)
  --clean           Start Neovim without the user's init.lua (debugging/tests)
  --managed         Private local session for the macOS login service
  --verbose         Log bridge diagnostics to stderr
  --allow-origin <origin>  Additional allowed browser origin (repeatable, env T3_NEOVIM_ALLOWED_ORIGINS)
  --version         Print version and exit
  --help            Show this help

A pairing token is printed once to stdout at startup; enter it in the T3
custom frontend to pair. Only loopback hosts are accepted.
`;

function parseArgs(argv) {
  const args = {
    port: process.env.T3_NEOVIM_PORT ? Number(process.env.T3_NEOVIM_PORT) : DEFAULT_PORT,
    host: process.env.T3_NEOVIM_HOST || DEFAULT_HOST,
    nvim: process.env.T3_NEOVIM_NVIM || "nvim",
    clean: process.env.T3_NEOVIM_CLEAN === "1",
    verbose: process.env.T3_NEOVIM_VERBOSE === "1",
    allowedOrigins: (process.env.T3_NEOVIM_ALLOWED_ORIGINS || "")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
    extraArgs: [],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`Missing value for ${arg}`);
      i += 1;
      return value;
    };
    switch (arg) {
      case "--managed":
        args.managed = true;
        break;
      case "--port":
        args.port = Number(next());
        break;
      case "--host":
        args.host = next();
        break;
      case "--nvim":
        args.nvim = next();
        break;
      case "--clean":
        args.clean = true;
        break;
      case "--verbose":
        args.verbose = true;
        break;
      case "--allow-origin":
        args.allowedOrigins.push(next());
        break;
      case "--version":
        args.version = true;
        break;
      case "--help":
      case "-h":
        args.help = true;
        break;
      default:
        if (arg === "--") {
          args.extraArgs.push(...argv.slice(i + 1));
          i = argv.length;
        } else {
          throw new Error(`Unknown option: ${arg}`);
        }
    }
  }
  if (!Number.isInteger(args.port) || args.port < 0 || args.port > 65535) {
    throw new Error(`Invalid port: ${args.port}`);
  }
  if (!isLocalHost(args.host)) {
    throw new Error(`Invalid host: ${args.host} (loopback addresses only)`);
  }
  return args;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.message}\n\n${HELP}`);
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    process.stdout.write(HELP);
    return;
  }
  if (args.version) {
    process.stdout.write("t3-neovim-bridge 0.1.0\n");
    return;
  }

  const log = (message) => {
    if (!args.verbose && !/listening|starting|ready|error|exited|failed/i.test(message)) return;
    process.stderr.write(`[t3-neovim] ${message}\n`);
  };

  const bridge = new NeovimBridge({
    nvimPath: args.nvim,
    clean: args.clean,
    extraArgs: args.extraArgs,
    log,
  });

  let server;
  let unpublish;
  let shuttingDown = false;
  const shutdown = async (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    await unpublish?.().catch(() => {});
    try {
      await server?.close();
    } catch {
      // ignore
    }
    try {
      await bridge.stop();
    } catch {
      // ignore
    }
    process.exit(code);
  };

  bridge.on("exit", (error) => {
    log(`Neovim exited: ${error.message}`);
    void shutdown(1);
  });

  // Random per-process pairing token (32 bytes, base64url). Printed once to
  // stdout at startup for manual pairing; never passed to log().
  const pairingToken = generatePairingToken();
  const proof = args.managed ? generatePairingToken() : undefined;
  if (!args.managed) process.stdout.write(`Pairing token: ${pairingToken}\n`);

  try {
    const info = await bridge.start();
    server = await startBridgeServer({
      bridge,
      token: pairingToken,
      host: args.managed ? DEFAULT_HOST : args.host,
      port: args.managed ? 0 : args.port,
      proof,
      desktopOnly: args.managed,
      log,
      allowedOrigins: args.allowedOrigins,
    });
    if (args.managed) {
      unpublish = await publishSession({ port: server.port, token: pairingToken, proof });
    }
    log(
      `listening on ws://${server.host}:${server.port} (nvim ${info.nvimVersion ? `${info.nvimVersion.major}.${info.nvimVersion.minor}.${info.nvimVersion.patch}` : "unknown"})`,
    );
  } catch (error) {
    log(`failed to start: ${error instanceof Error ? error.message : String(error)}`);
    await shutdown(1);
    return;
  }

  process.on("SIGINT", () => void shutdown(0));
  process.on("SIGTERM", () => void shutdown(0));
  process.on("uncaughtException", (error) => {
    log(`uncaught exception: ${error?.stack ?? error}`);
  });
  process.on("unhandledRejection", (error) => {
    log(`unhandled rejection: ${error?.stack ?? error}`);
  });
}

void main();
