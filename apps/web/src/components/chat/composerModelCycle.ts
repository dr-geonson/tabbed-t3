import {
  ANTIGRAVITY_DEFAULT_MODEL,
  type ProviderDriverKind,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { resolveSelectableModel } from "@t3tools/shared/model";
import { type AppModelOption } from "../../modelSelection";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";

export function nextComposerModel(input: {
  readonly cycle: "model" | "provider";
  readonly currentInstanceId: ProviderInstanceId;
  readonly currentModel: string;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly lockedProvider: ProviderDriverKind | null;
  readonly lockedContinuationGroupKey: string | null;
  readonly getModelOptions: (entry: ProviderInstanceEntry) => ReadonlyArray<AppModelOption>;
  readonly getModelDisabledReason: (instanceId: ProviderInstanceId, model: string) => string | null;
}): { instanceId: ProviderInstanceId; model: string } | null {
  const { cycle, currentInstanceId, currentModel, entries, lockedProvider } = input;
  const currentIndex = entries.findIndex((entry) => entry.instanceId === currentInstanceId);
  const currentEntry = entries[currentIndex];
  const candidateEntries =
    cycle === "model"
      ? currentEntry
        ? [currentEntry]
        : []
      : [...entries.slice(currentIndex + 1), ...entries.slice(0, Math.max(0, currentIndex))];

  for (const entry of candidateEntries) {
    if (!isProviderInstancePickerReady(entry)) continue;
    if (
      lockedProvider !== null &&
      (entry.driverKind !== lockedProvider ||
        (input.lockedContinuationGroupKey &&
          entry.continuationGroupKey !== input.lockedContinuationGroupKey))
    ) {
      continue;
    }

    const models = input.getModelOptions(entry).filter((option) => {
      if (option.isUnavailable) return false;
      if (entry.driverKind === "antigravity" && option.slug === ANTIGRAVITY_DEFAULT_MODEL) {
        return false;
      }
      if (
        option.subProvider &&
        entry.snapshot.subProviders?.some(
          (provider) =>
            provider.name === option.subProvider && provider.unavailableReason !== undefined,
        )
      ) {
        return false;
      }
      return input.getModelDisabledReason(entry.instanceId, option.slug) === null;
    });
    const firstModel = models[0];
    if (!firstModel) continue;

    const defaultModel = models.find((option) => option.isDefault);
    if (cycle === "provider") {
      return { instanceId: entry.instanceId, model: (defaultModel ?? firstModel).slug };
    }

    const activeModel =
      resolveSelectableModel(entry.driverKind, currentModel, models) ??
      (entry.driverKind === "antigravity" && currentModel === ANTIGRAVITY_DEFAULT_MODEL
        ? defaultModel?.slug
        : undefined);
    const modelIndex = models.findIndex((option) => option.slug === activeModel);
    const next = models[modelIndex + 1] ?? firstModel;
    return next.slug === activeModel ? null : { instanceId: entry.instanceId, model: next.slug };
  }

  return null;
}
