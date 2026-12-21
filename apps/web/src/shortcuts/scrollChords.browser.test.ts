import { describe, expect, it, vi } from "vite-plus/test";

import {
  findScrollTarget,
  installScrollChords,
  registerTimelineScrollChords,
  scrollChordDirection,
} from "./scrollChords";

const mac = (code: string, init: Partial<KeyboardEventInit> = {}) => ({
  code,
  metaKey: true,
  ctrlKey: false,
  shiftKey: true,
  altKey: false,
  isComposing: false,
  ...init,
});

describe("scrollChordDirection", () => {
  it("maps Cmd+Shift+J down and Cmd+Shift+K up by physical key", () => {
    expect(scrollChordDirection(mac("KeyJ"), true)).toBe("down");
    expect(scrollChordDirection(mac("KeyK"), true)).toBe("up");
  });

  it("ignores other modifiers, composition and other keys", () => {
    expect(scrollChordDirection(mac("KeyJ", { shiftKey: false }), true)).toBeNull();
    expect(scrollChordDirection(mac("KeyJ", { metaKey: false }), true)).toBeNull();
    expect(scrollChordDirection(mac("KeyJ", { altKey: true }), true)).toBeNull();
    expect(scrollChordDirection(mac("KeyJ", { ctrlKey: true }), true)).toBeNull();
    expect(scrollChordDirection(mac("KeyJ", { isComposing: true }), true)).toBeNull();
    expect(scrollChordDirection(mac("KeyH"), true)).toBeNull();
  });

  it("uses Ctrl off macOS", () => {
    expect(scrollChordDirection(mac("KeyJ", { metaKey: false, ctrlKey: true }), false)).toBe(
      "down",
    );
    expect(scrollChordDirection(mac("KeyJ"), false)).toBeNull();
  });
});

function sandbox() {
  const stack = new DisposableStack();
  stack.defer(() => {
    document.body.innerHTML = "";
  });
  return stack;
}

function chordsOnMac() {
  const stack = sandbox();
  vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
  stack.defer(() => vi.restoreAllMocks());
  stack.defer(installScrollChords(window));
  return stack;
}

function scroller(height: number, contentHeight: number): HTMLDivElement {
  const element = document.createElement("div");
  element.style.cssText = `overflow-y:auto;height:${height}px;width:200px`;
  const content = document.createElement("div");
  content.style.height = `${contentHeight}px`;
  content.tabIndex = 0;
  element.append(content);
  document.body.append(element);
  return element;
}

function timelineTarget(scrollNode: HTMLElement) {
  return { scrollNode, page: vi.fn() };
}

