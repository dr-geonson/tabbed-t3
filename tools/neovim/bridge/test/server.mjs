import * as NodeAssert from "node:assert/strict";
import * as NodeEvents from "node:events";
import * as NodeTest from "node:test";
import { WebSocket } from "ws";
import {
  generatePairingToken,
  isAllowedOrigin,
  isLocalHost,
  pairingSubprotocol,
  startBridgeServer,
} from "../src/server.mjs";

const TOKEN = "test-pairing-token-0123456789abcdef";

class MockBridge extends NodeEvents.EventEmitter {
  constructor() {
    super();
    this.ready = true;
    this.nvimVersion = { major: 0, minor: 11, patch: 0 };
    this.buffers = new Map();
    this.attachCalls = [];
    this.detachedClients = [];
  }

  async attachBuffer(clientId, params) {
    this.attachCalls.push({ clientId, params });
    return { bufferId: 7, state: { bufferId: 7 }, ui: null };
  }

  async detachBuffer() {
    return { ok: true };
  }

  async input() {
    return { state: null, ui: null };
  }

  async getState() {
    return { state: null, ui: null };
  }

  async detachClient(clientId) {
    this.detachedClients.push(clientId);
    this.emit("detached", clientId);
  }
}

function connect(url, { token, origin } = {}) {
  return new Promise((resolve, reject) => {
    const options = origin === undefined ? {} : { origin };
    const ws =
      token === undefined
        ? new WebSocket(url, options)
        : new WebSocket(url, pairingSubprotocol(token), options);
    let settled = false;
    ws.once("open", () => {
      settled = true;
      const incoming = NodeEvents.on(ws, "message", { close: ["close"] });
      async function messages(matches) {
        while (true) {
          const { value, done } = await incoming.next();
          if (done) throw new Error("Socket closed before expected message");
          const message = JSON.parse(value[0].toString("utf8"));
          if (matches(message)) return message;
        }
      }
      resolve({ ws, messages });
    });
    ws.once("error", (error) => {
      if (!settled) reject(error);
    });
  });
}

async function startTestServer(t, options = {}) {
  const bridge = new MockBridge();
  const logs = [];
  const server = await startBridgeServer({
    bridge,
    token: TOKEN,
    port: 0,
    log: (message) => logs.push(message),
    ...options,
  });
  t.after(async () => {
    await server.close();
  });
  return { bridge, server, logs, url: `ws://127.0.0.1:${server.port}/` };
}

NodeTest.test("generatePairingToken: 32 random bytes, base64url, unique", () => {
  const a = generatePairingToken();
  const b = generatePairingToken();
  NodeAssert.match(a, /^[A-Za-z0-9_-]{43}$/);
  NodeAssert.equal(Buffer.from(a, "base64url").length, 32);
  NodeAssert.notEqual(a, b);
});

NodeTest.test("isLocalHost accepts only loopback", () => {
  for (const host of ["127.0.0.1", "localhost", "::1", "[::1]"]) {
    NodeAssert.equal(isLocalHost(host), true, host);
  }
  for (const host of ["0.0.0.0", "::", "192.168.1.5", "example.com", "", undefined, null]) {
    NodeAssert.equal(isLocalHost(host), false, String(host));
  }
});

NodeTest.test("isAllowedOrigin accepts a Set of extra origins (Set.includes regression)", () => {
  NodeAssert.equal(
    isAllowedOrigin("https://extra.example", new Set(["https://extra.example"])),
    true,
  );
  NodeAssert.equal(isAllowedOrigin("https://extra.example", ["https://extra.example"]), true);
  NodeAssert.equal(
    isAllowedOrigin("https://other.example", new Set(["https://extra.example"])),
    false,
  );
});

NodeTest.test("isAllowedOrigin: T3 desktop, loopback web, and non-browser clients", () => {
  // Real T3 Code desktop origins (prod + dev), verified in the T3 checkout.
  NodeAssert.equal(isAllowedOrigin("t3code://app"), true);
  NodeAssert.equal(isAllowedOrigin("t3code-dev://app"), true);
  NodeAssert.equal(isAllowedOrigin("t3code://other"), false);
  // Local web dev frontends.
  NodeAssert.equal(isAllowedOrigin("http://localhost:5173"), true);
  NodeAssert.equal(isAllowedOrigin("http://127.0.0.1:5173"), true);
  NodeAssert.equal(isAllowedOrigin("http://[::1]:5173"), true);
  // Non-local / spoofed origins.
  NodeAssert.equal(isAllowedOrigin("https://evil.example"), false);
  NodeAssert.equal(isAllowedOrigin("http://localhost.evil.example"), false);
  NodeAssert.equal(isAllowedOrigin("http://user:pass@localhost:5173"), false);
  NodeAssert.equal(isAllowedOrigin("null"), false);
  NodeAssert.equal(isAllowedOrigin(""), false);
  // Non-browser local clients send no Origin.
  NodeAssert.equal(isAllowedOrigin(undefined), true);
  NodeAssert.equal(isAllowedOrigin(null), true);
});

