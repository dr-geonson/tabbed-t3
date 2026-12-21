import { describe, expect, it } from "vite-plus/test";

import {
  moveWorkspaceTabPickerIndex,
  workspaceTabPickerKeyAction,
  type WorkspaceTabPickerKeyEvent,
} from "./workspaceTabPicker";

function keyEvent(overrides: Partial<WorkspaceTabPickerKeyEvent>): WorkspaceTabPickerKeyEvent {
  return {
    key: "",
    code: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...overrides,
  };
}

describe("workspaceTabPickerKeyAction", () => {
  it("moves with the arrow keys and opens with Enter", () => {
    expect(workspaceTabPickerKeyAction(keyEvent({ key: "ArrowDown" }))).toBe("next");
    expect(workspaceTabPickerKeyAction(keyEvent({ key: "ArrowUp" }))).toBe("previous");
    expect(workspaceTabPickerKeyAction(keyEvent({ key: "Enter" }))).toBe("select");
  });

  it("moves with Cmd+N / Cmd+P and Ctrl+N / Ctrl+P", () => {
    expect(workspaceTabPickerKeyAction(keyEvent({ code: "KeyN", key: "n", metaKey: true }))).toBe(
      "next",
    );
    expect(workspaceTabPickerKeyAction(keyEvent({ code: "KeyP", key: "p", metaKey: true }))).toBe(
      "previous",
    );
    expect(workspaceTabPickerKeyAction(keyEvent({ code: "KeyN", key: "n", ctrlKey: true }))).toBe(
      "next",
    );
    expect(workspaceTabPickerKeyAction(keyEvent({ code: "KeyP", key: "p", ctrlKey: true }))).toBe(
      "previous",
    );
  });

  it("matches the physical key, so a Korean input source still works", () => {
    expect(workspaceTabPickerKeyAction(keyEvent({ code: "KeyN", key: "ㅜ", metaKey: true }))).toBe(
      "next",
    );
    expect(workspaceTabPickerKeyAction(keyEvent({ code: "KeyP", key: "ㅔ", metaKey: true }))).toBe(
      "previous",
    );
  });

  it("closes on Cmd/Ctrl+T", () => {
    expect(workspaceTabPickerKeyAction(keyEvent({ code: "KeyT", key: "t", metaKey: true }))).toBe(
      "close",
    );
    expect(workspaceTabPickerKeyAction(keyEvent({ code: "KeyT", key: "t", ctrlKey: true }))).toBe(
      "close",
    );
  });

  it("leaves typing, other chords and IME composition alone", () => {
    // Plain N / P are just letters in the search box.
    expect(workspaceTabPickerKeyAction(keyEvent({ code: "KeyN", key: "n" }))).toBeNull();
    expect(workspaceTabPickerKeyAction(keyEvent({ code: "KeyP", key: "p" }))).toBeNull();
    // Shift or Alt change the meaning (Cmd+Shift+N, Cmd+Alt+P, Shift+Enter).
    expect(
      workspaceTabPickerKeyAction(
        keyEvent({ code: "KeyN", key: "N", metaKey: true, shiftKey: true }),
      ),
    ).toBeNull();
    expect(
      workspaceTabPickerKeyAction(
        keyEvent({ code: "KeyP", key: "p", metaKey: true, altKey: true }),
      ),
    ).toBeNull();
    expect(workspaceTabPickerKeyAction(keyEvent({ key: "Enter", shiftKey: true }))).toBeNull();
    expect(workspaceTabPickerKeyAction(keyEvent({ key: "ArrowDown", altKey: true }))).toBeNull();
    // Other Cmd chords stay with the app.
    expect(
      workspaceTabPickerKeyAction(keyEvent({ code: "KeyK", key: "k", metaKey: true })),
    ).toBeNull();
    // Cmd+Enter is not "open".
    expect(workspaceTabPickerKeyAction(keyEvent({ key: "Enter", metaKey: true }))).toBeNull();
  });

  it("ignores Enter and arrows while an IME composition is open", () => {
    expect(workspaceTabPickerKeyAction(keyEvent({ key: "Enter", isComposing: true }))).toBeNull();
    expect(workspaceTabPickerKeyAction(keyEvent({ key: "Enter", keyCode: 229 }))).toBeNull();
    expect(
      workspaceTabPickerKeyAction(keyEvent({ key: "ArrowDown", isComposing: true })),
    ).toBeNull();
  });
});

describe("moveWorkspaceTabPickerIndex", () => {
  it("wraps around at both ends", () => {
    expect(moveWorkspaceTabPickerIndex(0, 1, 3)).toBe(1);
    expect(moveWorkspaceTabPickerIndex(2, 1, 3)).toBe(0);
    expect(moveWorkspaceTabPickerIndex(0, -1, 3)).toBe(2);
    expect(moveWorkspaceTabPickerIndex(1, -1, 3)).toBe(0);
  });

  it("handles an empty list and an out-of-range cursor", () => {
    expect(moveWorkspaceTabPickerIndex(0, 1, 0)).toBe(-1);
    expect(moveWorkspaceTabPickerIndex(-1, 1, 3)).toBe(0);
    expect(moveWorkspaceTabPickerIndex(-1, -1, 3)).toBe(2);
    expect(moveWorkspaceTabPickerIndex(9, 1, 3)).toBe(0);
  });

  it("stays put on a single row", () => {
    expect(moveWorkspaceTabPickerIndex(0, 1, 1)).toBe(0);
    expect(moveWorkspaceTabPickerIndex(0, -1, 1)).toBe(0);
  });
});
