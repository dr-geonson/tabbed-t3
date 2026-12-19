/**
 * Pure key and text-diff helpers for the browser editor bridge.
 *
 * `nvimKey` translates one DOM keyboard event into `nvim_input` notation.
 * Returning `null` means "leave this event to the native editor/browser".
 */

type KeyEvent = Pick<
  KeyboardEvent,
  "key" | "ctrlKey" | "altKey" | "metaKey" | "shiftKey" | "isComposing" | "keyCode"
>;

export interface TextPosition {
  line: number;
  character: number;
}

export interface TextChange {
  start: TextPosition;
  end: TextPosition;
  text: string;
  deleted: string;
}

/** Modifier-only keys plus keys whose character is resolved by composition/IME. */
const IGNORED_KEYS = new Set<string>([
  "Shift",
  "Control",
  "Alt",
  "AltGraph",
  "Meta",
  "OS",
  "Super",
  "Hyper",
  "Fn",
  "FnLock",
  "CapsLock",
  "NumLock",
  "ScrollLock",
  "Symbol",
  "SymbolLock",
  "Dead",
  "Process",
  "Unidentified",
  "Compose",
]);

/** Named keys accepted by Neovim's `nvim_input` key notation. */
const NAMED_KEYS: Readonly<Record<string, string>> = {
  Enter: "CR",
  Backspace: "BS",
  Tab: "Tab",
  Delete: "Del",
  Insert: "Insert",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  ArrowUp: "Up",
  ArrowDown: "Down",
};

/** Unmodified keys the native editor should handle while in Insert mode. */
const NATIVE_INSERT_KEYS = new Set<string>([
  "Backspace",
  "Enter",
  "Tab",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
]);

function withModifiers(name: string, ctrl: boolean, shift: boolean): string {
  return `<${ctrl ? "C-" : ""}${shift ? "S-" : ""}${name}>`;
}

/** Translate a Ctrl chord to its key name, or `null` when it is not handled. */
function ctrlChordName(key: string): string | null {
  if (/^[a-zA-Z]$/.test(key)) return key.toUpperCase();
  if (key === " ") return "Space";
  switch (key) {
    case "]":
      return "]";
    case "\\":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- literal Neovim key notation
      return "Bslash";
    case "^":
      return "^";
    case "_":
      return "_";
    case "@":
      return "@";
    default:
      return null;
  }
}

/** Leave Insert typing, IME and system shortcuts to the host. */
export function nvimKey(event: KeyEvent, insert: boolean): string | null {
  if (event.isComposing || event.keyCode === 229) return null;
  if (event.metaKey || event.altKey) return null;

  const key = event.key === "Spacebar" ? " " : event.key;
  if (!key || IGNORED_KEYS.has(key)) return null;

  // Escape always reaches Nvim, including from Insert mode.
  if (key === "Escape" || key === "Esc") return "<Esc>";

  if (event.ctrlKey) {
    // Ctrl-[ is the terminal encoding of Escape and must not become "<C-[>".
    if (key === "[") return "<Esc>";
    const ctrlName = ctrlChordName(key);
    if (ctrlName !== null) return withModifiers(ctrlName, true, event.shiftKey);
  }

  // Let the native editor own ordinary Insert-mode input.
  if (insert) {
    if (NATIVE_INSERT_KEYS.has(key)) return null;
    if (isSingleCodePoint(key)) return null;
  }

  const named = NAMED_KEYS[key];
  if (named !== undefined) {
    return withModifiers(named, event.ctrlKey, event.shiftKey);
  }

  const functionKey = /^F([1-9]|1[0-9]|2[0-4])$/.exec(key);
  if (functionKey !== null) {
    return withModifiers(`F${functionKey[1]}`, event.ctrlKey, event.shiftKey);
  }

  if (isSingleCodePoint(key) && !event.ctrlKey) {
    // Only "<" can be mistaken for key notation by nvim_input.
    return key === "<" ? "<lt>" : key;
  }

  return null;
}

function isSingleCodePoint(value: string): boolean {
  return value.length > 0 && Array.from(value).length === 1;
}

function normalizeLf(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}

function positionAt(text: string, offset: number): TextPosition {
  let line = 0;
  let lineStart = 0;
  for (let index = 0; index < offset; index++) {
    if (text.charCodeAt(index) === 10) {
      line++;
      lineStart = index + 1;
    }
  }
  return { line, character: offset - lineStart };
}

function isHighSurrogate(unit: number): boolean {
  return unit >= 0xd800 && unit <= 0xdbff;
}

function isLowSurrogate(unit: number): boolean {
  return unit >= 0xdc00 && unit <= 0xdfff;
}

/** Start offset of the code point ending at `end`, without crossing `min`. */
function previousCodePointStart(value: string, end: number, min: number): number {
  const last = end - 1;
  if (
    isLowSurrogate(value.charCodeAt(last)) &&
    last - 1 >= min &&
    isHighSurrogate(value.charCodeAt(last - 1))
  ) {
    return last - 1;
  }
  return last;
}

/** Use UTF-16 editor coordinates, but never split a Unicode code point. */
export function textChange(before: string, after: string): TextChange | null {
  const a = normalizeLf(before);
  const b = normalizeLf(after);
  if (a === b) return null;

  // Longest common prefix, advancing whole Unicode code points.
  let startA = 0;
  let startB = 0;
  while (startA < a.length && startB < b.length) {
    const codePointA = a.codePointAt(startA);
    const codePointB = b.codePointAt(startB);
    if (codePointA !== codePointB) break;
    const width = (codePointA as number) > 0xffff ? 2 : 1;
    startA += width;
    startB += width;
  }

  // Longest common suffix within the remaining middle, also by code point.
  let endA = a.length;
  let endB = b.length;
  while (endA > startA && endB > startB) {
    const previousA = previousCodePointStart(a, endA, startA);
    const previousB = previousCodePointStart(b, endB, startB);
    if (a.codePointAt(previousA) !== b.codePointAt(previousB)) break;
    endA = previousA;
    endB = previousB;
  }

  return {
    start: positionAt(a, startA),
    end: positionAt(a, endA),
    text: b.slice(startB, endB),
    deleted: a.slice(startA, endA),
  };
}