function chord(code: "KeyJ" | "KeyK", target: EventTarget = document.body, repeat = false) {
  const event = new KeyboardEvent("keydown", {
    code,
    metaKey: true,
    shiftKey: true,
    repeat,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

describe("findScrollTarget", () => {
  it("chains out of a nested scroller that is at its edge", () => {
    using _sandbox = sandbox();
    const outer = document.createElement("div");
    outer.style.cssText = "overflow-y:auto;height:200px";
    const tall = document.createElement("div");
    tall.style.height = "2000px";
    const inner = document.createElement("div");
    inner.style.cssText = "overflow-y:auto;height:100px";
    const content = document.createElement("div");
    content.style.height = "400px";
    inner.append(content);
    tall.append(inner);
    outer.append(tall);
    document.body.append(outer);

    inner.scrollTop = 300;

    expect(findScrollTarget(content, "down")).toBe(outer);
    expect(findScrollTarget(content, "up")).toBe(inner);
  });
});

describe("scroll chords", () => {
  it("scrolls the focused pane by a page and consumes the key", async () => {
    using _stack = chordsOnMac();
    const pane = scroller(200, 2000);
    const focus = pane.firstElementChild as HTMLElement;
    focus.focus();

    expect(chord("KeyJ", focus).defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(pane.scrollTop).toBeGreaterThan(100));

    const settled = pane.scrollTop;
    chord("KeyK", focus);
    await vi.waitFor(() => expect(pane.scrollTop).toBeLessThan(settled));
  });

  it("leaves terminal focus and open dialogs alone", () => {
    using _stack = chordsOnMac();
    const pane = scroller(200, 2000);
    const content = pane.firstElementChild as HTMLElement;
    const terminal = document.createElement("div");
    terminal.dataset.terminalOwner = "drawer";
    terminal.tabIndex = 0;
    content.append(terminal);
    terminal.focus();
    expect(chord("KeyJ", terminal).defaultPrevented).toBe(false);

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.append(dialog);
    content.focus();
    expect(chord("KeyJ", content).defaultPrevented).toBe(false);
    expect(pane.scrollTop).toBe(0);
  });

  it("sends editor focus to the timeline instead of scrolling the editor", () => {
    using stack = chordsOnMac();
    const timeline = timelineTarget(scroller(200, 2000));
    stack.defer(registerTimelineScrollChords(timeline));
    const editor = document.createElement("div");
    editor.contentEditable = "true";
    editor.style.cssText = "overflow-y:auto;height:40px";
    editor.textContent = "draft ".repeat(300);
    document.body.append(editor);
    editor.focus();

    expect(chord("KeyJ", editor).defaultPrevented).toBe(true);
    expect(timeline.page).toHaveBeenCalledWith("PageDown");
    expect(editor.scrollTop).toBe(0);
  });

  it("taps the timeline's page scroller once, then steps it on each auto-repeat", () => {
    using stack = chordsOnMac();
    const timelineNode = scroller(200, 2000);
    const timeline = timelineTarget(timelineNode);
    stack.defer(registerTimelineScrollChords(timeline));
    const focus = timelineNode.firstElementChild as HTMLElement;
    focus.focus();

    chord("KeyJ", focus);
    expect(timeline.page).toHaveBeenCalledExactlyOnceWith("PageDown");

    // macOS sends no key up while Cmd is held, so a hold is only a run of repeats.
    chord("KeyJ", focus, true);
    chord("KeyJ", focus, true);
    expect(timeline.page).toHaveBeenCalledOnce();
    expect(timelineNode.scrollTop).toBeGreaterThan(0);
    expect(timelineNode.scrollTop).toBeLessThan(100);
  });

  it("scrolls the pane last clicked when focus is left on the body", async () => {
    using stack = chordsOnMac();
    const timelineNode = scroller(200, 2000);
    const timeline = timelineTarget(timelineNode);
    stack.defer(registerTimelineScrollChords(timeline));
    const sidePane = scroller(200, 2000);
    sidePane.firstElementChild?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    (document.activeElement as HTMLElement | null)?.blur();

    chord("KeyJ", document.body);
    await vi.waitFor(() => expect(sidePane.scrollTop).toBeGreaterThan(100));
    expect(timeline.page).not.toHaveBeenCalled();

    timelineNode.firstElementChild?.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true }),
    );
    chord("KeyJ", document.body);
    expect(timeline.page).toHaveBeenCalledWith("PageDown");
  });

  it("does nothing when no pane can scroll that way", () => {
    using _stack = chordsOnMac();
    const pane = scroller(200, 2000);
    const focus = pane.firstElementChild as HTMLElement;
    focus.focus();

    expect(chord("KeyK", focus).defaultPrevented).toBe(false);
  });

  it("keeps a side chat's timeline apart from the main one", () => {
    using stack = chordsOnMac();
    const main = timelineTarget(scroller(200, 2000));
    const side = document.createElement("div");
    side.dataset.sideChatPane = "";
    document.body.append(side);
    const sideNode = scroller(200, 2000);
    side.append(sideNode);
    const sideTimeline = timelineTarget(sideNode);
    stack.defer(registerTimelineScrollChords(main));
    stack.defer(registerTimelineScrollChords(sideTimeline));
    const sideEditor = document.createElement("div");
    sideEditor.contentEditable = "true";
    sideEditor.tabIndex = 0;
    side.append(sideEditor);
    sideEditor.focus();

    chord("KeyJ", sideEditor);

    expect(sideTimeline.page).toHaveBeenCalledOnce();
    expect(main.page).not.toHaveBeenCalled();
  });
});
