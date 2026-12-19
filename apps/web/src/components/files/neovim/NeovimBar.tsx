import { T, useGT } from "gt-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useAtomValue } from "@effect/atom-react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { serverEnvironment } from "~/state/server";
import { useProjectFileQuery } from "../projectFilesQueryState";
import { readPairing, type Pairing } from "./connection";
import { useNeovimAutoConnect, useNeovimSneakHighlights } from "./preferences";
import { startNeovim } from "./controller";
import { flushFileSaveSession, type FileSaveTarget } from "../fileSaveSessions";

export type NeovimSession = ReturnType<typeof startNeovim>;
type Options = Parameters<typeof startNeovim>[0];
let paired = "";

interface BarProps {
  path: string;
  target: FileSaveTarget;
  editorRef: RefObject<Options["editor"] | null>;
  surfaceRef: RefObject<HTMLElement | null>;
  sessionRef: RefObject<NeovimSession | null>;
}

export function NeovimBar(props: BarProps) {
  const [auto] = useNeovimAutoConnect();
  return <SessionBar key={String(auto)} {...props} auto={auto} />;
}

function SessionBar({
  path,
  target,
  editorRef,
  surfaceRef,
  sessionRef,
  auto,
}: BarProps & { auto: boolean }) {
  const [highlight] = useNeovimSneakHighlights();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- apply the display preference to the attached editor.
  useEffect(() => sessionRef.current?.setHighlights(highlight), [sessionRef, highlight]);

  const gt = useGT();
  const [pairing, setPairing] = useState(false);
  const [status, setStatus] = useState({ mode: "", detail: "" });
  const field = useRef<HTMLInputElement>(null);

  const [desktop] = useState(() => window.desktopBridge?.isCustomFrontend?.() === true);
  const home = useAtomValue(
    serverEnvironment.configValueAtom(target.environmentId),
    (config) => config?.homeDirectory,
  );
  const agent = useProjectFileQuery(
    target.environmentId,
    home ?? "",
    ".local/state/t3-neovim/session.json",
    desktop && !!home,
  );
  const sessionData = desktop && home ? agent.data?.contents : undefined;
  const enabled = useRef(true);
  const retryTimer = useRef<number | undefined>(undefined);
  const failures = useRef(0);

  const refresh = useStableCallback(() => {
    if (!enabled.current || sessionRef.current) return;
    agent.refresh();
  });

  function connect(credentials: Pairing, focus: boolean) {
    const root = surfaceRef.current;
    const editor = editorRef.current;
    if (!root || !editor || !/^[\w-]{43}$/.test(credentials.token)) {
      setStatus({ mode: "", detail: !editor ? gt`Editor loading` : gt`Check the pairing token` });
      return;
    }
    window.clearTimeout(retryTimer.current);
    setPairing(false);
    setStatus({ mode: "connecting", detail: "" });
    sessionRef.current = startNeovim({
      root,
      editor,
      path,
      pairing: credentials,
      focus,
      flush: () => flushFileSaveSession(target),
      status(mode, detail) {
        failures.current = 0;
        if (!credentials.proof) paired = credentials.token;
        setStatus({ mode, detail });
      },
      finish(error, retry) {
        sessionRef.current = null;
        if (error) paired = "";
        if (!retry) enabled.current = false;
        if (credentials.proof && retry && enabled.current && failures.current < 6) {
          const delay = [200, 500, 1000, 2000, 4000, 8000][failures.current++];
          retryTimer.current = window.setTimeout(refresh, delay);
        }
        setStatus({ mode: "", detail: error ?? "" });
      },
    });
    sessionRef.current.setHighlights(highlight);
  }

  // Mounting a file must never steal focus from the composer or another pane.
  const autoConnect = useStableCallback(() => {
    const credentials = readPairing(sessionData);
    if (
      enabled.current &&
      credentials &&
      !agent.isPending &&
      !sessionRef.current &&
      editorRef.current &&
      surfaceRef.current?.getClientRects().length
    ) {
      connect(credentials, false);
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize the visible editor with the local agent.
  useEffect(() => {
    const root = surfaceRef.current;
    if (!auto || !root || !desktop || !home || agent.isPending) return;
    const visible = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) autoConnect();
    });
    visible.observe(root);
    const activate = () => {
      if (sessionRef.current || !enabled.current) return;
      if (failures.current || !sessionData) refresh();
      else autoConnect();
    };
    root.addEventListener("focusin", activate);
    return () => {
      visible.disconnect();
      root.removeEventListener("focusin", activate);
    };
  }, [
    auto,
    surfaceRef,
    desktop,
    home,
    sessionData,
    autoConnect,
    refresh,
    sessionRef,
    agent.isPending,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the socket and capture listener belong to this file surface.
  useEffect(
    () => () => {
      window.clearTimeout(retryTimer.current);
      sessionRef.current?.dispose();
      sessionRef.current = null;
    },
    [sessionRef],
  );

  function toggle() {
    if (sessionRef.current) {
      enabled.current = false;
      sessionRef.current.dispose();
      sessionRef.current = null;
      setStatus({ mode: "", detail: "" });
      return;
    }
    enabled.current = true;
    failures.current = 0;
    const credentials = readPairing(sessionData);
    if (credentials) connect(credentials, true);
    else if (paired) connect({ token: paired, port: 17373 }, true);
    else {
      setPairing(!pairing);
      setStatus({ mode: "", detail: "" });
      requestAnimationFrame(() => field.current?.focus());
    }
  }

  return (
    <div
      className="flex min-h-7 shrink-0 items-center gap-2 border-t border-border bg-background px-2 text-xs text-muted-foreground"
      data-neovim-bar=""
    >
      <button
        type="button"
        className="shrink-0 rounded px-1.5 py-0.5 font-medium hover:bg-accent hover:text-foreground aria-pressed:bg-accent aria-pressed:text-foreground"
        aria-pressed={!!status.mode}
        onClick={toggle}
        aria-label={status.mode ? gt`Disconnect Neovim` : gt`Connect local Neovim`}
      >
        <T>Neovim</T>
      </button>
      {pairing && (
        <form
          className="flex min-w-0 flex-1 items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            connect({ token: field.current?.value.trim() ?? "", port: 17373 }, true);
          }}
        >
          <input
            ref={field}
            className="min-w-12 flex-1 rounded border border-border bg-background px-1.5 text-foreground"
            aria-label={gt`Neovim pairing token`}
            placeholder={gt`Pairing token from npm run bridge`}
            type="password"
            autoComplete="off"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setPairing(false);
              }
            }}
          />
          <button className="text-foreground hover:underline" type="submit">
            <T>Connect</T>
          </button>
        </form>
      )}
      {status.mode && (
        <span
          className="font-mono font-semibold uppercase text-foreground"
          data-neovim-mode={status.mode}
        >
          {status.mode}
        </span>
      )}
      {status.detail && <span className="min-w-0 truncate font-mono">{status.detail}</span>}
    </div>
  );
}
