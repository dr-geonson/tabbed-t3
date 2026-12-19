import { useAtomValue } from "@effect/atom-react";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import type {
  EnvironmentId,
  ProviderInstanceId,
  ServerProvider,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import {
  collectLimitAccounts,
  planUsageWindows,
  remainingPercent,
  sortUsageWindows,
  windowLimitsModel,
  type LimitAccount,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";
import { formatDuration, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { useGT, useMessages } from "gt-react";
import { Clock3Icon, ExternalLinkIcon, GaugeIcon } from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { usePrimarySettings } from "../../hooks/useSettings";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { ensureLocalApi } from "../../localApi";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { providerClients } from "../settings/providerDriverMeta";
import { RedactedSensitiveText } from "../settings/RedactedSensitiveText";
import { Button } from "../ui/button";
import { RefreshIcon } from "../ui/refresh-icon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { barColor, LimitWindows } from "../usage/UsageLimits";
import { ComposerBanner } from "./ComposerBanner";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import { formatContextWindowCompactionMessage } from "./compaction.logic";

export interface ActiveProviderLimitNotice {
  readonly provider: ServerProvider;
  readonly notice: string;
}

/**
 * Merge the thread's environment first with every other connected environment so
 * remote threads still display account-level subscription limits (for example,
 * when a remote Codex instance uses a custom/local endpoint or failed to probe
 * while another connected machine holds the live subscription quota).
 */
export function buildComposerLimitPresentations(input: {
  readonly environmentId: EnvironmentId;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly presentations?: LimitPresentations | null;
}): LimitPresentations {
  const merged = new Map<
    EnvironmentId,
    {
      readonly entry: { readonly target: { readonly label: string } };
      readonly serverConfig: {
        readonly providers: readonly ServerProvider[];
        readonly usageLimitSources?: UsageLimitSourceSnapshots | undefined;
      } | null;
    }
  >();
  const currentLabel = input.presentations?.get(input.environmentId)?.entry.target.label ?? "";
  merged.set(input.environmentId, {
    entry: { target: { label: currentLabel } },
    serverConfig: {
      providers: input.providers,
      usageLimitSources: input.sources,
    },
  });
  if (input.presentations) {
    for (const [otherEnvironmentId, presentation] of input.presentations) {
      if (otherEnvironmentId === input.environmentId || presentation.serverConfig === null) {
        continue;
      }
      merged.set(otherEnvironmentId, presentation);
    }
  }
  return merged;
}

/**
 * Resolve which limit account corresponds to the active thread's provider,
 * falling back across environments or hub sources by email and driver.
 */
export function resolveActiveLimitAccount(input: {
  readonly accounts: readonly LimitAccount[];
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId | null;
  readonly activeProvider: ServerProvider | null;
}): LimitAccount | null {
  const { accounts, environmentId, instanceId, activeProvider } = input;
  if (instanceId !== null) {
    const exactKey = `${environmentId}:${instanceId}`;
    const exact = accounts.find((account) => account.key === exactKey);
    if (exact) return exact;
  }
  if (!activeProvider) return null;
  const activeEmail = activeProvider.auth.email?.trim().toLowerCase();
  if (activeEmail) {
    const sameEmail = accounts.find(
      (account) =>
        account.driver === activeProvider.driver &&
        account.email?.trim().toLowerCase() === activeEmail,
    );
    if (sameEmail) return sameEmail;
  }
  const sameEnvironmentDriver = accounts.find(
    (account) =>
      account.driver === activeProvider.driver &&
      account.environments.some((env) => env.environmentId === environmentId),
  );
  if (sameEnvironmentDriver) return sameEnvironmentDriver;
  return accounts.find((account) => account.driver === activeProvider.driver) ?? null;
}

export function resolveActiveProviderLimitNotice(input: {
  readonly activeProvider: ServerProvider | null;
  readonly activeAccount: LimitAccount | null;
  readonly resolveMessage?: Parameters<typeof limitsNotice>[1];
}): ActiveProviderLimitNotice | null {
  const { activeProvider, activeAccount, resolveMessage } = input;
  if (
    activeAccount !== null ||
    !activeProvider ||
    !activeProvider.enabled ||
    !activeProvider.installed ||
    !activeProvider.usageLimits
  ) {
    return null;
  }
  const notice = limitsNotice(activeProvider.usageLimits, resolveMessage);
  if (notice === null) return null;
  return { provider: activeProvider, notice };
}

function accountName(account: Pick<LimitAccount, "driver">) {
  return providerClients.get(account.driver)?.label ?? String(account.driver);
}

function summaryWindow(account: LimitAccount, model: string | null) {
  const windows = sortUsageWindows(
    account.driver,
    planUsageWindows(account.driver, account.limits.windows),
  );
  const relevant = windows.filter(
    (window) =>
      windowLimitsModel(window, model) &&
      (!model || !window.modelIds || window.modelIds.includes(model)) &&
      (!model || !window.providerIds || window.providerIds.includes(model.split("/")[0] ?? "")),
  );
  return (
    relevant.find((window) => window.kind === "session") ??
    relevant[0] ??
    (model ? undefined : windows[0])
  );
}

function Dot({ account }: { account: Pick<LimitAccount, "driver" | "accentColor"> }) {
  return (
    <span
      className="size-1.5 shrink-0 rounded-full"
      style={{
        backgroundColor:
          normalizeProviderAccentColor(account.accentColor) ?? barColor(account.driver),
      }}
    />
  );
}

function ContextMeter({
  usage,
  detail = false,
}: {
  usage: ContextWindowSnapshot;
  detail?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const max = usage.maxTokens;
  const percent =
    max && usage.usedPercentage !== null
      ? Math.round(Math.min(100, Math.max(0, usage.usedPercentage)))
      : null;
  const threshold = usage.autoCompactThreshold;
  const tokens = formatContextWindowTokens(usage.usedTokens, locale);
  return (
    <>
      <span
        className={cn(
          "flex items-center gap-1.5 whitespace-nowrap tabular-nums",
          detail && "w-full",
        )}
      >
        <span className={cn(!detail && "hidden @lg/composer-surface:inline")}>{gt({
          context: "context window row label",
        })`Context`}</span>
        {percent !== null && (
          <span
            className={cn(
              "relative h-1 rounded-full bg-foreground/10",
              detail ? "flex-1" : "hidden w-10 @sm/composer-surface:inline-block",
            )}
          >
            <span
              className={cn(
                "absolute inset-y-0 start-0 rounded-full",
                percent >= 90 ? "bg-error" : percent >= 80 ? "bg-warning" : "bg-primary",
              )}
              style={{ width: percent + "%" }}
            />
            {max && threshold && threshold < max ? (
              <span
                className="absolute -inset-y-0.5 w-px bg-foreground"
                style={{ insetInlineStart: (100 * threshold) / max + "%" }}
              />
            ) : null}
          </span>
        )}
        <span className="font-medium text-foreground">
          {tokens}
          {max ? (
            <span className={detail ? "" : "hidden @md/composer-surface:inline"}>
              {" "}
              / {formatContextWindowTokens(max, locale)}
            </span>
          ) : null}
          {detail && percent !== null ? ` (${percent}%)` : null}
        </span>
      </span>
      {detail && (
        <div className="flex flex-wrap justify-between gap-x-3 text-muted-foreground">
          {usage.inputTokens != null && (
            <span>
              {usage.cachedInputTokens != null && usage.cachedInputTokens > 0
                ? gt`Input: ${{ tokens: usage.inputTokens.toLocaleString(locale) }}, ${{ cached: usage.cachedInputTokens.toLocaleString(locale) }} cached`
                : gt`Input: ${{ tokens: usage.inputTokens.toLocaleString(locale) }}`}
            </span>
          )}
          {usage.outputTokens != null && (
            <span>{gt`Output: ${{ tokens: usage.outputTokens.toLocaleString(locale) }}`}</span>
          )}
          {threshold ? (
            <span>{formatContextWindowCompactionMessage(threshold, m, locale)}</span>
          ) : null}
        </div>
      )}
    </>
  );
}

function Details({
  accounts,
  activeNotice,
  environmentId,
  usage,
  activeKey,
  now,
}: {
  accounts: readonly LimitAccount[];
  activeNotice: ActiveProviderLimitNotice | null;
  environmentId: EnvironmentId;
  usage: ContextWindowSnapshot | null;
  activeKey: string | null;
  now: number;
}) {
  const gt = useGT();
  return (
    <ComposerBanner.Scroll>
      <ComposerBanner.Body className="flex flex-col gap-2 pt-1 pe-2 pb-1.5 text-xs">
        {usage && (
          <div className="flex flex-col gap-1.5 rounded-lg border bg-muted/40 px-3 py-2">
            <ContextMeter usage={usage} detail />
          </div>
        )}
        {activeNotice && (
          <div className="min-w-0 rounded-lg border border-primary/35 bg-primary/4 px-3 py-2">
            <div className="mb-1 flex items-center gap-1.5">
              <Dot
                account={{
                  driver: activeNotice.provider.driver,
                  accentColor: activeNotice.provider.accentColor,
                }}
              />
              <span className="font-medium">
                {accountName({ driver: activeNotice.provider.driver })}
              </span>
              {activeNotice.provider.auth.label && (
                <span className="truncate text-muted-foreground">
                  {activeNotice.provider.auth.label}
                </span>
              )}
            </div>
            <p className="text-muted-foreground">{activeNotice.notice}</p>
            {activeNotice.provider.usageLimits?.externalUsage && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="-ms-2 mt-1"
                onClick={() => {
                  const externalUsage = activeNotice.provider.usageLimits?.externalUsage;
                  if (externalUsage) void ensureLocalApi().shell.openExternal(externalUsage.url);
                }}
              >
                {gt`Manage usage`}
                <ExternalLinkIcon className="size-3" aria-hidden />
              </Button>
            )}
          </div>
        )}
        {accounts.map((account) => {
          const name = accountName(account);
          const label = account.displayName || account.email || account.sourceLabel;
          const remoteEnvironmentLabel =
            account.environments.length > 0 &&
            !account.environments.some((env) => env.environmentId === environmentId)
              ? account.environments
                  .map((env) => env.label)
                  .filter(Boolean)
                  .join(", ")
              : "";
          return (
            <div
              key={account.key}
              className={cn(
                "min-w-0 rounded-lg border px-3 py-2",
                activeKey !== null && account.key === activeKey && "border-primary/35 bg-primary/4",
              )}
            >
              <div className="mb-1 flex items-center gap-1.5">
                <Dot account={account} />
                <span className="font-medium">{name}</span>
                {label &&
                  label !== name &&
                  (label.includes("@") ? (
                    <RedactedSensitiveText
                      value={label}
                      ariaLabel={gt`Toggle account label visibility`}
                      revealTooltip={gt`Click to reveal account`}
                      hideTooltip={gt`Click to hide account`}
                      className="min-w-0 truncate font-sans text-xs"
                    />
                  ) : (
                    <span className="truncate text-muted-foreground">{label}</span>
                  ))}
                {account.plan && (
                  <span className="truncate text-muted-foreground">{account.plan}</span>
                )}
                {remoteEnvironmentLabel && (
                  <span className="ms-auto shrink-0 text-muted-foreground">
                    {remoteEnvironmentLabel}
                  </span>
                )}
              </div>
              <LimitWindows
                compact
                driver={account.driver}
                accentColor={account.accentColor}
                windows={sortUsageWindows(account.driver, account.limits.windows)}
                now={now}
              />
            </div>
          );
        })}
      </ComposerBanner.Body>
    </ComposerBanner.Scroll>
  );
}

export function useComposerUsageMonitor(input: {
  enabled: boolean;
  threadKey: string;
  environmentId: EnvironmentId;
  providers: readonly ServerProvider[];
  sources: UsageLimitSourceSnapshots;
  instanceId: ProviderInstanceId | null;
  model: string | null;
  usage: ContextWindowSnapshot | null;
  compactDisabled: boolean;
  onCompact: () => void;
  onChooseModel: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [panel, setPanel] = useState<{ thread: string; id: number } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const { environmentId, providers, sources, usage, instanceId, model, threadKey } = input;
  const accounts = input.enabled
    ? collectLimitAccounts(
        buildComposerLimitPresentations({
          environmentId,
          providers,
          sources,
          presentations,
        }),
      )
    : [];
  const activeProvider =
    instanceId === null
      ? null
      : (providers.find((provider) => provider.instanceId === instanceId) ?? null);
  const active = resolveActiveLimitAccount({
    accounts,
    environmentId,
    instanceId,
    activeProvider,
  });
  const activeNotice = input.enabled
    ? resolveActiveProviderLimitNotice({
        activeProvider,
        activeAccount: active,
        resolveMessage: m,
      })
    : null;
  const visible = input.enabled && (usage !== null || accounts.length > 0 || activeNotice !== null);
  if (panel && (!visible || panel.thread !== threadKey)) setPanel(null);
  if (!visible) return { trigger: null, banner: null };

  const ordered = active ? [active, ...accounts.filter((a) => a !== active)] : accounts;
  const summary = ordered
    .filter(
      (account, index) => ordered.findIndex((other) => other.driver === account.driver) === index,
    )
    .slice(0, 2)
    .map((account) => {
      const window = summaryWindow(account, account === active ? model : null);
      const remaining = window ? remainingPercent(window) : null;
      const description =
        window && remaining !== null
          ? `${accountName(account)} · ${window.label} · ${gt`${{ remaining }}% left`}`
          : accountName(account);
      const reset =
        account === active && window?.resetsAt && Date.parse(window.resetsAt) > now
          ? window.resetsAt
          : null;
      const resetLabel = reset
        ? gt`Resets ${{ resetsAt: formatUpcomingTimestamp(reset, timestampFormat, now, undefined, m) }}`
        : undefined;
      return {
        account,
        remaining,
        description: resetLabel ? `${description} · ${resetLabel}` : description,
        reset,
      };
    });

  const triggerLimitsRefresh = (automatic: boolean) => {
    const targetEnvironmentIds = new Set<EnvironmentId>([environmentId]);
    for (const [otherEnvironmentId, presentation] of presentations) {
      if (presentation.connection.phase === "connected" && presentation.serverConfig !== null) {
        targetEnvironmentIds.add(otherEnvironmentId);
      }
    }
    if (!automatic) setRefreshing(true);
    void Promise.allSettled(
      [...targetEnvironmentIds].map((targetEnvironmentId) =>
        refreshUsageLimits(
          targetEnvironmentId,
          () =>
            refreshProviders({
              environmentId: targetEnvironmentId,
              input: { limitsOnly: true, fresh: !automatic },
            }),
          automatic,
        ),
      ),
    ).finally(() => {
      if (!automatic) setRefreshing(false);
    });
  };

  const open = panel?.thread === threadKey;
  const close = () => setPanel(null);
  const togglePanel = () => {
    if (open) {
      close();
      return;
    }
    setPanel({ thread: threadKey, id: Date.now() });
    if (active === null && activeProvider !== null) {
      triggerLimitsRefresh(true);
    }
  };
  const trigger = (
    <button
      type="button"
      aria-expanded={open}
      aria-label={gt`Usage limits`}
      aria-description={summary.map((item) => item.description).join(", ")}
      className="ms-auto flex min-w-0 shrink-0 items-center gap-2 rounded-md px-1.5 py-1 text-xs text-muted-foreground tabular-nums hover:bg-muted hover:text-foreground focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-muted"
      onMouseDown={(event) => event.preventDefault()}
      onClick={togglePanel}
    >
      <GaugeIcon className="size-3.5 @sm/composer-surface:hidden" />
      {usage && <ContextMeter usage={usage} />}
      {summary.map(({ account, remaining, reset, description }, i) => {
        return (
          <span
            key={account.key}
            className={cn(
              "items-center gap-1",
              i === 0 ? "flex" : "hidden @2xl/composer-surface:flex",
            )}
          >
            <Dot account={account} />
            <span className="hidden @md/composer-surface:inline">{accountName(account)}</span>
            <span
              className={cn(
                "font-medium",
                remaining !== null && remaining <= 10
                  ? "text-error"
                  : remaining !== null && remaining <= 20
                    ? "text-warning"
                    : "text-foreground",
              )}
            >
              {remaining === null ? "–" : `${remaining}%`}
            </span>
            {reset && (
              <SharedTooltipTrigger
                label={description}
                render={
                  <time
                    dateTime={reset}
                    className="inline-flex items-center gap-0.5 whitespace-nowrap"
                  />
                }
              >
                <Clock3Icon aria-hidden className="size-3" />
                {formatDuration(Date.parse(reset) - now, m)}
              </SharedTooltipTrigger>
            )}
          </span>
        );
      })}
      {ordered.length > summary.length && (
        <span className="hidden @2xl/composer-surface:inline">
          +{ordered.length - summary.length}
        </span>
      )}
      {ordered.length > 1 && (
        <span className="@2xl/composer-surface:hidden">+{ordered.length - 1}</span>
      )}
    </button>
  );
  const banner: ComposerBannerStackItem | null = open
    ? {
        id: `usage-monitor:${panel.id}`,
        variant: "info",
        icon: <GaugeIcon />,
        title: gt`Usage limits`,
        dismissLabel: gt`Dismiss usage limits`,
        onDismiss: close,
        actions: (
          <>
            <SharedTooltipTrigger
              label={gt`Refresh usage limits`}
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Refresh usage limits`}
                  disabled={refreshing}
                  onClick={() => triggerLimitsRefresh(false)}
                />
              }
            >
              <RefreshIcon size="xs" refreshing={refreshing} />
            </SharedTooltipTrigger>
            {input.onChooseModel && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={input.onChooseModel}
              >{gt`Choose model`}</Button>
            )}
            {usage && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={input.compactDisabled}
                onClick={input.onCompact}
              >
                /compact
              </Button>
            )}
          </>
        ),
        children: (
          <Details
            accounts={ordered}
            activeNotice={activeNotice}
            environmentId={environmentId}
            usage={usage}
            activeKey={active?.key ?? null}
            now={now}
          />
        ),
      }
    : null;
  return { trigger, banner };
}
