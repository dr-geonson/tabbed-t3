export type WorkspaceTabPickerKeyAction = "next" | "previous" | "select" | "close";

export interface WorkspaceTabPickerKeyEvent {
  readonly key: string;
  readonly code: string;
  readonly keyCode?: number;
  readonly isComposing?: boolean;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

/**
 * Picker search-box key to action, or null. N/P/T match the physical key (`code`): under a
 * Korean input source `key` is a jamo. Enter is ignored during IME composition (it commits text).
 */
export function workspaceTabPickerKeyAction(
  event: WorkspaceTabPickerKeyEvent,
): WorkspaceTabPickerKeyAction | null {
  if (event.isComposing || event.keyCode === 229) return null;
  if (event.altKey || event.shiftKey) return null;
  const mod = event.metaKey || event.ctrlKey;
  if (!mod) {
    if (event.key === "ArrowDown") return "next";
    if (event.key === "ArrowUp") return "previous";
    if (event.key === "Enter") return "select";
    return null;
  }
  if (event.metaKey && event.ctrlKey) return null;
  if (event.code === "KeyN") return "next";
  if (event.code === "KeyP") return "previous";
  if (event.code === "KeyT") return "close";
  return null;
}

/** Index after moving `delta` rows from `current`, wrapping at both ends. -1 when there are no rows. */
export function moveWorkspaceTabPickerIndex(
  current: number,
  delta: 1 | -1,
  length: number,
): number {
  if (length <= 0) return -1;
  const start = current < 0 || current >= length ? (delta === 1 ? -1 : 0) : current;
  return (start + delta + length) % length;
}
