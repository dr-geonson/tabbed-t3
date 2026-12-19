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
