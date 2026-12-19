type EventHandler = (name: string, data: unknown) => void;

export interface Pairing {
  token: string;
  port: number;
  proof?: string;
}

export function readPairing(contents?: string): Pairing | undefined {
  if (!contents || contents.length > 512) return;
  try {
    const { port, token, proof } = JSON.parse(contents);
    if (
      Number.isInteger(port) &&
      port > 1023 &&
      port <= 65535 &&
      typeof token === "string" &&
      /^[\w-]{43}$/.test(token) &&
      typeof proof === "string" &&
      /^[\w-]{43}$/.test(proof)
    ) {
      return { port, token, proof };
    }
  } catch {
    return;
  }
}

export function connect(
  { token, port, proof }: Pairing,
  onEvent: EventHandler,
  onFailure: () => void,
) {
  const socket = new WebSocket("ws://127.0.0.1:" + port, "t3-neovim." + token);
  let sequence = 0;
  let closed = false;
  const pending = new Map<
    number,
    {
      resolve: (data: unknown) => void;
      reject: (error: Error) => void;
    }
  >();
  const deadline = window.setTimeout(fail, 5000);

  function close() {
    if (closed) return;
    closed = true;
    window.clearTimeout(deadline);
    socket.close();
    for (const entry of pending.values()) entry.reject(new Error("Disconnected"));
    pending.clear();
  }
  function fail() {
    if (closed) return;
    close();
    onFailure();
  }

  socket.onclose = fail;
  socket.onerror = fail;
  socket.onmessage = ({ data }) => {
    if (closed) return;
    try {
      const message = JSON.parse(data);
      if (message.type === "welcome") {
        // A restarted agent could have left its old port to another process.
        if (message.params.protocol !== 1 || (proof && message.params.proof !== proof))
          return fail();
        window.clearTimeout(deadline);
        onEvent("welcome", message.params);
      } else if (message.type === "event") {
        if (message.event === "bridgeExit") return fail();
        onEvent(message.event, message.params);
      } else if (message.type === "response") {
        const entry = pending.get(message.id);
        if (!entry) return;
        pending.delete(message.id);
        if (message.error) entry.reject(new Error(message.error.message));
        else entry.resolve(message.result);
      }
    } catch {
      fail();
    }
  };

  async function request<T = unknown>(method: string, params: object): Promise<T> {
    const id = ++sequence;
    const timer = window.setTimeout(fail, 8000);
    try {
      return await new Promise<T>((resolve, reject) => {
        if (closed) return reject(new Error("Disconnected"));
        pending.set(id, { resolve: (value) => resolve(value as T), reject });
        socket.send(JSON.stringify({ type: "request", id, method, params }));
      });
    } finally {
      window.clearTimeout(timer);
    }
  }
  return { request, close };
}
