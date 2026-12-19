import { beforeEach, describe, expect, it } from "vite-plus/test";

import { useUiStateStore } from "./uiStateStore";
import {
  ALL_WORKSPACE_TAB_ID,
  isRememberableTabRoute,
  parsePersistedWorkspaceTabs,
  useWorkspaceTabStore,
} from "./workspaceTabStore";

describe("workspaceTabStore", () => {
  beforeEach(() => {
    useUiStateStore.setState({ sidebarProjectScopeKeys: [] });
    useWorkspaceTabStore.setState({
      openProjectKeys: [],
      activeTabId: ALL_WORKSPACE_TAB_ID,
      closedProjectKeys: [],
      recentProjectKeys: [],
      lastRouteByTabId: {},
    });
  });

  it("opens project tabs without duplicates and syncs sidebar project scope", () => {
    const store = useWorkspaceTabStore.getState();
    store.openProjectTab("repo:payments");
    store.openProjectTab("repo:t3code");
    store.openProjectTab("repo:payments");

    const next = useWorkspaceTabStore.getState();
    expect(next.openProjectKeys).toEqual(["repo:payments", "repo:t3code"]);
    expect(next.activeTabId).toBe("repo:payments");
    expect(next.recentProjectKeys).toEqual(["repo:payments", "repo:t3code"]);
    expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual(["repo:payments"]);
  });

  it("keeps All tab fixed, focuses neighbor on close, and reopens closed tabs in LIFO order", () => {
    const store = useWorkspaceTabStore.getState();
    store.openProjectTab("repo:a");
    store.openProjectTab("repo:b");
    store.openProjectTab("repo:c");
    store.rememberRouteForTab("repo:b", "/local/thread-b1");

    expect(store.closeProjectTab(ALL_WORKSPACE_TAB_ID)).toBeNull();

    // Activate middle tab B and close it -> right neighbor C becomes active.
    store.selectTab("repo:b");
    const closedB = store.closeProjectTab("repo:b");
    expect(closedB).toEqual({ closedKey: "repo:b", nextActiveTabId: "repo:c" });
    expect(useWorkspaceTabStore.getState().activeTabId).toBe("repo:c");
    expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual(["repo:c"]);

    // Close rightmost C -> left neighbor A becomes active.
    const closedC = store.closeProjectTab("repo:c");
    expect(closedC).toEqual({ closedKey: "repo:c", nextActiveTabId: "repo:a" });
    expect(useWorkspaceTabStore.getState().activeTabId).toBe("repo:a");

    // Close last project tab A -> falls back to All tab with empty scope keys.
    const closedA = store.closeProjectTab("repo:a");
    expect(closedA).toEqual({ closedKey: "repo:a", nextActiveTabId: ALL_WORKSPACE_TAB_ID });
    expect(useWorkspaceTabStore.getState().activeTabId).toBe(ALL_WORKSPACE_TAB_ID);
    expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual([]);

    // Reopen LIFO: A -> C -> B, preserving B's remembered route.
    expect(store.reopenLastClosedTab()).toBe("repo:a");
    expect(store.reopenLastClosedTab()).toBe("repo:c");
    expect(store.reopenLastClosedTab()).toBe("repo:b");
    expect(useWorkspaceTabStore.getState().lastRouteByTabId["repo:b"]).toBe("/local/thread-b1");
    expect(useWorkspaceTabStore.getState().closedProjectKeys).toEqual([]);
  });

  it("cycles through All and open project tabs with wrap-around", () => {
    const store = useWorkspaceTabStore.getState();
    store.openProjectTab("repo:a");
    store.openProjectTab("repo:b");
    store.selectTab(ALL_WORKSPACE_TAB_ID);

    expect(store.cycleTab(1)).toBe("repo:a");
    expect(store.cycleTab(1)).toBe("repo:b");
    expect(store.cycleTab(1)).toBe(ALL_WORKSPACE_TAB_ID);
    expect(store.cycleTab(-1)).toBe("repo:b");
  });

  it("syncs bidirectionally when external sidebar scope changes", () => {
    useUiStateStore.getState().setSidebarProjectScopeKeys(["repo:external"]);
    expect(useWorkspaceTabStore.getState().openProjectKeys).toEqual(["repo:external"]);
    expect(useWorkspaceTabStore.getState().activeTabId).toBe("repo:external");

    useUiStateStore.getState().setSidebarProjectScopeKeys([]);
    // Closing scope returns active tab to All without discarding open tabs.
    expect(useWorkspaceTabStore.getState().activeTabId).toBe(ALL_WORKSPACE_TAB_ID);
    expect(useWorkspaceTabStore.getState().openProjectKeys).toEqual(["repo:external"]);
  });

  it("reorders project tabs by drag-and-drop placement without changing the active tab", () => {
    const store = useWorkspaceTabStore.getState();
    store.openProjectTab("repo:a");
    store.openProjectTab("repo:b");
    store.openProjectTab("repo:c");
    store.selectTab("repo:b");

    // Drag A after C -> last position.
    expect(store.moveProjectTab("repo:a", "repo:c", "after")).toBe(true);
    expect(useWorkspaceTabStore.getState().openProjectKeys).toEqual(["repo:b", "repo:c", "repo:a"]);
    // Drag A before B (wrapping past the front) -> first project position.
    expect(store.moveProjectTab("repo:a", "repo:b", "before")).toBe(true);
    expect(useWorkspaceTabStore.getState().openProjectKeys).toEqual(["repo:a", "repo:b", "repo:c"]);
    // Dropping on the fixed All tab moves the tab to the first project position.
    expect(store.moveProjectTab("repo:c", ALL_WORKSPACE_TAB_ID)).toBe(true);
    expect(useWorkspaceTabStore.getState().openProjectKeys).toEqual(["repo:c", "repo:a", "repo:b"]);

    // Reordering never changes which tab is active or the synced sidebar scope.
    expect(useWorkspaceTabStore.getState().activeTabId).toBe("repo:b");
    expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual(["repo:b"]);
  });

  it("rejects no-op and invalid tab moves", () => {
    const store = useWorkspaceTabStore.getState();
    store.openProjectTab("repo:a");
    store.openProjectTab("repo:b");

    // Already immediately before the target.
    expect(store.moveProjectTab("repo:a", "repo:b", "before")).toBe(false);
    // Same tab, the fixed All tab as source, and unknown keys cannot move.
    expect(store.moveProjectTab("repo:a", "repo:a", "after")).toBe(false);
    expect(store.moveProjectTab(ALL_WORKSPACE_TAB_ID, "repo:b")).toBe(false);
    expect(store.moveProjectTab("repo:missing", "repo:b")).toBe(false);
    expect(store.moveProjectTab("repo:a", "repo:missing", "after")).toBe(false);
    expect(useWorkspaceTabStore.getState().openProjectKeys).toEqual(["repo:a", "repo:b"]);
  });

  it("only remembers thread/draft routes and parses persisted data safely", () => {
    expect(isRememberableTabRoute("/local/thread-1")).toBe(true);
    expect(isRememberableTabRoute("/draft/draft-1")).toBe(true);
    expect(isRememberableTabRoute("/settings")).toBe(false);
    expect(isRememberableTabRoute("/pull-requests")).toBe(false);
    expect(isRememberableTabRoute("/")).toBe(false);

    const parsed = parsePersistedWorkspaceTabs(
      {
        openProjectKeys: ["repo:a", "all", "", "repo:a"],
        activeTabId: "repo:missing",
        closedProjectKeys: ["repo:a", "repo:b"],
      },
      ["repo:initial"],
    );
    expect(parsed.openProjectKeys).toEqual(["repo:a", "repo:initial"]);
    expect(parsed.activeTabId).toBe("repo:initial");
    expect(parsed.closedProjectKeys).toEqual(["repo:b"]);
  });
});
