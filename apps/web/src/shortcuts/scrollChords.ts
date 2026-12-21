import { isMacPlatform } from "@t3tools/shared/keybindings";

import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "../components/chat/composerFocusRedirect";
import { isElementOfAnyWindow } from "../lib/ownerWindow";
import { isInSideChatPane } from "../lib/sideChatPane";
import { isTerminalFocused } from "../lib/terminalFocus";

export type ScrollChordDirection = "up" | "down";
type PageKey = "PageUp" | "PageDown";

const PAGE_OVERLAP_PX = 36;
// Auto-repeat fires about 30 times a second, so a held chord moves a few pages a second.
const HELD_STEPS_PER_PAGE = 10;
const SCROLLABLE_OVERFLOW = new Set(["auto", "scroll", "overlay"]);

type ChordEvent = Pick<
  KeyboardEvent,
  "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "isComposing"
>;

/** Mod+Shift+J scrolls down and Mod+Shift+K up, matched on the physical key for any IME layout. */
export function scrollChordDirection(
  event: ChordEvent,
  isMac: boolean,
): ScrollChordDirection | null {
  if (event.isComposing || event.altKey || !event.shiftKey) return null;
  const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!mod) return null;
  if (event.code === "KeyJ") return "down";
  if (event.code === "KeyK") return "up";
  return null;
}

function isEditable(element: Element): boolean {
  return (
    (element as HTMLElement).isContentEditable === true ||
    element.localName === "textarea" ||
    element.localName === "input"
  );
}

function canScrollInDirection(element: Element, direction: ScrollChordDirection): boolean {
  const maxScrollTop = element.scrollHeight - element.clientHeight;
  return direction === "up" ? element.scrollTop > 1 : element.scrollTop < maxScrollTop - 1;
}

/**
 * The nearest ancestor that can still scroll in `direction`, like a wheel that chains out of a
 * nested scroller. Editors are skipped: their own scrolling is not the page the user means.
 */
export function findScrollTarget(
  start: Element | null,
  direction: ScrollChordDirection,
): HTMLElement | null {
  for (let element = start; element !== null; element = element.parentElement) {
    if (isEditable(element)) continue;
    const view = element.ownerDocument.defaultView;
    if (!view) return null;
    if (!SCROLLABLE_OVERFLOW.has(view.getComputedStyle(element).overflowY)) continue;
    if (canScrollInDirection(element, direction)) return element as HTMLElement;
  }
  return null;
}

/** A chat timeline whose `page` is one tap of PageUp/PageDown, which also releases follow. */
export interface TimelineScrollChordTarget {
  readonly scrollNode: HTMLElement;
  readonly page: (key: PageKey) => unknown;
}

interface ViewState {
  installs: number;
  readonly timelines: Set<TimelineScrollChordTarget>;
  lastPointerDown: WeakRef<Element> | null;
  readonly dispose: () => void;
}

const viewStates = new WeakMap<Window, ViewState>();

function isVisible(element: HTMLElement): boolean {
  return element.isConnected && element.getClientRects().length > 0;
}

// Clicking text leaves focus on body, so the last pointer-down says which pane the user is in.
function resolveStart(doc: Document, event: KeyboardEvent, state: ViewState): Element | null {
  const { target } = event;
  if (isElementOfAnyWindow(target) && target !== doc.body && target !== doc.documentElement) {
    return target;
  }
  const pointed = state.lastPointerDown?.deref();
  return pointed?.isConnected ? pointed : null;
}

function pickTimeline(state: ViewState, start: Element | null): TimelineScrollChordTarget | null {
  const sideChat = start !== null && isInSideChatPane(start);
  let picked: TimelineScrollChordTarget | null = null;
  for (const timeline of state.timelines) {
    if (isVisible(timeline.scrollNode) && isInSideChatPane(timeline.scrollNode) === sideChat) {
      picked = timeline;
    }
  }
  return picked;
}

function scrollByPage(
  view: Window,
  element: HTMLElement,
  direction: ScrollChordDirection,
  repeat: boolean,
) {
  const page = Math.max(element.clientHeight / 2, element.clientHeight - PAGE_OVERLAP_PX);
  const reduced = view.matchMedia("(prefers-reduced-motion: reduce)").matches;
  element.scrollBy({
    top: (direction === "down" ? 1 : -1) * (repeat ? page / HELD_STEPS_PER_PAGE : page),
    behavior: repeat || reduced ? "auto" : "smooth",
  });
}

function handleKeyDown(view: Window, state: ViewState, event: KeyboardEvent) {
  const direction = scrollChordDirection(event, isMacPlatform(view.navigator.platform));
  if (direction === null || event.defaultPrevented) return;
  const doc = view.document;
  if (isTerminalFocused(doc) || doc.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR)) return;

  const start = resolveStart(doc, event, state);
  const target = findScrollTarget(start, direction);
  const timeline =
    target === null
      ? pickTimeline(state, start)
      : ([...state.timelines].find((candidate) => candidate.scrollNode === target) ?? null);
  if (timeline === null && target === null) return;

  event.preventDefault();
  event.stopPropagation();
  // A held chord scrolls on each auto-repeat keydown, never through the timeline's own hold
  // mode: macOS sends no key up while Cmd is down, so that mode would never stop.
  if (timeline && !event.repeat) timeline.page(direction === "down" ? "PageDown" : "PageUp");
  else if (timeline) scrollByPage(view, timeline.scrollNode, direction, true);
  else if (target) scrollByPage(view, target, direction, event.repeat);
}

function createViewState(view: Window): ViewState {
  const timelines = new Set<TimelineScrollChordTarget>();
  const state: ViewState = {
    installs: 0,
    timelines,
    lastPointerDown: null,
    dispose: () => {
      view.removeEventListener("pointerdown", onPointerDown, true);
      view.removeEventListener("keydown", onKeyDown, true);
    },
  };
  function onPointerDown(event: PointerEvent) {
    if (isElementOfAnyWindow(event.target)) state.lastPointerDown = new WeakRef(event.target);
  }
  function onKeyDown(event: KeyboardEvent) {
    handleKeyDown(view, state, event);
  }
  view.addEventListener("pointerdown", onPointerDown, true);
  view.addEventListener("keydown", onKeyDown, true);
  return state;
}

/** Listens for the scroll chords in `view`; timelines registered there also use it. */
export function installScrollChords(view: Window = window): () => void {
  const state = viewStates.get(view) ?? createViewState(view);
  viewStates.set(view, state);
  state.installs += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    state.installs -= 1;
    if (state.installs > 0) return;
    state.dispose();
    viewStates.delete(view);
  };
}

export function registerTimelineScrollChords(timeline: TimelineScrollChordTarget): () => void {
  const view = timeline.scrollNode.ownerDocument.defaultView ?? window;
  const release = installScrollChords(view);
  const state = viewStates.get(view);
  state?.timelines.add(timeline);
  return () => {
    state?.timelines.delete(timeline);
    release();
  };
}
