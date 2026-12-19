import { create } from "zustand";

import { useUiStateStore } from "./uiStateStore";

export const ALL_WORKSPACE_TAB_ID = "all" as const;
export const WORKSPACE_TABS_STORAGE_KEY = "t3code:workspace-tabs:v1";
export const MAX_RECENT_WORKSPACE_TABS = 20;

export interface PersistedWorkspaceTabState {
  openProjectKeys?: string[];
  activeTabId?: string;
  closedProjectKeys?: string[];
  recentProjectKeys?: string[];
  lastRouteByTabId?: Record<string, string>;
}

export interface WorkspaceTabData {
  /** Open project scope keys in display order ("all" is always rendered first, never stored here). */
  openProjectKeys: string[];
  /** Currently active tab id: "all" or a projectKey in openProjectKeys. */
  activeTabId: string;
  /** Recently closed project keys, newest first (for ⌘⇧T reopen and recent picker). */
  closedProjectKeys: string[];
  /** Recently visited project keys, newest first (capped at MAX_RECENT_WORKSPACE_TABS). */
  recentProjectKeys: string[];
  /** Last thread or draft pathname visited per tab id, restored when switching or reopening. */
  lastRouteByTabId: Record<string, string>;
}

export interface CloseWorkspaceTabResult {
  readonly closedKey: string;
  readonly nextActiveTabId: string;
}

export type WorkspaceTabDropPlacement = "before" | "after";

export interface WorkspaceTabStore extends WorkspaceTabData {
  openProjectTab: (projectKey: string) => void;
  selectTab: (tabId: string) => void;
  closeProjectTab: (projectKey: string) => CloseWorkspaceTabResult | null;
  moveProjectTab: (
    projectKey: string,
    targetProjectKey: string,
    placement?: WorkspaceTabDropPlacement,
  ) => boolean;
  reopenLastClosedTab: () => string | null;
  cycleTab: (delta: 1 | -1) => string;
  rememberRouteForTab: (tabId: string, pathname: string) => void;
  syncFromScopeKeys: (keys: readonly string[]) => void;
  pruneMissingKeys: (validKeys: ReadonlySet<string>) => void;
}

function sanitizeKeyList(value: unknown, limit = Infinity): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.length === 0 || item === ALL_WORKSPACE_TAB_ID) continue;
    if (seen.has(item)) continue;
    seen.add(item);
    result.push(item);
    if (result.length >= limit) break;
  }
  return result;
}

function sanitizeRouteMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  const entries = Object.entries(value).filter(
    (entry): entry is [string, string] =>
      entry[0].length > 0 && typeof entry[1] === "string" && entry[1].startsWith("/"),
  );
  return Object.fromEntries(entries);
}

export function isRememberableTabRoute(pathname: string): boolean {
  if (!pathname.startsWith("/")) return false;
  if (
    pathname === "/" ||
    pathname === "/settings" ||
    pathname.startsWith("/settings/") ||
    pathname === "/usage" ||
    pathname.startsWith("/usage/") ||
    pathname === "/welcome" ||
    pathname.startsWith("/welcome/") ||
    pathname === "/pull-requests" ||
    pathname.startsWith("/pull-requests/") ||
    pathname === "/issues" ||
    pathname.startsWith("/issues/") ||
    pathname === "/workflows" ||
    pathname.startsWith("/workflows/") ||
    pathname.startsWith("/projects/")
  ) {
    return false;
  }
  return true;
}