NodeTest.test("startBridgeServer requires a token and a loopback host", async () => {
  const bridge = new MockBridge();
  await NodeAssert.rejects(() => startBridgeServer({ bridge, port: 0 }), /token/);
  await NodeAssert.rejects(() => startBridgeServer({ bridge, token: "", port: 0 }), /token/);
  await NodeAssert.rejects(() => startBridgeServer({ bridge, token: 42, port: 0 }), /token/);
  await NodeAssert.rejects(
    () => startBridgeServer({ bridge, token: TOKEN, host: "0.0.0.0", port: 0 }),
    /loopback/,
  );
  await NodeAssert.rejects(
    () => startBridgeServer({ bridge, token: TOKEN, host: "192.168.1.5", port: 0 }),
    /loopback/,
  );
  NodeAssert.equal(bridge.listenerCount("event"), 0);
});

NodeTest.test(
  "valid token + allowed origin connects and speaks the existing protocol",
  async (t) => {
    const { bridge, server, url } = await startTestServer(t);
    NodeAssert.ok(server.port > 0, "port: 0 binds an ephemeral port");

    const { ws, messages } = await connect(url, { token: TOKEN, origin: "t3code://app" });
    t.after(() => {
      try {
        ws.terminate();
      } catch {}
    });
    NodeAssert.equal(ws.protocol, pairingSubprotocol(TOKEN));

    const welcome = await messages((m) => m.type === "welcome");
    NodeAssert.equal(welcome.params.protocol, 1);
    NodeAssert.equal(typeof welcome.params.clientId, "string");

    ws.send(JSON.stringify({ type: "request", id: 1, method: "ping", params: {} }));
    const ping = await messages((m) => m.type === "response" && m.id === 1);
    NodeAssert.equal(ping.result.ok, true);

    ws.send(
      JSON.stringify({
        type: "request",
        id: 2,
        method: "attach",
        params: { path: "/tmp/example.txt", name: "example.txt", lines: [] },
      }),
    );
    const attach = await messages((m) => m.type === "response" && m.id === 2);
    NodeAssert.equal(attach.result.bufferId, 7);
    NodeAssert.equal(bridge.attachCalls.length, 1);
    NodeAssert.equal(bridge.attachCalls[0].clientId, welcome.params.clientId);
    NodeAssert.equal(bridge.attachCalls[0].params.path, "/tmp/example.txt");

    ws.send(JSON.stringify({ type: "request", id: 3, method: "nope", params: {} }));
    const unknown = await messages((m) => m.type === "response" && m.id === 3);
    NodeAssert.match(unknown.error.message, /Unknown method/);

    ws.send("not json");
    const invalid = await messages((m) => m.type === "response" && m.id === null);
    NodeAssert.match(invalid.error.message, /Invalid JSON/);

    const detached = NodeEvents.once(bridge, "detached");
    ws.close();
    NodeAssert.deepEqual(await detached, [welcome.params.clientId]);
  },
);

NodeTest.test(
  "missing or wrong token is rejected (401) and never reaches the bridge",
  async (t) => {
    const { bridge, url } = await startTestServer(t);
    await NodeAssert.rejects(() => connect(url, { origin: "t3code://app" }), /401/);
    await NodeAssert.rejects(
      () => connect(url, { token: "wrong-token-0123456789abcdef", origin: "t3code://app" }),
      /401/,
    );
    await NodeAssert.rejects(
      () => connect(url, { token: TOKEN.slice(1), origin: "t3code://app" }),
      /401/,
    );
    NodeAssert.equal(bridge.attachCalls.length, 0);
    NodeAssert.equal(bridge.detachedClients.length, 0);
  },
);

