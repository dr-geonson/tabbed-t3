// The WebSocket subprotocol carries a pairing token because browsers cannot set
// arbitrary upgrade headers. Validate origins separately for browser clients.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import { WebSocketServer } from "ws";

export const DEFAULT_PORT = 17373;
export const DEFAULT_HOST = "127.0.0.1";
// T3 Code desktop app origins, verified against a local T3 Code checkout:
// production loads `t3code://app`, dev builds load `t3code-dev://app`, and a
// custom desktop frontend is served on that same desktop origin.
const BUILTIN_ALLOWED_ORIGINS = new Set(["t3code://app", "t3code-dev://app"]);
const MAX_PAYLOAD_BYTES = 32 * 1024 * 1024;

export const PAIRING_SUBPROTOCOL_PREFIX = "t3-neovim.";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

/** True only for loopback bind addresses. Remote binds are refused. */
export function isLocalHost(host) {
  if (typeof host !== "string") return false;
  const normalized = host
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, "$1");
  return LOCAL_HOSTS.has(normalized);
}

function toOriginSet(extraOrigins) {
  if (!extraOrigins) return new Set();
  if (typeof extraOrigins === "string") return new Set([extraOrigins]);
  if (extraOrigins instanceof Set || Array.isArray(extraOrigins)) return new Set(extraOrigins);
  if (typeof extraOrigins[Symbol.iterator] === "function") return new Set(extraOrigins);
  return new Set();
}

export function isAllowedOrigin(origin, extraOrigins = []) {
  if (origin === undefined || origin === null) return true; // non-browser local client
  if (Array.isArray(origin)) return origin.length === 1 && isAllowedOrigin(origin[0], extraOrigins);
  if (typeof origin !== "string" || origin.length === 0) return false;
  if (BUILTIN_ALLOWED_ORIGINS.has(origin)) return true;
  if (toOriginSet(extraOrigins).has(origin)) return true;
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    if (url.username || url.password) return false;
    return (
      url.hostname === "localhost" ||
      url.hostname === "127.0.0.1" ||
      url.hostname === "[::1]" ||
      url.hostname === "::1"
    );
  } catch {
    return false;
  }
}

/** Random 32-byte pairing token, base64url-encoded (43 chars). */
export function generatePairingToken() {
  return NodeCrypto.randomBytes(32).toString("base64url");
}

export function pairingSubprotocol(token) {
  return `${PAIRING_SUBPROTOCOL_PREFIX}${token}`;
}

/**
 * The client must pass a single Sec-WebSocket-Protocol value:
 * `t3-neovim.<token>`. Compared in constant time.
 */
export function hasValidPairingToken(headerValue, token) {
  if (typeof token !== "string" || token.length === 0) return false;
  if (typeof headerValue !== "string") return false;
  const offered = headerValue
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (offered.length !== 1) return false;
  const actual = Buffer.from(offered[0], "utf8");
  const expected = Buffer.from(pairingSubprotocol(token), "utf8");
  if (actual.length !== expected.length) return false;
  return NodeCrypto.timingSafeEqual(actual, expected);
}

function send(ws, message) {
  if (ws.readyState !== ws.OPEN) return;
  try {
    ws.send(JSON.stringify(message));
  } catch {
    // The close handler cleans up.
  }
}