export function parsePersistedWorkspaceTabs(
  parsed: PersistedWorkspaceTabState,
  initialScopeKeys: readonly string[] = [],
): WorkspaceTabData {
  const openProjectKeys = sanitizeKeyList(parsed.openProjectKeys);
  const closedProjectKeys = sanitizeKeyList(
    parsed.closedProjectKeys,
    MAX_RECENT_WORKSPACE_TABS,
  ).filter((key) => !openProjectKeys.includes(key));
  const recentProjectKeys = sanitizeKeyList(parsed.recentProjectKeys, MAX_RECENT_WORKSPACE_TABS);
  const lastRouteByTabId = sanitizeRouteMap(parsed.lastRouteByTabId);

  let activeTabId =
    typeof parsed.activeTabId === "string" &&
    (parsed.activeTabId === ALL_WORKSPACE_TAB_ID || openProjectKeys.includes(parsed.activeTabId))
      ? parsed.activeTabId
      : ALL_WORKSPACE_TAB_ID;

  // Respect an already-persisted single-project sidebar scope on first upgrade.
  if (initialScopeKeys.length === 1) {
    const scopeKey = initialScopeKeys[0]!;
    if (scopeKey !== ALL_WORKSPACE_TAB_ID) {
      if (!openProjectKeys.includes(scopeKey)) {
        openProjectKeys.push(scopeKey);
      }
      activeTabId = scopeKey;
      if (!recentProjectKeys.includes(scopeKey)) {
        recentProjectKeys.unshift(scopeKey);
      }
    }
  }

  return {
    openProjectKeys,
    activeTabId,
    closedProjectKeys: closedProjectKeys.filter((key) => !openProjectKeys.includes(key)),
    recentProjectKeys: recentProjectKeys.slice(0, MAX_RECENT_WORKSPACE_TABS),
    lastRouteByTabId,
  };
}

function readInitialWorkspaceTabs(): WorkspaceTabData {
  const scopeKeys = useUiStateStore.getState().sidebarProjectScopeKeys;
  if (typeof window === "undefined") {
    return parsePersistedWorkspaceTabs({}, scopeKeys);
  }
  try {
    const raw = window.localStorage.getItem(WORKSPACE_TABS_STORAGE_KEY);
    if (!raw) return parsePersistedWorkspaceTabs({}, scopeKeys);
    return parsePersistedWorkspaceTabs(JSON.parse(raw) as PersistedWorkspaceTabState, scopeKeys);
  } catch {
    return parsePersistedWorkspaceTabs({}, scopeKeys);
  }
}

function persistWorkspaceTabs(state: WorkspaceTabData): void {
  if (typeof window === "undefined") return;
  try {
    const payload: PersistedWorkspaceTabState = {
      openProjectKeys: state.openProjectKeys,
      activeTabId: state.activeTabId,
      closedProjectKeys: state.closedProjectKeys,
      recentProjectKeys: state.recentProjectKeys,
      lastRouteByTabId: state.lastRouteByTabId,
    };
    window.localStorage.setItem(WORKSPACE_TABS_STORAGE_KEY, JSON.stringify(payload));
  } catch {}
}

function touchRecent(recent: readonly string[], key: string): string[] {
  return [key, ...recent.filter((candidate) => candidate !== key)].slice(
    0,
    MAX_RECENT_WORKSPACE_TABS,
  );
}

let syncingUiScope = false;

function syncUiScopeKeys(nextTabId: string): void {
  const nextKeys = nextTabId === ALL_WORKSPACE_TAB_ID ? [] : [nextTabId];
  const currentKeys = useUiStateStore.getState().sidebarProjectScopeKeys;
  if (
    currentKeys.length === nextKeys.length &&
    currentKeys.every((key, index) => key === nextKeys[index])
  ) {
    return;
  }
  syncingUiScope = true;
  try {
    useUiStateStore.getState().setSidebarProjectScopeKeys(nextKeys);
  } finally {
    syncingUiScope = false;
  }
}

