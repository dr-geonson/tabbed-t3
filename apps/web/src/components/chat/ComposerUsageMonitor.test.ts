import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { collectLimitAccounts, type LimitPresentations } from "@t3tools/shared/usageLimits";
import { describe, expect, it } from "vite-plus/test";

import {
  buildComposerLimitPresentations,
  resolveActiveLimitAccount,
  resolveActiveProviderLimitNotice,
} from "./ComposerUsageMonitor";

const LOCAL_ENV = EnvironmentId.make("env-local");
const REMOTE_ENV = EnvironmentId.make("env-gx10");
const CODEX_ID = ProviderInstanceId.make("codex");
const ANTIGRAVITY_ID = ProviderInstanceId.make("antigravity");
const CLAUDE_ID = ProviderInstanceId.make("claudeAgent");
const CODEX_DRIVER = ProviderDriverKind.make("codex");
const ANTIGRAVITY_DRIVER = ProviderDriverKind.make("antigravity");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");

function makeProvider(
  overrides: Partial<ServerProvider> & Pick<ServerProvider, "instanceId" | "driver">,
): ServerProvider {
  return {
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-19T10:40:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

describe("ComposerUsageMonitor cross-environment & multi-provider limit resolution", () => {
  it("merges live Codex limits from another connected environment when the remote thread environment's Codex has unavailable limits", () => {
    const remoteCodex = makeProvider({
      instanceId: CODEX_ID,
      driver: CODEX_DRIVER,
      displayName: "Codex",
      auth: { status: "authenticated", type: "chatgpt", label: "ChatGPT" },
      usageLimits: {
        checkedAt: "2026-12-19T10:40:00.000Z",
        windows: [],
        unavailable: { reason: "unsupported" },
      },
    });
    const remoteAntigravity = makeProvider({
      instanceId: ANTIGRAVITY_ID,
      driver: ANTIGRAVITY_DRIVER,
      displayName: "Antigravity",
      auth: { status: "authenticated", email: "user@example.com", label: "Google account" },
      usageLimits: {
        checkedAt: "2026-12-19T10:35:00.000Z",
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Session",
            usedPercent: 7,
            windowDurationMins: 300,
            resetsAt: "2026-12-19T15:16:00.000Z",
          },
        ],
      },
    });
    const localCodex = makeProvider({
      instanceId: CODEX_ID,
      driver: CODEX_DRIVER,
      displayName: "Codex",
      auth: {
        status: "authenticated",
        type: "chatgpt",
        email: "user@example.com",
        label: "ChatGPT Pro 100 Subscription",
      },
      usageLimits: {
        checkedAt: "2026-12-19T10:43:00.000Z",
        windows: [
          {
            id: "primary",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 19,
            windowDurationMins: 10080,
            resetsAt: "2026-12-21T22:00:47.000Z",
          },
        ],
      },
    });
    const localAntigravity = makeProvider({
      instanceId: ANTIGRAVITY_ID,
      driver: ANTIGRAVITY_DRIVER,
      displayName: "Antigravity",
      auth: { status: "authenticated", email: "user@example.com", label: "Google account" },
      usageLimits: {
        checkedAt: "2026-12-19T10:43:37.000Z",
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Session",
            usedPercent: 11,
            windowDurationMins: 300,
            resetsAt: "2026-12-19T15:16:00.000Z",
          },
        ],
      },
    });

    const presentations: LimitPresentations = new Map([
      [
        LOCAL_ENV,
        {
          entry: { target: { label: "This Mac" } },
          serverConfig: { providers: [localCodex, localAntigravity], usageLimitSources: [] },
        },
      ],
      [
        REMOTE_ENV,
        {
          entry: { target: { label: "gx10-cfe2" } },
          serverConfig: { providers: [remoteCodex, remoteAntigravity], usageLimitSources: [] },
        },
      ],
    ]);

    const merged = buildComposerLimitPresentations({
      environmentId: REMOTE_ENV,
      providers: [remoteCodex, remoteAntigravity],
      sources: [],
      presentations,
    });
    const accounts = collectLimitAccounts(merged);

    expect(accounts).toHaveLength(2);
    expect(accounts.map((account) => account.driver).sort()).toEqual(["antigravity", "codex"]);

    const antigravityAccount = accounts.find((account) => account.driver === "antigravity");
    expect(antigravityAccount?.limits.windows[0]?.usedPercent).toBe(11);

    const active = resolveActiveLimitAccount({
      accounts,
      environmentId: REMOTE_ENV,
      instanceId: CODEX_ID,
      activeProvider: remoteCodex,
    });
    expect(active?.driver).toBe("codex");
    expect(active?.environments.map((env) => env.label)).toEqual(["This Mac"]);

    const notice = resolveActiveProviderLimitNotice({
      activeProvider: remoteCodex,
      activeAccount: active,
    });
    expect(notice).toBeNull();
  });

  it("returns an active-provider notice when no connected environment reports limits for the active provider", () => {
    const failedCodex = makeProvider({
      instanceId: CODEX_ID,
      driver: CODEX_DRIVER,
      displayName: "Codex",
      usageLimits: {
        checkedAt: "2026-12-19T10:40:00.000Z",
        windows: [],
        unavailable: {
          reason: "probeFailed",
          message: "Codex did not answer the usage request.",
        },
      },
    });
    const antigravity = makeProvider({
      instanceId: ANTIGRAVITY_ID,
      driver: ANTIGRAVITY_DRIVER,
      displayName: "Antigravity",
      usageLimits: {
        checkedAt: "2026-12-19T10:40:00.000Z",
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Session",
            usedPercent: 7,
            windowDurationMins: 300,
          },
        ],
      },
    });

    const accounts = collectLimitAccounts(
      buildComposerLimitPresentations({
        environmentId: LOCAL_ENV,
        providers: [failedCodex, antigravity],
        sources: [],
      }),
    );
    expect(accounts.map((account) => account.driver)).toEqual(["antigravity"]);

    const active = resolveActiveLimitAccount({
      accounts,
      environmentId: LOCAL_ENV,
      instanceId: CODEX_ID,
      activeProvider: failedCodex,
    });
    expect(active).toBeNull();

    const notice = resolveActiveProviderLimitNotice({
      activeProvider: failedCodex,
      activeAccount: active,
    });
    expect(notice?.provider.driver).toBe("codex");
    expect(notice?.notice).toBe("Codex did not answer the usage request.");
  });

  it("matches exact instance first and resolves Claude/Antigravity/Codex independently", () => {
    const claude = makeProvider({
      instanceId: CLAUDE_ID,
      driver: CLAUDE_DRIVER,
      displayName: "Claude",
      auth: { status: "authenticated", email: "dev@example.com", label: "Max" },
      usageLimits: {
        checkedAt: "2026-12-19T10:40:00.000Z",
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent: 25,
            windowDurationMins: 300,
          },
        ],
      },
    });
    const antigravity = makeProvider({
      instanceId: ANTIGRAVITY_ID,
      driver: ANTIGRAVITY_DRIVER,
      displayName: "Antigravity",
      usageLimits: {
        checkedAt: "2026-12-19T10:40:00.000Z",
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Session",
            usedPercent: 10,
            windowDurationMins: 300,
          },
        ],
      },
    });

    const accounts = collectLimitAccounts(
      buildComposerLimitPresentations({
        environmentId: LOCAL_ENV,
        providers: [antigravity, claude],
        sources: [],
      }),
    );

    const activeClaude = resolveActiveLimitAccount({
      accounts,
      environmentId: LOCAL_ENV,
      instanceId: CLAUDE_ID,
      activeProvider: claude,
    });
    expect(activeClaude?.key).toBe(`${LOCAL_ENV}:${CLAUDE_ID}`);
    expect(activeClaude?.driver).toBe("claudeAgent");
  });
});