function rejectUpgrade(socket, status, reason) {
  try {
    socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch {
    try {
      socket.destroy();
    } catch {
      // ignore
    }
  }
}

export async function startBridgeServer(options) {
  if (!options || typeof options !== "object") {
    throw new TypeError("startBridgeServer requires an options object");
  }
  const bridge = options.bridge;
  if (!bridge || typeof bridge.on !== "function" || typeof bridge.off !== "function") {
    throw new TypeError("startBridgeServer requires a bridge (EventEmitter-like with on/off)");
  }
  const token = options.token;
  if (typeof token !== "string" || token.length === 0) {
    throw new TypeError("startBridgeServer requires a pairing token (options.token)");
  }
  if (/[\s,]/.test(token)) {
    throw new TypeError("pairing token must not contain whitespace or commas");
  }
  const hostOption = options.host ?? DEFAULT_HOST;
  if (!isLocalHost(hostOption)) {
    throw new Error(
      `Refusing to bind non-local host: ${String(hostOption)} (loopback addresses only)`,
    );
  }
  const host = hostOption.trim().replace(/^\[(.*)\]$/, "$1");
  const port = options.port ?? DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${port}`);
  }
  const log = options.log || (() => {});
  const extraAllowed = toOriginSet(options.allowedOrigins);
  const expectedSubprotocol = pairingSubprotocol(token);

  /** @type {Map<string, {id: string, ws: import("ws").WebSocket}>} */
  const clients = new Map();

  const httpServer = NodeHttp.createServer((req, res) => {
    if (req.method === "GET" && (req.url === "/health" || req.url === "/")) {
      const body = JSON.stringify({
        ok: true,
        name: "t3-neovim-bridge",
        ready: Boolean(bridge.ready),
        nvimVersion: bridge.nvimVersion ?? null,
        buffers: bridge.buffers?.size ?? 0,
        pid: process.pid,
      });
      res.writeHead(200, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      res.end(body);
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("Not found");
  });

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_PAYLOAD_BYTES,
    handleProtocols: (protocols) =>
      protocols.has(expectedSubprotocol) ? expectedSubprotocol : false,
  });

  httpServer.on("upgrade", (req, socket, head) => {
    const origin = req.headers.origin;
    // Production Desktop strips its synthetic Origin for loopback connections.
    if (
      options.desktopOnly
        ? origin !== undefined && !BUILTIN_ALLOWED_ORIGINS.has(origin)
        : !isAllowedOrigin(origin, extraAllowed)
    ) {
      log("rejected WebSocket connection (origin)");
      rejectUpgrade(socket, 403, "Forbidden");
      return;
    }
    if (!hasValidPairingToken(req.headers["sec-websocket-protocol"], token)) {
      log("rejected WebSocket connection (unauthorized)");
      rejectUpgrade(socket, 401, "Unauthorized");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

  const methods = {
    attach: (clientId, params) => bridge.attachBuffer(clientId, params),
    detach: (clientId, params) => bridge.detachBuffer(clientId, params?.bufferId),
    input: (clientId, params) =>
      bridge.input(clientId, params?.bufferId, params?.keys, params?.cursor),
    syncChanges: (clientId, params) =>
      bridge.syncChanges(clientId, params?.bufferId, params?.changes, params?.cursor),
    setCursor: (clientId, params) =>
      bridge.setCursor(clientId, params?.bufferId, params?.line, params?.character),
    startVisual: (clientId, params) =>
      bridge.startVisual(clientId, params?.bufferId, params?.anchor, params?.head),
    dotRepeat: (clientId, params) =>
      bridge.dotRepeat(clientId, params?.bufferId, params?.edits, params?.deletes),
    getState: (clientId, params) => bridge.getState(clientId, params?.bufferId),
    ping: () => ({ ok: true, now: Date.now() }),
  };

  async function handleClientMessage(client, raw) {
    let message;
    try {
      message = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8"));
    } catch {
      send(client.ws, { type: "response", id: null, error: { message: "Invalid JSON" } });
      return;
    }
    if (!message || typeof message !== "object") return;
    if (message.type === "request") {
      const { id, method, params } = message;
      const handler =
        typeof method === "string" && Object.hasOwn(methods, method) ? methods[method] : null;
      if (!handler) {
        send(client.ws, {
          type: "response",
          id,
          error: { message: `Unknown method: ${String(method)}` },
        });
        return;
      }
      try {
        const result = await handler(client.id, params && typeof params === "object" ? params : {});
        send(client.ws, { type: "response", id, result: result ?? null });
      } catch (error) {
        send(client.ws, {
          type: "response",
          id,
          error: { message: error instanceof Error ? error.message : String(error) },
        });
      }
      return;
    }
    if (message.type === "ping") {
      send(client.ws, { type: "pong", id: message.id ?? null });
    }
  }

  wss.on("connection", (ws) => {
    const clientId = NodeCrypto.randomUUID();
    const client = { id: clientId, ws };
    clients.set(clientId, client);
    ws.isAlive = true;
    ws.on("pong", () => {
      ws.isAlive = true;
    });
    log(`client connected (total ${clients.size})`);
    send(ws, {
      type: "welcome",
      params: {
        protocol: 1,
        ...(options.proof ? { proof: options.proof } : {}),
        clientId,
        nvimVersion: bridge.nvimVersion ?? null,
      },
    });
    ws.on("message", (data) => {
      void handleClientMessage(client, data);
    });
    ws.on("close", () => {
      clients.delete(clientId);
      log(`client disconnected (total ${clients.size})`);
      try {
        const pending = bridge.detachClient?.(clientId);
        if (pending && typeof pending.catch === "function") pending.catch(() => {});
      } catch {
        // ignore
      }
    });
    ws.on("error", () => {
      // close handler cleans up
    });
  });

  const onBridgeEvent = (event) => {
    const message = { type: "event", event: event.method, params: event.params };
    if (event.clientId) {
      const client = clients.get(event.clientId);
      if (client) send(client.ws, message);
    } else {
      for (const client of clients.values()) send(client.ws, message);
    }
  };
  const onBridgeExit = (error) => {
    for (const client of clients.values()) {
      send(client.ws, {
        type: "event",
        event: "bridgeExit",
        params: { message: error instanceof Error ? error.message : String(error) },
      });
    }
  };
  bridge.on("event", onBridgeEvent);
  bridge.on("exit", onBridgeExit);

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {
        // ignore
      }
    }
  }, 30000);
  heartbeat.unref?.();

  let closePromise = null;

  async function closeWithFallback(closeFn, fallback, timeoutMs = 1000) {
    await new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          fallback?.();
        } catch {
          // ignore
        }
        resolve();
      }, timeoutMs);
      timer.unref?.();
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      try {
        closeFn(done);
      } catch {
        done();
      }
    });
  }

  function doClose() {
    clearInterval(heartbeat);
    try {
      bridge.off("event", onBridgeEvent);
    } catch {
      // ignore
    }
    try {
      bridge.off("exit", onBridgeExit);
    } catch {
      // ignore
    }
    for (const ws of wss.clients) {
      try {
        ws.close(1001, "bridge shutting down");
      } catch {
        // ignore
      }
    }
    return (async () => {
      await closeWithFallback(
        (done) => wss.close(done),
        () => {
          for (const ws of wss.clients) {
            try {
              ws.terminate();
            } catch {
              // ignore
            }
          }
        },
      );
      await closeWithFallback(
        (done) => httpServer.close(done),
        () => httpServer.closeAllConnections?.(),
      );
    })();
  }

  try {
    await new Promise((resolve, reject) => {
      const onError = (error) => {
        httpServer.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        httpServer.off("error", onError);
        resolve();
      };
      httpServer.once("error", onError);
      httpServer.once("listening", onListening);
      httpServer.listen(port, host);
    });
  } catch (error) {
    // Do not leak listeners/timers when the bind fails.
    clearInterval(heartbeat);
    try {
      bridge.off("event", onBridgeEvent);
    } catch {
      // ignore
    }
    try {
      bridge.off("exit", onBridgeExit);
    } catch {
      // ignore
    }
    try {
      wss.close(() => {});
    } catch {
      // ignore
    }
    if (httpServer.listening) {
      try {
        httpServer.close(() => {});
      } catch {
        // ignore
      }
    }
    throw error;
  }
  const address = httpServer.address();
  const boundPort = typeof address === "object" && address ? address.port : port;

  httpServer.on("error", (error) => {
    log(`server error (${error?.code ?? "unknown"})`);
  });
  wss.on("error", () => {
    log("websocket server error");
  });

  return {
    host,
    port: boundPort,
    async close() {
      if (!closePromise) closePromise = doClose();
      return closePromise;
    },
  };
}