NodeTest.test(
  "multiple subprotocols are rejected; only the single pairing string works",
  async (t) => {
    const { url } = await startTestServer(t);
    await NodeAssert.rejects(
      () =>
        new Promise((resolve, reject) => {
          const ws = new WebSocket(url, [pairingSubprotocol(TOKEN), "extra"], {
            origin: "t3code://app",
          });
          ws.once("open", () => {
            ws.terminate();
            resolve();
          });
          ws.once("error", reject);
        }),
      /401/,
    );
  },
);

NodeTest.test("non-local origin is rejected (403) even with the valid token", async (t) => {
  const { bridge, url } = await startTestServer(t);
  await NodeAssert.rejects(
    () => connect(url, { token: TOKEN, origin: "https://evil.example" }),
    /403/,
  );
  NodeAssert.equal(bridge.attachCalls.length, 0);
});

NodeTest.test(
  "loopback web origin and no-origin clients connect with the valid token",
  async (t) => {
    const { url } = await startTestServer(t);
    const web = await connect(url, { token: TOKEN, origin: "http://localhost:5173" });
    await web.messages((m) => m.type === "welcome");
    web.ws.close();

    const local = await connect(url, { token: TOKEN });
    await local.messages((m) => m.type === "welcome");
    local.ws.close();
  },
);

NodeTest.test("extra allowed origins passed as an array are honored over the wire", async (t) => {
  const { url } = await startTestServer(t, { allowedOrigins: ["https://custom.example"] });
  const { ws, messages } = await connect(url, {
    token: TOKEN,
    origin: "https://custom.example",
  });
  await messages((m) => m.type === "welcome");
  ws.close();
});

NodeTest.test("health endpoint responds on the loopback HTTP server", async (t) => {
  const { server } = await startTestServer(t);
  const res = await fetch(`http://127.0.0.1:${server.port}/health`);
  NodeAssert.equal(res.status, 200);
  const body = await res.json();
  NodeAssert.equal(body.ok, true);
  NodeAssert.equal(body.name, "t3-neovim-bridge");
});

NodeTest.test("logs never contain the pairing token", async (t) => {
  const { logs, url } = await startTestServer(t);
  const { ws, messages } = await connect(url, { token: TOKEN, origin: "t3code://app" });
  ws.send(JSON.stringify({ type: "request", id: 1, method: "ping", params: {} }));
  await messages((m) => m.type === "response" && m.id === 1);
  const closed = NodeEvents.once(ws, "close");
  ws.close();
  await closed;
  await NodeAssert.rejects(() => connect(url, { token: "wrong-token-0123456789abcdef" }), /401/);
  await NodeAssert.rejects(
    () => connect(url, { token: TOKEN, origin: "https://evil.example" }),
    /403/,
  );
  for (const line of logs) {
    NodeAssert.equal(line.includes(TOKEN), false, `token leaked into log: ${line}`);
    NodeAssert.equal(line.includes("wrong-token"), false, `token leaked into log: ${line}`);
  }
});

NodeTest.test("close() is idempotent, removes bridge listeners, and stops accepting", async () => {
  const bridge = new MockBridge();
  const logs = [];
  const server = await startBridgeServer({
    bridge,
    token: TOKEN,
    port: 0,
    log: (message) => logs.push(message),
  });
  const url = `ws://127.0.0.1:${server.port}/`;
  const { ws, messages } = await connect(url, { token: TOKEN, origin: "t3code://app" });
  await messages((m) => m.type === "welcome");

  await server.close();
  await server.close();
  NodeAssert.equal(bridge.listenerCount("event"), 0);
  NodeAssert.equal(bridge.listenerCount("exit"), 0);
  await NodeAssert.rejects(() => connect(url, { token: TOKEN, origin: "t3code://app" }));
  try {
    ws.terminate();
  } catch {}
});

NodeTest.test(
  "managed server rejects browser origins and returns its proof to paired desktop clients",
  async (t) => {
    const proof = generatePairingToken();
    const { url } = await startTestServer(t, { desktopOnly: true, proof });
    await NodeAssert.rejects(
      connect(url, { origin: "http://localhost:5173", token: TOKEN }),
      /403/,
    );
    for (const origin of [undefined, "t3code://app"]) {
      await NodeAssert.rejects(connect(url, { origin }), /401/);
      const { ws, messages } = await connect(url, { origin, token: TOKEN });
      const welcome = await messages((msg) => msg.type === "welcome");
      NodeAssert.equal(welcome.params.proof, proof);
      ws.close();
    }
  },
);
