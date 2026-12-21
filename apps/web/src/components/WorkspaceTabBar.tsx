import { useAtomValue } from "@effect/atom-react";
import {
  groupIconFallbacks,
  pickableProjectGroups,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentId } from "@t3tools/contracts";
import { useLocation, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  FolderPlusIcon,
  LayoutGridIcon,
  PlusIcon,
  RotateCcwIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import {
  memo,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";

import { isCommandPaletteOpen, openCommandPalette } from "../commandPaletteBus";
import { isElectron } from "../env";
import { useClientSettings } from "../hooks/useSettings";
import { useSidebarProjectGroups } from "../hooks/useSidebarProjectGroups";
import { isTerminalFocused } from "../lib/terminalFocus";
import { installScrollChords } from "../shortcuts/scrollChords";
import { cn, isMacPlatform } from "../lib/utils";
import {
  resolveSidebarProjectScopeKey,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import {
  useAllEnvironmentProjectSnapshotsReady,
  useDelegatedUnderParent,
  useQuietThreadShells,
} from "../state/entities";
import { environmentProjects } from "../state/projects";
import { useUiStateStore } from "../uiStateStore";
import { moveWorkspaceTabPickerIndex, workspaceTabPickerKeyAction } from "../workspaceTabPicker";
import {
  ALL_WORKSPACE_TAB_ID,
  isRememberableTabRoute,
  useWorkspaceTabStore,
  type WorkspaceTabDropPlacement,
} from "../workspaceTabStore";
import { ProjectFavicon } from "./ProjectFavicon";
import { Button } from "./ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "./ui/popover";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { toastManager } from "./ui/toast";

interface ProjectTabStats {
  readonly count: number;
  readonly working: boolean;
  readonly attention: boolean;
}

const WORKSPACE_TAB_DRAG_TYPE = "application/x-t3-workspace-tab";
const WORKSPACE_TAB_END_DROP_KEY = "__workspace_tab_end__";

const EMPTY_STATS: ProjectTabStats = { count: 0, working: false, attention: false };
const EMPTY_DELEGATED_SET: ReadonlySet<string> = new Set();

/** Style for the picker row the keyboard cursor is on (set through data-picker-highlighted). */
const PICKER_ROW_HIGHLIGHT_CLASS =
  "data-[picker-highlighted=true]:bg-accent data-[picker-highlighted=true]:ring-1 data-[picker-highlighted=true]:ring-primary/30";

function isKeybindingCaptureTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest("[data-keybinding-capture]") !== null;
}

export interface WorkspaceTabBarContentProps {
  readonly isMacosDesktop: boolean;
  readonly isWindowFullscreen: boolean;
  readonly projectGroups: readonly SidebarProjectSnapshot[];
  readonly excludedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly rawThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly snapshotsReady: boolean;
}

export const WorkspaceTabBarContent = memo(function WorkspaceTabBarContent({
  isMacosDesktop,
  isWindowFullscreen,
  projectGroups,
  excludedEnvironmentIds,
  rawThreads,
  delegatedUnderParent,
  snapshotsReady,
}: WorkspaceTabBarContentProps) {
  const gt = useGT();
  const router = useRouter();
  const pathname = useLocation({ select: (location) => location.pathname });
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const scopeGroups = pickableProjectGroups(projectGroups);

  const openProjectKeys = useWorkspaceTabStore((s) => s.openProjectKeys);
  const activeTabId = useWorkspaceTabStore((s) => s.activeTabId);
  const closedProjectKeys = useWorkspaceTabStore((s) => s.closedProjectKeys);
  const recentProjectKeys = useWorkspaceTabStore((s) => s.recentProjectKeys);
  const openProjectTab = useWorkspaceTabStore((s) => s.openProjectTab);
  const selectTab = useWorkspaceTabStore((s) => s.selectTab);
  const closeProjectTab = useWorkspaceTabStore((s) => s.closeProjectTab);
  const moveProjectTab = useWorkspaceTabStore((s) => s.moveProjectTab);
  const reopenLastClosedTab = useWorkspaceTabStore((s) => s.reopenLastClosedTab);
  const cycleTab = useWorkspaceTabStore((s) => s.cycleTab);
  const rememberRouteForTab = useWorkspaceTabStore((s) => s.rememberRouteForTab);
  const pruneMissingKeys = useWorkspaceTabStore((s) => s.pruneMissingKeys);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const pickerListRef = useRef<HTMLDivElement | null>(null);
  // Row the keyboard cursor is on. Null means "the first row": it is reset whenever the
  // picker opens or the query changes, and also when its row is filtered out.
  const [highlightedKey, setHighlightedKey] = useState<string | null>(null);
  // Raw store key of the tab being dragged (ref stays authoritative during a
  // synchronous dragstart -> drop sequence); state mirrors it for styling.
  const draggedProjectKeyRef = useRef<string | null>(null);
  const [draggedTabKey, setDraggedTabKey] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    key: string;
    placement: WorkspaceTabDropPlacement;
  } | null>(null);

  const groupByKey = new Map<string, SidebarProjectSnapshot>();
  for (const group of scopeGroups) {
    groupByKey.set(group.projectKey, group);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prunes persisted tab keys against live environment snapshots once ready
  useEffect(() => {
    if (!snapshotsReady) return;
    const valid = new Set(scopeGroups.map((g) => g.projectKey));
    pruneMissingKeys(valid);
  }, [pruneMissingKeys, scopeGroups, snapshotsReady]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs router pathname into persisted per-tab route history
  useEffect(() => {
    if (!isRememberableTabRoute(pathname)) return;
    rememberRouteForTab(activeTabId, pathname);
  }, [activeTabId, pathname, rememberRouteForTab]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the picker search DOM input when the popover opens
  useEffect(() => {
    if (!pickerOpen) return;
    const frame = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [pickerOpen]);

  // Compute live thread counts and status dots per project group (provider-agnostic).
  const visibleThreads = filterVisibleThreadListThreads(rawThreads, {
    delegatedUnderParent,
  }).filter(
    (thread) =>
      thread.archivedAt === null &&
      thread.settledAt === null &&
      !excludedEnvironmentIds.has(thread.environmentId),
  );
  const memberToGroupKey = new Map<string, string>();
  for (const group of scopeGroups) {
    for (const ref of group.memberProjectRefs) {
      memberToGroupKey.set(`${ref.environmentId}\0${ref.projectId}`, group.projectKey);
    }
  }
  const statsByProjectKey = new Map<
    string,
    { count: number; working: boolean; attention: boolean }
  >();
  for (const thread of visibleThreads) {
    const groupKey = memberToGroupKey.get(`${thread.environmentId}\0${thread.projectId}`);
    if (!groupKey) continue;
    let stats = statsByProjectKey.get(groupKey);
    if (!stats) {
      stats = { count: 0, working: false, attention: false };
      statsByProjectKey.set(groupKey, stats);
    }
    stats.count += 1;
    if (isThreadWorking(thread)) {
      stats.working = true;
    }
    const status = resolveThreadListRowStatus(thread);
    if (status === "approval" || status === "input" || status === "request") {
      stats.attention = true;
    }
  }
  const totalVisibleCount = visibleThreads.length;

  const navigateToRememberedTabRoute = (nextTabId: string) => {
    const currentPath = router.state.location.pathname;
    if (!isRememberableTabRoute(currentPath) && currentPath !== "/") {
      return;
    }
    const remembered = useWorkspaceTabStore.getState().lastRouteByTabId[nextTabId];
    if (!remembered || remembered === currentPath) return;
    void router.navigate({ to: remembered as never }).catch(() => undefined);
  };

  const handleSelectTab = (tabId: string) => {
    selectTab(tabId);
    setPickerOpen(false);
    setPickerQuery("");
    setHighlightedKey(null);
    navigateToRememberedTabRoute(tabId);
  };

  const handleCloseTab = (projectKey: string) => {
    const group = groupByKey.get(projectKey);
    const label = group?.displayName ?? projectKey;
    const result = closeProjectTab(projectKey);
    if (!result) return;
    navigateToRememberedTabRoute(result.nextActiveTabId);
    toastManager.add({
      type: "info",
      title: gt`Closed "${{ name: label }}" tab`,
      description: gt`Running threads stay active in All.`,
      actionProps: {
        children: gt`Reopen`,
        onClick: () => {
          openProjectTab(projectKey);
          navigateToRememberedTabRoute(projectKey);
        },
      },
    });
  };

  const handleReopenLast = () => {
    const reopened = reopenLastClosedTab();
    if (!reopened) return;
    setPickerOpen(false);
    setPickerQuery("");
    setHighlightedKey(null);
    navigateToRememberedTabRoute(reopened);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window keydown listener for Ctrl+Tab, Mod+Shift+[ ], Mod+Shift+W and Mod+T
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (isCommandPaletteOpen() || isKeybindingCaptureTarget(event.target)) return;

      const isMac = isMacPlatform(navigator.platform);
      const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;

      if (event.ctrlKey && !event.metaKey && !event.altKey && event.key === "Tab") {
        event.preventDefault();
        event.stopPropagation();
        const nextTabId = cycleTab(event.shiftKey ? -1 : 1);
        navigateToRememberedTabRoute(nextTabId);
        return;
      }

      // Mod+Shift+[ / Mod+Shift+] cycle workspace tabs. BracketLeft/Right codes
      // are layout-stable (event.key is "{" / "}" with Shift on US layouts).
      // Forgone while the terminal is focused: there Mod+Shift+bracket switches
      // terminal tabs instead (cmd+shift+[ / ] keybindings).
      if (
        mod &&
        event.shiftKey &&
        !event.altKey &&
        (event.code === "BracketLeft" ||
          event.code === "BracketRight" ||
          event.key === "[" ||
          event.key === "{" ||
          event.key === "]" ||
          event.key === "}")
      ) {
        if (isTerminalFocused()) return;
        event.preventDefault();
        event.stopPropagation();
        const direction =
          event.code === "BracketRight" || event.key === "]" || event.key === "}" ? 1 : -1;
        const nextTabId = cycleTab(direction);
        navigateToRememberedTabRoute(nextTabId);
        return;
      }

      if (mod && event.shiftKey && !event.altKey && event.key.toLowerCase() === "w") {
        const current = useWorkspaceTabStore.getState().activeTabId;
        if (current === ALL_WORKSPACE_TAB_ID) return;
        event.preventDefault();
        event.stopPropagation();
        handleCloseTab(current);
        return;
      }

      // Always opens the picker: from the composer, the terminal, and with the right panel open.
      // Shift is excluded on purpose: Cmd+Shift+T is left to the app (rightPanel.new in this setup).
      // Matching the physical key keeps it working under a Korean input source.
      if (
        mod &&
        !event.shiftKey &&
        !event.altKey &&
        (event.code === "KeyT" || event.key.toLowerCase() === "t")
      ) {
        event.preventDefault();
        event.stopPropagation();
        setPickerOpen((open) => !open);
        setPickerQuery("");
        setHighlightedKey(null);
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window listeners for the Mod+Shift+J/K scroll chords
  useEffect(() => installScrollChords(), []);

  const openTabs: SidebarProjectSnapshot[] = [];
  // Displayed tabs use resolved group keys; DnD must move the raw persisted
  // store keys so scratch-project aliases keep their stored identity.
  const rawKeyByGroupKey = new Map<string, string>();
  const seenOpen = new Set<string>();
  for (const rawKey of openProjectKeys) {
    const key =
      resolveSidebarProjectScopeKey({
        groups: scopeGroups,
        key: rawKey,
        settings: groupingSettings,
      }) ?? rawKey;
    const group = groupByKey.get(key);
    if (!group || seenOpen.has(group.projectKey)) continue;
    seenOpen.add(group.projectKey);
    rawKeyByGroupKey.set(group.projectKey, rawKey);
    openTabs.push(group);
  }
  const openKeySet = new Set(openTabs.map((group) => group.projectKey));

  const normalizedQuery = pickerQuery.trim().toLowerCase();
  const matchesQuery = (group: SidebarProjectSnapshot) =>
    normalizedQuery.length === 0 ||
    group.displayName.toLowerCase().includes(normalizedQuery) ||
    group.workspaceRoot.toLowerCase().includes(normalizedQuery);

  const closedGroups: SidebarProjectSnapshot[] = [];
  const seenClosed = new Set<string>();
  for (const key of closedProjectKeys) {
    const group = groupByKey.get(key);
    if (!group || openKeySet.has(group.projectKey) || seenClosed.has(group.projectKey)) continue;
    seenClosed.add(group.projectKey);
    if (matchesQuery(group)) closedGroups.push(group);
  }

  const openPickerGroups = openTabs.filter(matchesQuery);
  const closedSet = new Set(closedGroups.map((g) => g.projectKey));
  const recentOrder = new Map(recentProjectKeys.map((key, idx) => [key, idx] as const));
  const recentAndOtherGroups = scopeGroups
    .filter(
      (group) =>
        !openKeySet.has(group.projectKey) &&
        !closedSet.has(group.projectKey) &&
        matchesQuery(group),
    )
    .toSorted((a, b) => {
      const ra = recentOrder.get(a.projectKey);
      const rb = recentOrder.get(b.projectKey);
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return 0;
    });

  // "All" is a tab like the others, so it is a picker row too (first among the open tabs).
  const allLabel = gt`All`;
  const showAllRow =
    normalizedQuery.length === 0 ||
    "all".includes(normalizedQuery) ||
    allLabel.toLowerCase().includes(normalizedQuery);
  // Tab ids in the order the picker draws them, so the keyboard cursor walks them top to bottom.
  const pickerKeys = [
    ...closedGroups.map((group) => group.projectKey),
    ...(showAllRow ? [ALL_WORKSPACE_TAB_ID] : []),
    ...openPickerGroups.map((group) => group.projectKey),
    ...recentAndOtherGroups.map((group) => group.projectKey),
  ];
  const pickerIndexByKey = new Map(pickerKeys.map((key, index) => [key, index] as const));
  const highlightedIndex =
    pickerKeys.length === 0 ? -1 : (pickerIndexByKey.get(highlightedKey ?? "") ?? 0);

  const handlePickerKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    const action = workspaceTabPickerKeyAction(event.nativeEvent);
    if (action === null) return;
    // The key is ours: keep chat.new (Cmd+N), the file picker (Cmd+P) and friends from firing.
    event.preventDefault();
    event.stopPropagation();
    if (action === "close") {
      setPickerOpen(false);
      setPickerQuery("");
      setHighlightedKey(null);
      return;
    }
    if (action === "select") {
      const key = pickerKeys[highlightedIndex];
      if (key !== undefined) handleSelectTab(key);
      return;
    }
    const next = moveWorkspaceTabPickerIndex(
      highlightedIndex,
      action === "next" ? 1 : -1,
      pickerKeys.length,
    );
    const key = pickerKeys[next];
    if (key !== undefined) setHighlightedKey(key);
  };

  const pickerRowProps = (projectKey: string) => ({
    "data-picker-highlighted": pickerIndexByKey.get(projectKey) === highlightedIndex,
    // Pointer and keyboard share one cursor, so the row under the mouse is what Enter opens.
    onMouseMove: () => {
      if (pickerIndexByKey.get(projectKey) !== highlightedIndex) setHighlightedKey(projectKey);
    },
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the picker list's DOM scroll position on the keyboard-highlighted row
  useEffect(() => {
    if (!pickerOpen) return;
    pickerListRef.current
      ?.querySelector<HTMLElement>('[data-picker-highlighted="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [pickerOpen, highlightedIndex]);

  const handleTabMiddleClick = (event: ReactMouseEvent<HTMLElement>, projectKey: string) => {
    if (event.button !== 1) return;
    event.preventDefault();
    event.stopPropagation();
    handleCloseTab(projectKey);
  };

  const clearTabDrag = () => {
    draggedProjectKeyRef.current = null;
    setDraggedTabKey(null);
    setDropTarget(null);
  };

  const resolveDraggedProjectKey = (event: ReactDragEvent<HTMLElement>) => {
    if (draggedProjectKeyRef.current) return draggedProjectKeyRef.current;
    // Fallback for a drag that began outside this handler (data is only
    // readable on drop, never during dragover, in real browsers).
    try {
      return event.dataTransfer.getData(WORKSPACE_TAB_DRAG_TYPE) || null;
    } catch {
      return null;
    }
  };

  const handleTabDragStart = (
    event: ReactDragEvent<HTMLElement>,
    group: SidebarProjectSnapshot,
  ) => {
    const rawKey = rawKeyByGroupKey.get(group.projectKey) ?? group.projectKey;
    draggedProjectKeyRef.current = rawKey;
    setDraggedTabKey(group.projectKey);
    setDropTarget(null);
    event.dataTransfer.effectAllowed = "move";
    try {
      event.dataTransfer.setData(WORKSPACE_TAB_DRAG_TYPE, rawKey);
      event.dataTransfer.setData("text/plain", rawKey);
    } catch {}
  };

  const placementForDragEvent = (event: ReactDragEvent<HTMLElement>): WorkspaceTabDropPlacement => {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientX < rect.left + rect.width / 2 ? "before" : "after";
  };

  const handleTabDragOver = (event: ReactDragEvent<HTMLElement>, group: SidebarProjectSnapshot) => {
    if (!draggedProjectKeyRef.current) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const placement = placementForDragEvent(event);
    setDropTarget((previous) =>
      previous?.key === group.projectKey && previous.placement === placement
        ? previous
        : { key: group.projectKey, placement },
    );
  };

  const handleTabDragLeave = (
    event: ReactDragEvent<HTMLElement>,
    group: SidebarProjectSnapshot,
  ) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) {
      return;
    }
    setDropTarget((previous) => (previous?.key === group.projectKey ? null : previous));
  };

  const handleTabDrop = (event: ReactDragEvent<HTMLElement>, group: SidebarProjectSnapshot) => {
    const sourceKey = resolveDraggedProjectKey(event);
    if (!sourceKey || !draggedProjectKeyRef.current) return;
    event.preventDefault();
    const targetKey = rawKeyByGroupKey.get(group.projectKey) ?? group.projectKey;
    moveProjectTab(sourceKey, targetKey, placementForDragEvent(event));
    clearTabDrag();
  };

  const handleAllTabDragOver = (event: ReactDragEvent<HTMLElement>) => {
    if (!draggedProjectKeyRef.current) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setDropTarget((previous) =>
      previous?.key === ALL_WORKSPACE_TAB_ID
        ? previous
        : { key: ALL_WORKSPACE_TAB_ID, placement: "before" },
    );
  };

  const handleAllTabDrop = (event: ReactDragEvent<HTMLElement>) => {
    const sourceKey = resolveDraggedProjectKey(event);
    if (!sourceKey || !draggedProjectKeyRef.current) return;
    event.preventDefault();
    moveProjectTab(sourceKey, ALL_WORKSPACE_TAB_ID, "before");
    clearTabDrag();
  };

  // Dropping on the empty tab-bar background moves the tab to the very end.
  const handleTabBarBackgroundDragOver = (event: ReactDragEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget || !draggedProjectKeyRef.current) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setDropTarget((previous) =>
      previous?.key === WORKSPACE_TAB_END_DROP_KEY
        ? previous
        : { key: WORKSPACE_TAB_END_DROP_KEY, placement: "after" },
    );
  };

  const handleTabBarBackgroundDrop = (event: ReactDragEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    const sourceKey = resolveDraggedProjectKey(event);
    const lastGroup = openTabs.at(-1);
    if (!sourceKey || !draggedProjectKeyRef.current || !lastGroup) return;
    event.preventDefault();
    moveProjectTab(
      sourceKey,
      rawKeyByGroupKey.get(lastGroup.projectKey) ?? lastGroup.projectKey,
      "after",
    );
    clearTabDrag();
  };

  const isAllActive = activeTabId === ALL_WORKSPACE_TAB_ID || !openKeySet.has(activeTabId);
  const barStyle: CSSProperties | undefined =
    isMacosDesktop && !isWindowFullscreen
      ? { paddingLeft: "var(--desktop-window-controls-inset, 90px)" }
      : undefined;

  return (
    <div
      data-workspace-tab-bar=""
      data-window-fullscreen={isWindowFullscreen ? "" : undefined}
      role="region"
      aria-label={gt`Workspace tabs`}
      style={barStyle}
      className={cn(
        "relative z-40 flex h-[var(--workspace-tabs-height)] shrink-0 items-stretch gap-1 border-b border-border bg-sidebar pr-2 pl-2 select-none",
        isElectron && "drag-region",
      )}
    >
      <nav
        aria-label={gt`Open project tabs`}
        onDragOver={handleTabBarBackgroundDragOver}
        onDrop={handleTabBarBackgroundDrop}
        className="flex min-w-0 flex-1 items-end gap-0.5 overflow-x-auto pt-1 [-webkit-app-region:no-drag] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <button
          type="button"
          data-workspace-tab={ALL_WORKSPACE_TAB_ID}
          data-active={isAllActive ? "true" : undefined}
          data-drop-placement={
            dropTarget?.key === ALL_WORKSPACE_TAB_ID ? dropTarget.placement : undefined
          }
          onClick={() => handleSelectTab(ALL_WORKSPACE_TAB_ID)}
          onDragOver={handleAllTabDragOver}
          onDragLeave={() =>
            setDropTarget((previous) => (previous?.key === ALL_WORKSPACE_TAB_ID ? null : previous))
          }
          onDrop={handleAllTabDrop}
          className={cn(
            "group relative -mb-px inline-flex h-[calc(var(--workspace-tabs-height)-5px)] shrink-0 items-center gap-1.5 rounded-t-md border px-2.5 text-xs font-medium outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            isAllActive
              ? "border-border border-b-background bg-background text-foreground"
              : "mb-0.5 h-[calc(var(--workspace-tabs-height)-8px)] border-transparent text-muted-foreground hover:bg-sidebar-row-hover hover:text-foreground",
          )}
        >
          <LayoutGridIcon className="size-3.5 shrink-0 opacity-80" aria-hidden />
          <span className="whitespace-nowrap">{gt`All`}</span>
          {totalVisibleCount > 0 ? (
            <span className="rounded-full bg-muted px-1.5 py-0.5 font-mono text-3xs leading-none text-muted-foreground tabular-nums">
              {totalVisibleCount}
            </span>
          ) : null}
          {dropTarget?.key === ALL_WORKSPACE_TAB_ID ? (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-y-0.5 right-0 z-10 w-0.5 rounded-full bg-primary"
            />
          ) : null}
        </button>

        {openTabs.map((group) => {
          const isActive = activeTabId === group.projectKey;
          const stats = statsByProjectKey.get(group.projectKey) ?? EMPTY_STATS;
          const fallbacks = groupIconFallbacks(group.memberProjects, group);
          const isLastOpenTab = openTabs.at(-1)?.projectKey === group.projectKey;
          const dropPlacement =
            dropTarget?.key === group.projectKey
              ? dropTarget.placement
              : dropTarget?.key === WORKSPACE_TAB_END_DROP_KEY && isLastOpenTab
                ? "after"
                : undefined;
          return (
            <div
              key={group.projectKey}
              data-workspace-tab={group.projectKey}
              data-active={isActive ? "true" : undefined}
              data-dragging={draggedTabKey === group.projectKey ? "true" : undefined}
              data-drop-placement={dropPlacement}
              draggable
              onDragStart={(event) => handleTabDragStart(event, group)}
              onDragEnd={clearTabDrag}
              onDragOver={(event) => handleTabDragOver(event, group)}
              onDragLeave={(event) => handleTabDragLeave(event, group)}
              onDrop={(event) => handleTabDrop(event, group)}
              onAuxClick={(event) => handleTabMiddleClick(event, group.projectKey)}
              className={cn(
                "group relative -mb-px inline-flex h-[calc(var(--workspace-tabs-height)-5px)] max-w-52 shrink-0 cursor-grab items-center gap-1 rounded-t-md border pr-1 pl-2 text-xs transition-colors active:cursor-grabbing",
                isActive
                  ? "border-border border-b-background bg-background font-medium text-foreground"
                  : "mb-0.5 h-[calc(var(--workspace-tabs-height)-8px)] border-transparent text-muted-foreground hover:bg-sidebar-row-hover hover:text-foreground",
                draggedTabKey === group.projectKey && "opacity-50",
              )}
            >
              {dropPlacement ? (
                <span
                  aria-hidden
                  className={cn(
                    "pointer-events-none absolute inset-y-0.5 z-10 w-0.5 rounded-full bg-primary",
                    dropPlacement === "before" ? "left-0" : "right-0",
                  )}
                />
              ) : null}
              <button
                type="button"
                onClick={() => handleSelectTab(group.projectKey)}
                className="flex h-full min-w-0 items-center gap-1.5 bg-transparent text-left outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <ProjectFavicon
                  project={group}
                  fallbackProjects={fallbacks}
                  monogramTitle={group.displayName}
                  className="size-3.5 shrink-0 rounded-xs"
                />
                <span className="truncate">{group.displayName}</span>
                {stats.attention ? (
                  <span
                    className="size-1.5 shrink-0 rounded-full bg-warning"
                    aria-label={gt`Needs attention`}
                  />
                ) : stats.working ? (
                  <span
                    className="size-1.5 shrink-0 rounded-full bg-info motion-safe:animate-pulse"
                    aria-label={gt`Working`}
                  />
                ) : null}
                {stats.count > 0 ? (
                  <span className="rounded-full bg-muted px-1.5 py-0.5 font-mono text-3xs leading-none text-muted-foreground tabular-nums">
                    {stats.count}
                  </span>
                ) : null}
              </button>
              <SharedTooltipTrigger
                label={gt`Close tab (⌘⇧W)`}
                render={
                  <button
                    type="button"
                    draggable={false}
                    aria-label={gt`Close ${{ name: group.displayName }} tab`}
                    onClick={(event) => {
                      event.stopPropagation();
                      handleCloseTab(group.projectKey);
                    }}
                    className={cn(
                      "inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                      isActive
                        ? "opacity-75 hover:opacity-100"
                        : "opacity-0 group-hover:opacity-80",
                    )}
                  >
                    <XIcon className="size-3" aria-hidden />
                  </button>
                }
              />
            </div>
          );
        })}

        <div className="flex shrink-0 items-center pb-1 pl-0.5">
          <Popover
            open={pickerOpen}
            onOpenChange={(open) => {
              setPickerOpen(open);
              setHighlightedKey(null);
              if (!open) setPickerQuery("");
            }}
          >
            <SharedTooltipTrigger
              label={gt`Open project tab`}
              render={
                <PopoverTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={gt`Open project tab`}
                    >
                      <PlusIcon className="size-3.5" aria-hidden />
                    </Button>
                  }
                />
              }
            />
            <PopoverPopup
              align="start"
              side="bottom"
              sideOffset={6}
              padding="none"
              className="w-80 overflow-hidden"
            >
              <div className="flex flex-col p-2">
                {/* data-keybinding-capture: app shortcuts (Cmd+P file picker, ...) ignore keys typed here. */}
                <div
                  data-keybinding-capture=""
                  className="flex items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-1.5"
                >
                  <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <input
                    ref={searchInputRef}
                    type="search"
                    value={pickerQuery}
                    onChange={(event) => {
                      setPickerQuery(event.currentTarget.value);
                      setHighlightedKey(null);
                    }}
                    onKeyDown={handlePickerKeyDown}
                    placeholder={gt`Search projects…`}
                    aria-label={gt`Search projects to open in tab`}
                    className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-hidden placeholder:text-muted-foreground"
                  />
                </div>

                <div
                  ref={pickerListRef}
                  className="mt-2 flex max-h-80 flex-col gap-2 overflow-y-auto"
                >
                  {closedGroups.length > 0 ? (
                    <div className="flex flex-col gap-0.5">
                      <div className="flex items-center justify-between px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
                        <span>{gt`Recently closed`}</span>
                        <button
                          type="button"
                          onClick={handleReopenLast}
                          className="text-2xs font-medium text-primary hover:underline"
                        >
                          {gt`Reopen last`}
                        </button>
                      </div>
                      {closedGroups.map((group) => (
                        <button
                          key={group.projectKey}
                          type="button"
                          onClick={() => handleSelectTab(group.projectKey)}
                          {...pickerRowProps(group.projectKey)}
                          className={cn(
                            "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent",
                            PICKER_ROW_HIGHLIGHT_CLASS,
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <ProjectFavicon
                              project={group}
                              fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
                              monogramTitle={group.displayName}
                              className="size-4 shrink-0 rounded-xs"
                            />
                            <span className="truncate font-medium">{group.displayName}</span>
                          </span>
                          <span className="shrink-0 text-2xs font-medium text-primary">
                            {gt`Reopen`}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : null}

                  {showAllRow || openPickerGroups.length > 0 ? (
                    <div className="flex flex-col gap-0.5">
                      <div className="px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
                        {gt`Open tabs`}
                      </div>
                      {showAllRow ? (
                        <button
                          type="button"
                          onClick={() => handleSelectTab(ALL_WORKSPACE_TAB_ID)}
                          {...pickerRowProps(ALL_WORKSPACE_TAB_ID)}
                          className={cn(
                            "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent",
                            isAllActive
                              ? "bg-accent/70 font-medium text-foreground"
                              : "text-foreground",
                            PICKER_ROW_HIGHLIGHT_CLASS,
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                              <LayoutGridIcon className="size-3.5" aria-hidden />
                            </span>
                            <span className="truncate">{allLabel}</span>
                          </span>
                          <span className="shrink-0 text-2xs text-muted-foreground">
                            {isAllActive ? gt`Current` : gt`Switch`}
                          </span>
                        </button>
                      ) : null}
                      {openPickerGroups.map((group) => {
                        const active = group.projectKey === activeTabId;
                        return (
                          <button
                            key={group.projectKey}
                            type="button"
                            onClick={() => handleSelectTab(group.projectKey)}
                            {...pickerRowProps(group.projectKey)}
                            className={cn(
                              "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent",
                              active
                                ? "bg-accent/70 font-medium text-foreground"
                                : "text-foreground",
                              PICKER_ROW_HIGHLIGHT_CLASS,
                            )}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <ProjectFavicon
                                project={group}
                                fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
                                monogramTitle={group.displayName}
                                className="size-4 shrink-0 rounded-xs"
                              />
                              <span className="truncate">{group.displayName}</span>
                            </span>
                            <span className="shrink-0 text-2xs text-muted-foreground">
                              {active ? gt`Current` : gt`Switch`}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  {recentAndOtherGroups.length > 0 ? (
                    <div className="flex flex-col gap-0.5">
                      <div className="px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
                        {gt`Recent projects`}
                      </div>
                      {recentAndOtherGroups.map((group) => {
                        const stats = statsByProjectKey.get(group.projectKey) ?? EMPTY_STATS;
                        return (
                          <button
                            key={group.projectKey}
                            type="button"
                            onClick={() => handleSelectTab(group.projectKey)}
                            {...pickerRowProps(group.projectKey)}
                            className={cn(
                              "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent",
                              PICKER_ROW_HIGHLIGHT_CLASS,
                            )}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <ProjectFavicon
                                project={group}
                                fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
                                monogramTitle={group.displayName}
                                className="size-4 shrink-0 rounded-xs"
                              />
                              <span className="truncate">{group.displayName}</span>
                            </span>
                            {stats.count > 0 ? (
                              <span className="shrink-0 font-mono text-3xs text-muted-foreground tabular-nums">
                                {stats.count}
                              </span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  {closedGroups.length === 0 &&
                  !showAllRow &&
                  openPickerGroups.length === 0 &&
                  recentAndOtherGroups.length === 0 ? (
                    <div className="px-2 py-4 text-center text-xs text-muted-foreground">
                      {gt`No matching projects`}
                    </div>
                  ) : null}
                </div>

                <div className="mt-2 border-t border-border pt-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setPickerOpen(false);
                      setPickerQuery("");
                      openCommandPalette({ open: "add-project" });
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <FolderPlusIcon className="size-3.5 shrink-0" aria-hidden />
                    <span>{gt`Add project folder…`}</span>
                  </button>
                  {/* Key symbols only, so there is nothing to translate. */}
                  <div
                    aria-hidden
                    className="mt-1 flex items-center justify-center gap-3 text-3xs text-muted-foreground/70"
                  >
                    <span>↑ ↓</span>
                    <span>{isMacPlatform(navigator.platform) ? "⌘N ⌘P" : "Ctrl+N Ctrl+P"}</span>
                    <span>↵</span>
                  </div>
                </div>
              </div>
            </PopoverPopup>
          </Popover>
        </div>
      </nav>

      {closedProjectKeys.length > 0 ? (
        <div className="flex shrink-0 items-center [-webkit-app-region:no-drag]">
          <SharedTooltipTrigger
            label={gt`Reopen last closed tab`}
            render={
              <button
                type="button"
                onClick={handleReopenLast}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-border bg-background px-2 text-2xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <RotateCcwIcon className="size-3 shrink-0" aria-hidden />
                <span className="hidden sm:inline">{gt`Reopen`}</span>
                <span className="font-mono text-3xs tabular-nums">{closedProjectKeys.length}</span>
              </button>
            }
          />
        </div>
      ) : null}
    </div>
  );
});

export const WorkspaceTabBar = memo(function WorkspaceTabBar({
  isMacosDesktop,
  isWindowFullscreen,
}: {
  readonly isMacosDesktop: boolean;
  readonly isWindowFullscreen: boolean;
}) {
  const excludedIds = useUiStateStore((store) => store.sidebarExcludedEnvironmentIds);
  const excludedEnvironmentIds = new Set<EnvironmentId>(excludedIds);
  const projectGroups = useSidebarProjectGroups(excludedEnvironmentIds);
  const allProjectSnapshotsReady = useAllEnvironmentProjectSnapshotsReady();
  const allProjectConfigsReady = useAtomValue(environmentProjects.projectConfigsReadyAtom);
  const rawThreads = useQuietThreadShells(false);
  const delegatedUnderParent = useDelegatedUnderParent();

  return (
    <WorkspaceTabBarContent
      isMacosDesktop={isMacosDesktop}
      isWindowFullscreen={isWindowFullscreen}
      projectGroups={projectGroups}
      excludedEnvironmentIds={excludedEnvironmentIds}
      rawThreads={rawThreads}
      delegatedUnderParent={delegatedUnderParent ?? EMPTY_DELEGATED_SET}
      snapshotsReady={allProjectSnapshotsReady && allProjectConfigsReady}
    />
  );
});