export const useWorkspaceTabStore = create<WorkspaceTabStore>((set, get) => ({
  ...readInitialWorkspaceTabs(),

  openProjectTab: (projectKey) => {
    if (!projectKey || projectKey === ALL_WORKSPACE_TAB_ID) {
      get().selectTab(ALL_WORKSPACE_TAB_ID);
      return;
    }
    set((state) => {
      const openProjectKeys = state.openProjectKeys.includes(projectKey)
        ? state.openProjectKeys
        : [...state.openProjectKeys, projectKey];
      const closedProjectKeys = state.closedProjectKeys.filter((k) => k !== projectKey);
      const recentProjectKeys = touchRecent(state.recentProjectKeys, projectKey);
      return {
        openProjectKeys,
        activeTabId: projectKey,
        closedProjectKeys,
        recentProjectKeys,
      };
    });
    syncUiScopeKeys(projectKey);
  },

  selectTab: (tabId) => {
    if (tabId === ALL_WORKSPACE_TAB_ID) {
      if (get().activeTabId !== ALL_WORKSPACE_TAB_ID) {
        set({ activeTabId: ALL_WORKSPACE_TAB_ID });
      }
      syncUiScopeKeys(ALL_WORKSPACE_TAB_ID);
      return;
    }
    get().openProjectTab(tabId);
  },

  closeProjectTab: (projectKey) => {
    if (!projectKey || projectKey === ALL_WORKSPACE_TAB_ID) return null;
    const state = get();
    const index = state.openProjectKeys.indexOf(projectKey);
    if (index === -1) return null;

    const nextOpen = state.openProjectKeys.filter((k) => k !== projectKey);
    const nextClosed = [
      projectKey,
      ...state.closedProjectKeys.filter((k) => k !== projectKey),
    ].slice(0, MAX_RECENT_WORKSPACE_TABS);

    let nextActiveTabId = state.activeTabId;
    if (state.activeTabId === projectKey) {
      // Right neighbor -> left neighbor -> All tab.
      nextActiveTabId = nextOpen[index] ?? nextOpen[index - 1] ?? ALL_WORKSPACE_TAB_ID;
    }

    set({
      openProjectKeys: nextOpen,
      activeTabId: nextActiveTabId,
      closedProjectKeys: nextClosed,
    });
    if (nextActiveTabId !== state.activeTabId) {
      syncUiScopeKeys(nextActiveTabId);
    }
    return { closedKey: projectKey, nextActiveTabId };
  },

  moveProjectTab: (projectKey, targetProjectKey, placement = "before") => {
    if (!projectKey || projectKey === ALL_WORKSPACE_TAB_ID || !targetProjectKey) return false;
    if (projectKey === targetProjectKey) return false;
    const state = get();
    const sourceIndex = state.openProjectKeys.indexOf(projectKey);
    if (sourceIndex === -1) return false;

    // Dropping on the fixed All tab moves the tab to the first project position.
    let insertionIndex = 0;
    if (targetProjectKey !== ALL_WORKSPACE_TAB_ID) {
      const targetIndex = state.openProjectKeys.indexOf(targetProjectKey);
      if (targetIndex === -1) return false;
      insertionIndex = placement === "after" ? targetIndex + 1 : targetIndex;
    }

    const withoutSource = state.openProjectKeys.filter((key) => key !== projectKey);
    // Removing the source shifts every later insertion point left by one.
    const insertAt = insertionIndex > sourceIndex ? insertionIndex - 1 : insertionIndex;
    if (insertAt < 0 || insertAt > withoutSource.length) return false;
    const nextOpenProjectKeys = [
      ...withoutSource.slice(0, insertAt),
      projectKey,
      ...withoutSource.slice(insertAt),
    ];
    if (nextOpenProjectKeys.every((key, index) => key === state.openProjectKeys[index])) {
      return false;
    }
    // Reordering is order-only: active tab, scope, recents, and routes stay untouched.
    set({ openProjectKeys: nextOpenProjectKeys });
    return true;
  },

  reopenLastClosedTab: () => {
    const state = get();
    const [projectKey, ...restClosed] = state.closedProjectKeys;
    if (!projectKey) return null;
    const nextOpen = state.openProjectKeys.includes(projectKey)
      ? state.openProjectKeys
      : [...state.openProjectKeys, projectKey];
    set({
      openProjectKeys: nextOpen,
      activeTabId: projectKey,
      closedProjectKeys: restClosed,
      recentProjectKeys: touchRecent(state.recentProjectKeys, projectKey),
    });
    syncUiScopeKeys(projectKey);
    return projectKey;
  },

  cycleTab: (delta) => {
    const state = get();
    const order = [ALL_WORKSPACE_TAB_ID, ...state.openProjectKeys];
    if (order.length <= 1) return ALL_WORKSPACE_TAB_ID;
    const currentIndex = Math.max(0, order.indexOf(state.activeTabId));
    const nextTabId = order[(currentIndex + delta + order.length) % order.length]!;
    get().selectTab(nextTabId);
    return nextTabId;
  },

  rememberRouteForTab: (tabId, pathname) => {
    if (!tabId || !isRememberableTabRoute(pathname)) return;
    set((state) => {
      if (state.lastRouteByTabId[tabId] === pathname) return state;
      return {
        lastRouteByTabId: {
          ...state.lastRouteByTabId,
          [tabId]: pathname,
        },
      };
    });
  },

  syncFromScopeKeys: (keys) => {
    if (syncingUiScope) return;
    const state = get();
    if (keys.length === 0) {
      if (state.activeTabId !== ALL_WORKSPACE_TAB_ID) {
        set({ activeTabId: ALL_WORKSPACE_TAB_ID });
      }
      return;
    }
    if (keys.length === 1) {
      const key = keys[0]!;
      if (key === ALL_WORKSPACE_TAB_ID) return;
      const openProjectKeys = state.openProjectKeys.includes(key)
        ? state.openProjectKeys
        : [...state.openProjectKeys, key];
      const closedProjectKeys = state.closedProjectKeys.filter((k) => k !== key);
      const recentProjectKeys = touchRecent(state.recentProjectKeys, key);
      if (
        state.activeTabId === key &&
        openProjectKeys === state.openProjectKeys &&
        closedProjectKeys.length === state.closedProjectKeys.length &&
        recentProjectKeys[0] === state.recentProjectKeys[0]
      ) {
        return;
      }
      set({
        openProjectKeys,
        activeTabId: key,
        closedProjectKeys,
        recentProjectKeys,
      });
      return;
    }
    // Multi-project filter chosen via the sidebar scope menu: leave open tabs intact, show All tab active.
    if (state.activeTabId !== ALL_WORKSPACE_TAB_ID) {
      set({ activeTabId: ALL_WORKSPACE_TAB_ID });
    }
  },

  pruneMissingKeys: (validKeys) => {
    set((state) => {
      const openProjectKeys = state.openProjectKeys.filter((key) => validKeys.has(key));
      const closedProjectKeys = state.closedProjectKeys.filter((key) => validKeys.has(key));
      const recentProjectKeys = state.recentProjectKeys.filter((key) => validKeys.has(key));
      const activeTabId =
        state.activeTabId === ALL_WORKSPACE_TAB_ID || openProjectKeys.includes(state.activeTabId)
          ? state.activeTabId
          : ALL_WORKSPACE_TAB_ID;
      if (
        openProjectKeys.length === state.openProjectKeys.length &&
        closedProjectKeys.length === state.closedProjectKeys.length &&
        recentProjectKeys.length === state.recentProjectKeys.length &&
        activeTabId === state.activeTabId
      ) {
        return state;
      }
      return {
        openProjectKeys,
        closedProjectKeys,
        recentProjectKeys,
        activeTabId,
      };
    });
  },
}));

useWorkspaceTabStore.subscribe((state) => {
  persistWorkspaceTabs(state);
});

useUiStateStore.subscribe((state, previous) => {
  if (state.sidebarProjectScopeKeys !== previous.sidebarProjectScopeKeys) {
    useWorkspaceTabStore.getState().syncFromScopeKeys(state.sidebarProjectScopeKeys);
  }
});
