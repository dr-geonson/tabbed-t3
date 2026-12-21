import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type { CSSProperties } from "react";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../test/render";
import type { SidebarProjectGroupMember, SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { useUiStateStore } from "../uiStateStore";
import { ALL_WORKSPACE_TAB_ID, useWorkspaceTabStore } from "../workspaceTabStore";
import { WorkspaceTabBarContent } from "./WorkspaceTabBar";

const envId = EnvironmentId.make("env-local");

function makeGroup(id: string, title: string, root: string): SidebarProjectSnapshot {
  const projectId = ProjectId.make(id);
  const member: SidebarProjectGroupMember = {
    id: projectId,
    environmentId: envId,
    title,
    workspaceRoot: root,
    repositoryIdentity: null,
    faviconPath: null,
    projectIcon: null,
    defaultModelSelection: null,
    defaultThreadEnvMode: null,
    autoPull: false,
    scripts: [],
    trackedFolders: [],
    pinnedAt: null,
    archivedAt: null,
    createdAt: "2026-12-19T00:00:00.000Z" as never,
    updatedAt: "2026-12-19T05:00:00.000Z" as never,
    physicalProjectKey: `${envId}:${id}`,
    environmentLabel: "Local",
  };
  return {
    ...member,
    projectKey: `repo:${id}`,
    displayName: title,
    groupedProjectCount: 1,
    environmentPresence: "local-only",
    allRemoteMembersAreDesktopLocal: true,
    allRemoteMembersAreWsl: false,
    memberProjects: [member],
    memberProjectRefs: [{ environmentId: envId, projectId }],
    remoteEnvironmentLabels: [],
    pinned: false,
    archived: false,
  };
}

const mockGroups: SidebarProjectSnapshot[] = [
  makeGroup("payments", "payments-api", "/work/payments-api"),
  makeGroup("t3code", "t3code", "/work/t3code"),
  makeGroup("infra", "infra-net", "/work/infra-net"),
];

function resetTabState() {
  const prevUi = useUiStateStore.getState();
  const prevTabs = useWorkspaceTabStore.getState();
  useUiStateStore.setState({ sidebarProjectScopeKeys: [], sidebarExcludedEnvironmentIds: [] });
  useWorkspaceTabStore.setState({
    openProjectKeys: [],
    activeTabId: ALL_WORKSPACE_TAB_ID,
    closedProjectKeys: [],
    recentProjectKeys: [],
    lastRouteByTabId: {},
  });
  return {
    [Symbol.dispose]() {
      useUiStateStore.setState({
        sidebarProjectScopeKeys: prevUi.sidebarProjectScopeKeys,
        sidebarExcludedEnvironmentIds: prevUi.sidebarExcludedEnvironmentIds,
      });
      useWorkspaceTabStore.setState({
        openProjectKeys: prevTabs.openProjectKeys,
        activeTabId: prevTabs.activeTabId,
        closedProjectKeys: prevTabs.closedProjectKeys,
        recentProjectKeys: prevTabs.recentProjectKeys,
        lastRouteByTabId: prevTabs.lastRouteByTabId,
      });
    },
  };
}

describe("WorkspaceTabBar", () => {
  it("opens projects via picker search, avoids duplicates, closes with X, and reopens", async () => {
    using _reset = resetTabState();
    await page.viewport(1280, 800);
    await using screen = await render(
      <div style={{ "--workspace-tabs-height": "38px" } as CSSProperties}>
        <WorkspaceTabBarContent
          isMacosDesktop={false}
          isWindowFullscreen={false}
          projectGroups={mockGroups}
          excludedEnvironmentIds={new Set()}
          rawThreads={[]}
          delegatedUnderParent={new Set()}
          snapshotsReady
        />
      </div>,
    );

    const allTab = screen.container.querySelector('[data-workspace-tab="all"]')!;
    expect(allTab.getAttribute("data-active")).toBe("true");

    await userEvent.click(screen.getByRole("button", { name: "Open project tab" }));
    const searchInput = screen.getByRole("searchbox", { name: "Search projects to open in tab" });
    await userEvent.fill(searchInput, "payments");
    await userEvent.click(screen.getByRole("button", { name: /payments-api/ }));

    await vi.waitFor(() => {
      expect(
        screen.container
          .querySelector('[data-workspace-tab="repo:payments"]')
          ?.getAttribute("data-active"),
      ).toBe("true");
    });
    expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual(["repo:payments"]);

    await userEvent.click(screen.getByRole("button", { name: "Open project tab" }));
    await userEvent.click(screen.getByRole("button", { name: /t3code/ }));
    await vi.waitFor(() => {
      expect(screen.container.querySelectorAll("[data-workspace-tab]").length).toBe(3);
    });

    await userEvent.click(screen.getByRole("button", { name: "Open project tab" }));
    await userEvent.click(screen.getByRole("button", { name: /payments-api.*Switch/ }));
    expect(screen.container.querySelectorAll("[data-workspace-tab]").length).toBe(3);
    expect(
      screen.container
        .querySelector('[data-workspace-tab="repo:payments"]')
        ?.getAttribute("data-active"),
    ).toBe("true");

    await userEvent.click(screen.getByRole("button", { name: "Close payments-api tab" }));
    await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-workspace-tab="repo:payments"]')).toBeNull();
      expect(
        screen.container
          .querySelector('[data-workspace-tab="repo:t3code"]')
          ?.getAttribute("data-active"),
      ).toBe("true");
    });

    await userEvent.click(screen.getByRole("button", { name: /^Reopen \d+$/ }));
    await vi.waitFor(() => {
      expect(
        screen.container
          .querySelector('[data-workspace-tab="repo:payments"]')
          ?.getAttribute("data-active"),
      ).toBe("true");
    });
  });

  it("cycles tabs with Ctrl+Tab without interfering with other shortcuts", async () => {
    using _reset = resetTabState();
    await page.viewport(1280, 800);
    useWorkspaceTabStore.getState().openProjectTab("repo:payments");
    useWorkspaceTabStore.getState().openProjectTab("repo:t3code");
    useWorkspaceTabStore.getState().selectTab(ALL_WORKSPACE_TAB_ID);

    await using screen = await render(
      <div style={{ "--workspace-tabs-height": "38px" } as CSSProperties}>
        <WorkspaceTabBarContent
          isMacosDesktop={false}
          isWindowFullscreen={false}
          projectGroups={mockGroups}
          excludedEnvironmentIds={new Set()}
          rawThreads={[]}
          delegatedUnderParent={new Set()}
          snapshotsReady
        />
      </div>,
    );

    await userEvent.keyboard("{Control>}{Tab}{/Control}");
    await vi.waitFor(() => {
      expect(
        screen.container
          .querySelector('[data-workspace-tab="repo:payments"]')
          ?.getAttribute("data-active"),
      ).toBe("true");
    });

    await userEvent.keyboard("{Control>}{Tab}{/Control}");
    await vi.waitFor(() => {
      expect(
        screen.container
          .querySelector('[data-workspace-tab="repo:t3code"]')
          ?.getAttribute("data-active"),
      ).toBe("true");
    });
  });

  it("cycles tabs with Mod+Shift+BracketRight and Mod+Shift+BracketLeft", async () => {
    using _reset = resetTabState();
    await page.viewport(1280, 800);
    useWorkspaceTabStore.getState().openProjectTab("repo:payments");
    useWorkspaceTabStore.getState().openProjectTab("repo:t3code");
    useWorkspaceTabStore.getState().selectTab(ALL_WORKSPACE_TAB_ID);

    await using screen = await render(
      <div style={{ "--workspace-tabs-height": "38px" } as CSSProperties}>
        <WorkspaceTabBarContent
          isMacosDesktop={false}
          isWindowFullscreen={false}
          projectGroups={mockGroups}
          excludedEnvironmentIds={new Set()}
          rawThreads={[]}
          delegatedUnderParent={new Set()}
          snapshotsReady
        />
      </div>,
    );

    // Mod is Cmd on Mac platforms and Ctrl elsewhere.
    const modKey = /mac|iphone|ipad|ipod/i.test(navigator.platform) ? "Meta" : "Control";
    const expectActiveTab = async (projectKey: string) => {
      await vi.waitFor(() => {
        expect(
          screen.container
            .querySelector(`[data-workspace-tab="${projectKey}"]`)
            ?.getAttribute("data-active"),
        ).toBe("true");
      });
    };

    await userEvent.keyboard(`{${modKey}>}{Shift>}{BracketRight}{/Shift}{/${modKey}}`);
    await expectActiveTab("repo:payments");
    await userEvent.keyboard(`{${modKey}>}{Shift>}{BracketRight}{/Shift}{/${modKey}}`);
    await expectActiveTab("repo:t3code");
    await userEvent.keyboard(`{${modKey}>}{Shift>}{BracketLeft}{/Shift}{/${modKey}}`);
    await expectActiveTab("repo:payments");
  });

  describe("project picker keyboard", () => {
    const modKey = /mac|iphone|ipad|ipod/i.test(navigator.platform) ? "Meta" : "Control";
    const searchInput = () => document.querySelector<HTMLInputElement>('input[type="search"]');
    const highlightedRow = () =>
      document.querySelector('[data-picker-highlighted="true"]')?.textContent ?? "";
    const renderBar = () =>
      render(
        <div style={{ "--workspace-tabs-height": "38px" } as CSSProperties}>
          <textarea aria-label="composer" />
          <WorkspaceTabBarContent
            isMacosDesktop={false}
            isWindowFullscreen={false}
            projectGroups={mockGroups}
            excludedEnvironmentIds={new Set()}
            rawThreads={[]}
            delegatedUnderParent={new Set()}
            snapshotsReady
          />
        </div>,
      );
    const openPicker = async () => {
      await userEvent.keyboard(`{${modKey}>}{KeyT}{/${modKey}}`);
      await vi.waitFor(() => {
        expect(searchInput()).not.toBeNull();
        expect(document.activeElement).toBe(searchInput());
      });
    };

    it("opens with Cmd+T even from the composer, moves with Cmd+N / Cmd+P, and Enter opens the row", async () => {
      using _reset = resetTabState();
      await page.viewport(1280, 800);
      await using screen = await renderBar();

      screen.container.querySelector("textarea")?.focus();
      expect(document.activeElement?.tagName).toBe("TEXTAREA");
      await openPicker();

      // Rows follow the order shown (All, then the projects); the first one starts highlighted.
      expect(highlightedRow()).toContain("All");

      // The app's own Cmd+N (new thread) must not see these keys.
      // The dispatcher runs Cmd+N (chat.new) from a window bubble listener. The picker stops
      // N / P at the input, so they must be seen while capturing but never reach the bubble.
      const captured: string[] = [];
      const bubbled: string[] = [];
      const isNavKey = (event: KeyboardEvent) => event.code === "KeyN" || event.code === "KeyP";
      const onCapture = (event: KeyboardEvent) => {
        if (isNavKey(event)) captured.push(event.code);
      };
      const onBubble = (event: KeyboardEvent) => {
        if (isNavKey(event)) bubbled.push(event.code);
      };
      window.addEventListener("keydown", onCapture, true);
      window.addEventListener("keydown", onBubble);
      try {
        await userEvent.keyboard(`{${modKey}>}{KeyN}{/${modKey}}`);
        await vi.waitFor(() => expect(highlightedRow()).toContain("payments-api"));
        await userEvent.keyboard(`{${modKey}>}{KeyN}{/${modKey}}`);
        await vi.waitFor(() => expect(highlightedRow()).toContain("t3code"));
        await userEvent.keyboard(`{${modKey}>}{KeyN}{/${modKey}}`);
        await vi.waitFor(() => expect(highlightedRow()).toContain("infra-net"));
        // Wraps past the last row, back to All.
        await userEvent.keyboard(`{${modKey}>}{KeyN}{/${modKey}}`);
        await vi.waitFor(() => expect(highlightedRow()).toContain("All"));
        await userEvent.keyboard(`{${modKey}>}{KeyP}{/${modKey}}`);
        await vi.waitFor(() => expect(highlightedRow()).toContain("infra-net"));
        // Ctrl+N / Ctrl+P and the arrow keys do the same.
        await userEvent.keyboard("{Control>}{KeyP}{/Control}");
        await vi.waitFor(() => expect(highlightedRow()).toContain("t3code"));
        await userEvent.keyboard("{ArrowDown}");
        await vi.waitFor(() => expect(highlightedRow()).toContain("infra-net"));
        await userEvent.keyboard("{ArrowUp}");
        await vi.waitFor(() => expect(highlightedRow()).toContain("t3code"));
      } finally {
        window.removeEventListener("keydown", onCapture, true);
        window.removeEventListener("keydown", onBubble);
      }
      // Cmd+N x4, Cmd+P x1, Ctrl+P x1.
      expect(captured).toHaveLength(6);
      expect(bubbled).toEqual([]);

      await userEvent.keyboard("{Enter}");
      await vi.waitFor(() => {
        expect(searchInput()).toBeNull();
        expect(useWorkspaceTabStore.getState().activeTabId).toBe("repo:t3code");
      });
      expect(useWorkspaceTabStore.getState().openProjectKeys).toEqual(["repo:t3code"]);
    });

    it("opens with Cmd+T from the terminal, ahead of the right panel's own Cmd+T", async () => {
      using _reset = resetTabState();
      await page.viewport(1280, 800);
      await using screen = await render(
        <div style={{ "--workspace-tabs-height": "38px" } as CSSProperties}>
          <div data-terminal-owner="drawer">
            <textarea aria-label="terminal" />
          </div>
          <WorkspaceTabBarContent
            isMacosDesktop={false}
            isWindowFullscreen={false}
            projectGroups={mockGroups}
            excludedEnvironmentIds={new Set()}
            rawThreads={[]}
            delegatedUnderParent={new Set()}
            snapshotsReady
          />
        </div>,
      );
      screen.container.querySelector<HTMLElement>("[data-terminal-owner] textarea")?.focus();
      expect(document.activeElement?.closest("[data-terminal-owner]")).not.toBeNull();

      // The open right panel listens for the same chord on document (capture), after window.
      const panelSaw: string[] = [];
      const onPanelKey = (event: KeyboardEvent) => {
        if (event.code === "KeyT") panelSaw.push(event.code);
      };
      document.addEventListener("keydown", onPanelKey, true);
      try {
        await openPicker();
      } finally {
        document.removeEventListener("keydown", onPanelKey, true);
      }
      expect(panelSaw).toEqual([]);
    });

    it("keeps its keys out of the app's shortcut dispatcher", async () => {
      using _reset = resetTabState();
      await page.viewport(1280, 800);
      await using _screen = await renderBar();
      await openPicker();
      // The dispatcher skips keys typed inside [data-keybinding-capture]; that is what stops
      // Cmd+P (file picker) from firing while the picker is open.
      expect(searchInput()?.closest("[data-keybinding-capture]")).not.toBeNull();
    });

    it("resets the highlight to the first match when the query changes", async () => {
      using _reset = resetTabState();
      await page.viewport(1280, 800);
      await using _screen = await renderBar();
      await openPicker();

      await userEvent.keyboard(`{${modKey}>}{KeyN}{/${modKey}}`);
      await vi.waitFor(() => expect(highlightedRow()).toContain("payments-api"));

      await userEvent.keyboard("infra");
      await vi.waitFor(() => expect(highlightedRow()).toContain("infra-net"));
      await userEvent.keyboard("{Enter}");
      await vi.waitFor(() => {
        expect(searchInput()).toBeNull();
        expect(useWorkspaceTabStore.getState().activeTabId).toBe("repo:infra");
      });
    });

    it("lists All as a row, so the keyboard can switch back to it", async () => {
      using _reset = resetTabState();
      await page.viewport(1280, 800);
      useWorkspaceTabStore.getState().openProjectTab("repo:t3code");
      await using _screen = await renderBar();
      expect(useWorkspaceTabStore.getState().activeTabId).toBe("repo:t3code");
      await openPicker();

      // All sits first in Open tabs, ahead of the project tabs.
      const rows = () =>
        [...document.querySelectorAll("[data-picker-highlighted]")].map((row) => row.textContent);
      expect(rows()[0]).toContain("All");
      expect(rows()[1]).toContain("t3code");

      await userEvent.keyboard("{ArrowDown}");
      await vi.waitFor(() => expect(highlightedRow()).toContain("t3code"));
      await userEvent.keyboard("{ArrowUp}");
      await vi.waitFor(() => expect(highlightedRow()).toContain("All"));
      await userEvent.keyboard("{Enter}");
      await vi.waitFor(() => {
        expect(searchInput()).toBeNull();
        expect(useWorkspaceTabStore.getState().activeTabId).toBe(ALL_WORKSPACE_TAB_ID);
      });
    });

    it("finds All by typing it, and hides it when the query matches nothing of it", async () => {
      using _reset = resetTabState();
      await page.viewport(1280, 800);
      await using _screen = await renderBar();
      await openPicker();
      const rows = () =>
        [...document.querySelectorAll("[data-picker-highlighted]")].map((row) => row.textContent);

      await userEvent.keyboard("all");
      await vi.waitFor(() => expect(rows()).toHaveLength(1));
      expect(rows()[0]).toContain("All");

      await userEvent.keyboard("{Backspace}{Backspace}{Backspace}infra");
      await vi.waitFor(() => expect(rows()).toHaveLength(1));
      expect(rows()[0]).toContain("infra-net");
    });

    it("does nothing on Enter when no project matches, and closes again with Cmd+T", async () => {
      using _reset = resetTabState();
      await page.viewport(1280, 800);
      await using _screen = await renderBar();
      await openPicker();

      await userEvent.keyboard("zzz-no-such-project");
      await userEvent.keyboard("{Enter}");
      expect(searchInput()).not.toBeNull();
      expect(useWorkspaceTabStore.getState().openProjectKeys).toEqual([]);

      await userEvent.keyboard(`{${modKey}>}{KeyT}{/${modKey}}`);
      await vi.waitFor(() => expect(searchInput()).toBeNull());
    });
  });

  it("reorders tabs by dragging one tab onto another and onto All", async () => {
    using _reset = resetTabState();
    await page.viewport(1280, 800);
    useWorkspaceTabStore.getState().openProjectTab("repo:payments");
    useWorkspaceTabStore.getState().openProjectTab("repo:t3code");
    useWorkspaceTabStore.getState().openProjectTab("repo:infra");

    await using screen = await render(
      <div style={{ "--workspace-tabs-height": "38px" } as CSSProperties}>
        <WorkspaceTabBarContent
          isMacosDesktop={false}
          isWindowFullscreen={false}
          projectGroups={mockGroups}
          excludedEnvironmentIds={new Set()}
          rawThreads={[]}
          delegatedUnderParent={new Set()}
          snapshotsReady
        />
      </div>,
    );

    const tabElement = (projectKey: string) =>
      screen.container.querySelector(`[data-workspace-tab="${projectKey}"]`)!;
    const fireDragEvent = (
      target: Element,
      type: string,
      dataTransfer: DataTransfer,
      clientX = 0,
    ) => {
      target.dispatchEvent(
        new DragEvent(type, {
          bubbles: true,
          cancelable: true,
          composed: true,
          clientX,
          dataTransfer,
        }),
      );
    };
    const displayedProjectKeys = () =>
      Array.from(screen.container.querySelectorAll("[data-workspace-tab]"))
        .map((element) => element.getAttribute("data-workspace-tab"))
        .filter((key) => key !== ALL_WORKSPACE_TAB_ID);

    // Drag payments-api onto the left half of infra-net: it lands before infra-net.
    const paymentsTab = tabElement("repo:payments");
    const infraTab = tabElement("repo:infra");
    const infraRect = infraTab.getBoundingClientRect();
    const beforeInfraX = infraRect.left + 2;
    const firstTransfer = new DataTransfer();
    fireDragEvent(
      paymentsTab,
      "dragstart",
      firstTransfer,
      paymentsTab.getBoundingClientRect().left + 2,
    );
    fireDragEvent(infraTab, "dragover", firstTransfer, beforeInfraX);
    await vi.waitFor(() => {
      expect(tabElement("repo:infra").getAttribute("data-drop-placement")).toBe("before");
    });
    fireDragEvent(infraTab, "drop", firstTransfer, beforeInfraX);
    fireDragEvent(paymentsTab, "dragend", firstTransfer);

    expect(useWorkspaceTabStore.getState().openProjectKeys).toEqual([
      "repo:t3code",
      "repo:payments",
      "repo:infra",
    ]);
    await vi.waitFor(() => {
      expect(displayedProjectKeys()).toEqual(["repo:t3code", "repo:payments", "repo:infra"]);
    });

    // Drag infra-net onto the fixed All tab: it becomes the first project tab.
    const allTab = tabElement(ALL_WORKSPACE_TAB_ID);
    const secondTransfer = new DataTransfer();
    fireDragEvent(tabElement("repo:infra"), "dragstart", secondTransfer);
    fireDragEvent(allTab, "dragover", secondTransfer);
    await vi.waitFor(() => {
      expect(tabElement(ALL_WORKSPACE_TAB_ID).getAttribute("data-drop-placement")).toBe("before");
    });
    fireDragEvent(allTab, "drop", secondTransfer);
    fireDragEvent(tabElement("repo:infra"), "dragend", secondTransfer);

    expect(useWorkspaceTabStore.getState().openProjectKeys).toEqual([
      "repo:infra",
      "repo:t3code",
      "repo:payments",
    ]);
    await vi.waitFor(() => {
      expect(displayedProjectKeys()).toEqual(["repo:infra", "repo:t3code", "repo:payments"]);
    });
  });
});
