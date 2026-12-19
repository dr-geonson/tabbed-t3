import { surfaceShortcutKey } from "./surfaceShortcutKey";

export type MenuArrowDirection = "ArrowDown" | "ArrowUp";

/** Maps Cmd+N / Cmd+P (including non-Latin IME layouts) to next/previous menu navigation. */
export function cmdMenuNavigationArrow(
  event: Pick<
    KeyboardEvent,
    "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "isComposing" | "keyCode"
  > &
    Partial<Pick<KeyboardEvent, "getModifierState">>,
): MenuArrowDirection | null {
  if (
    !event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey ||
    event.isComposing ||
    event.keyCode === 229
  ) {
    return null;
  }
  const key = surfaceShortcutKey(event);
  if (key === "n") return "ArrowDown";
  if (key === "p") return "ArrowUp";
  return null;
}

export function dispatchSyntheticArrowKey(
  target: EventTarget,
  arrowKey: MenuArrowDirection,
  view?: Window | null,
): void {
  const KeyboardEventCtor =
    (view as (Window & typeof globalThis) | null | undefined)?.KeyboardEvent ?? KeyboardEvent;
  target.dispatchEvent(
    new KeyboardEventCtor("keydown", {
      key: arrowKey,
      code: arrowKey,
      bubbles: true,
      cancelable: true,
    }),
  );
}
