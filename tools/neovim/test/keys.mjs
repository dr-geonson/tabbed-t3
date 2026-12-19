import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import { nvimKey, textChange } from "../../../apps/web/src/components/files/neovim/keys.ts";

/** Build the minimal keyboard-event shape consumed by nvimKey. */
function ev(key, overrides = {}) {
  return {
    key,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    shiftKey: false,
    isComposing: false,
    keyCode: 0,
    ...overrides,
  };
}

NodeTest.test("nvimKey: normal/visual/command-line printable keys use nvim_input notation", () => {
  NodeAssert.equal(nvimKey(ev("j"), false), "j");
  NodeAssert.equal(nvimKey(ev("A", { shiftKey: true }), false), "A");
  NodeAssert.equal(nvimKey(ev("1"), false), "1");
  NodeAssert.equal(nvimKey(ev("!", { shiftKey: true }), false), "!");
  NodeAssert.equal(nvimKey(ev(" "), false), " ");
  NodeAssert.equal(nvimKey(ev("é"), false), "é");
  NodeAssert.equal(nvimKey(ev("😀"), false), "😀");
});

NodeTest.test('nvimKey: Escape and "<" are translated to safe notation', () => {
  for (const insert of [false, true]) {
    NodeAssert.equal(nvimKey(ev("Escape"), insert), "<Esc>");
    NodeAssert.equal(nvimKey(ev("Esc"), insert), "<Esc>");
  }
  NodeAssert.equal(nvimKey(ev("<"), false), "<lt>");
  NodeAssert.equal(nvimKey(ev("<", { shiftKey: true }), false), "<lt>");
  NodeAssert.equal(nvimKey(ev("<", { keyCode: 188 }), false), "<lt>");
});

NodeTest.test("nvimKey: named special keys and arrows", () => {
  const cases = [
    ["Enter", "<CR>"],
    ["Backspace", "<BS>"],
    ["Tab", "<Tab>"],
    ["Delete", "<Del>"],
    ["Insert", "<Insert>"],
    ["Home", "<Home>"],
    ["End", "<End>"],
    ["PageUp", "<PageUp>"],
    ["PageDown", "<PageDown>"],
    ["ArrowLeft", "<Left>"],
    ["ArrowRight", "<Right>"],
    ["ArrowUp", "<Up>"],
    ["ArrowDown", "<Down>"],
  ];
  for (const [key, expected] of cases) {
    NodeAssert.equal(nvimKey(ev(key), false), expected, key);
  }
});

NodeTest.test("nvimKey: Shift and Ctrl modify named special keys", () => {
  NodeAssert.equal(nvimKey(ev("Tab", { shiftKey: true }), false), "<S-Tab>");
  NodeAssert.equal(nvimKey(ev("Enter", { shiftKey: true }), false), "<S-CR>");
  NodeAssert.equal(nvimKey(ev("ArrowLeft", { shiftKey: true }), false), "<S-Left>");
  NodeAssert.equal(nvimKey(ev("ArrowDown", { shiftKey: true }), false), "<S-Down>");
  NodeAssert.equal(nvimKey(ev("Home", { ctrlKey: true }), false), "<C-Home>");
  NodeAssert.equal(nvimKey(ev("ArrowLeft", { ctrlKey: true }), false), "<C-Left>");
  NodeAssert.equal(
    nvimKey(ev("ArrowRight", { ctrlKey: true, shiftKey: true }), false),
    "<C-S-Right>",
  );
});

NodeTest.test("nvimKey: function keys F1-F24 are named special keys", () => {
  NodeAssert.equal(nvimKey(ev("F1"), false), "<F1>");
  NodeAssert.equal(nvimKey(ev("F12"), false), "<F12>");
  NodeAssert.equal(nvimKey(ev("F24"), false), "<F24>");
  NodeAssert.equal(nvimKey(ev("F5", { ctrlKey: true, shiftKey: true }), false), "<C-S-F5>");
  NodeAssert.equal(nvimKey(ev("F25"), false), null);
  NodeAssert.equal(nvimKey(ev("F0"), false), null);
});

NodeTest.test("nvimKey: Ctrl chords map to <C-...> notation", () => {
  NodeAssert.equal(nvimKey(ev("a", { ctrlKey: true }), false), "<C-A>");
  NodeAssert.equal(nvimKey(ev("c", { ctrlKey: true }), false), "<C-C>");
  NodeAssert.equal(nvimKey(ev("z", { ctrlKey: true }), false), "<C-Z>");
  NodeAssert.equal(nvimKey(ev("A", { ctrlKey: true, shiftKey: true }), false), "<C-S-A>");
  NodeAssert.equal(nvimKey(ev(" ", { ctrlKey: true }), false), "<C-Space>");
  NodeAssert.equal(nvimKey(ev(" ", { ctrlKey: true, shiftKey: true }), false), "<C-S-Space>");
  NodeAssert.equal(nvimKey(ev("]", { ctrlKey: true }), false), "<C-]>");
  NodeAssert.equal(nvimKey(ev("\\", { ctrlKey: true }), false), "<C-Bslash>");
  NodeAssert.equal(nvimKey(ev("^", { ctrlKey: true }), false), "<C-^>");
  NodeAssert.equal(nvimKey(ev("_", { ctrlKey: true }), false), "<C-_>");
  NodeAssert.equal(nvimKey(ev("@", { ctrlKey: true }), false), "<C-@>");
});

NodeTest.test("nvimKey: Ctrl-[ is Escape and Ctrl-C is handled in every mode", () => {
  for (const insert of [false, true]) {
    NodeAssert.equal(nvimKey(ev("[", { ctrlKey: true }), insert), "<Esc>");
    NodeAssert.equal(nvimKey(ev("c", { ctrlKey: true }), insert), "<C-C>");
    NodeAssert.equal(nvimKey(ev("A", { ctrlKey: true, shiftKey: true }), insert), "<C-S-A>");
    NodeAssert.equal(nvimKey(ev("[", { ctrlKey: true, isComposing: true }), insert), null);
  }
});

NodeTest.test(
  "nvimKey: Insert mode leaves ordinary typing and editor-native keys to the browser",
  () => {
    for (const key of ["a", "A", "Z", "1", "!", "<", ">", " ", "é", "😀"]) {
      NodeAssert.equal(nvimKey(ev(key), true), null, `typing ${key}`);
    }
    for (const overrides of [{}, { shiftKey: true }]) {
      for (const key of [
        "Backspace",
        "Enter",
        "Tab",
        "ArrowLeft",
        "ArrowRight",
        "ArrowUp",
        "ArrowDown",
      ]) {
        NodeAssert.equal(
          nvimKey(ev(key, overrides), true),
          null,
          `${key} ${JSON.stringify(overrides)}`,
        );
      }
    }
    NodeAssert.equal(nvimKey(ev("Tab", { ctrlKey: true }), true), null);
  },
);

NodeTest.test(
  "nvimKey: Insert mode still sends Escape, Ctrl chords, and non-native specials to Nvim",
  () => {
    NodeAssert.equal(nvimKey(ev("Escape"), true), "<Esc>");
    NodeAssert.equal(nvimKey(ev("[", { ctrlKey: true }), true), "<Esc>");
    NodeAssert.equal(nvimKey(ev("c", { ctrlKey: true }), true), "<C-C>");
    NodeAssert.equal(nvimKey(ev("w", { ctrlKey: true }), true), "<C-W>");
    NodeAssert.equal(nvimKey(ev("Delete"), true), "<Del>");
    NodeAssert.equal(nvimKey(ev("Delete", { shiftKey: true }), true), "<S-Del>");
    NodeAssert.equal(nvimKey(ev("Home"), true), "<Home>");
    NodeAssert.equal(nvimKey(ev("End"), true), "<End>");
    NodeAssert.equal(nvimKey(ev("PageUp"), true), "<PageUp>");
    NodeAssert.equal(nvimKey(ev("PageDown"), true), "<PageDown>");
    NodeAssert.equal(nvimKey(ev("F1"), true), "<F1>");
    NodeAssert.equal(nvimKey(ev("F12", { shiftKey: true }), true), "<S-F12>");
  },
);

NodeTest.test("nvimKey: Cmd/Meta and Alt/Option shortcuts are bypassed", () => {
  for (const insert of [false, true]) {
    NodeAssert.equal(nvimKey(ev("c", { metaKey: true }), insert), null);
    NodeAssert.equal(nvimKey(ev("v", { metaKey: true }), insert), null);
    NodeAssert.equal(nvimKey(ev("[", { metaKey: true }), insert), null);
    NodeAssert.equal(nvimKey(ev("a", { metaKey: true, ctrlKey: true }), insert), null);
    NodeAssert.equal(nvimKey(ev("ArrowLeft", { metaKey: true }), insert), null);
    NodeAssert.equal(nvimKey(ev("Enter", { metaKey: true }), insert), null);
    NodeAssert.equal(nvimKey(ev("a", { altKey: true }), insert), null);
    NodeAssert.equal(nvimKey(ev("ArrowLeft", { altKey: true, shiftKey: true }), insert), null);
    NodeAssert.equal(nvimKey(ev("c", { altKey: true, ctrlKey: true }), insert), null);
    NodeAssert.equal(nvimKey(ev("Escape", { metaKey: true }), insert), null);
    NodeAssert.equal(
      nvimKey(ev("a", { metaKey: true, ctrlKey: true, shiftKey: true }), insert),
      null,
    );
  }
});

NodeTest.test(
  "nvimKey: IME composition, dead/process keys, and modifier-only presses are bypassed",
  () => {
    for (const insert of [false, true]) {
      NodeAssert.equal(nvimKey(ev("a", { isComposing: true }), insert), null);
      NodeAssert.equal(nvimKey(ev("Enter", { isComposing: true }), insert), null);
      NodeAssert.equal(nvimKey(ev("a", { keyCode: 229 }), insert), null);
      NodeAssert.equal(nvimKey(ev("Process", { keyCode: 229 }), insert), null);
      NodeAssert.equal(nvimKey(ev("Dead"), insert), null);
      NodeAssert.equal(nvimKey(ev("Process"), insert), null);
      NodeAssert.equal(nvimKey(ev("Unidentified"), insert), null);
      NodeAssert.equal(nvimKey(ev("Compose"), insert), null);
      NodeAssert.equal(nvimKey(ev(""), insert), null);
      for (const key of [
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
      ]) {
        NodeAssert.equal(nvimKey(ev(key), insert), null, key);
      }
      NodeAssert.equal(nvimKey(ev("Shift", { shiftKey: true }), insert), null);
      NodeAssert.equal(nvimKey(ev("Control", { ctrlKey: true }), insert), null);
    }
  },
);

NodeTest.test(
  "nvimKey: unhandled Ctrl combinations and unknown keys do not leak literal input",
  () => {
    NodeAssert.equal(nvimKey(ev(";", { ctrlKey: true }), false), null);
    NodeAssert.equal(nvimKey(ev(";", { ctrlKey: true }), true), null);
    NodeAssert.equal(nvimKey(ev("SomeUnknownKey"), false), null);
    NodeAssert.equal(nvimKey(ev("SomeUnknownKey"), true), null);
  },
);

NodeTest.test("textChange: equal normalized strings return null", () => {
  NodeAssert.equal(textChange("", ""), null);
  NodeAssert.equal(textChange("same", "same"), null);
  NodeAssert.equal(textChange("a\r\nb\rc", "a\nb\nc"), null);
  NodeAssert.equal(textChange("😀\r\n", "😀\n"), null);
});

NodeTest.test("textChange: minimal single-line insertion, deletion, and replacement", () => {
  NodeAssert.deepEqual(textChange("hello", "hello world"), {
    start: { line: 0, character: 5 },
    end: { line: 0, character: 5 },
    text: " world",
    deleted: "",
  });
  NodeAssert.deepEqual(textChange("hello world", "hello"), {
    start: { line: 0, character: 5 },
    end: { line: 0, character: 11 },
    text: "",
    deleted: " world",
  });
  NodeAssert.deepEqual(textChange("abc", "axc"), {
    start: { line: 0, character: 1 },
    end: { line: 0, character: 2 },
    text: "x",
    deleted: "b",
  });
  NodeAssert.deepEqual(textChange("abcXdef", "abcYdef"), {
    start: { line: 0, character: 3 },
    end: { line: 0, character: 4 },
    text: "Y",
    deleted: "X",
  });
});

NodeTest.test("textChange: empty strings, prefix/suffix overlap, and full replacement", () => {
  NodeAssert.deepEqual(textChange("", "hello\nworld"), {
    start: { line: 0, character: 0 },
    end: { line: 0, character: 0 },
    text: "hello\nworld",
    deleted: "",
  });
  NodeAssert.deepEqual(textChange("hello\nworld", ""), {
    start: { line: 0, character: 0 },
    end: { line: 1, character: 5 },
    text: "",
    deleted: "hello\nworld",
  });
  NodeAssert.deepEqual(textChange("aaa", "aaaaa"), {
    start: { line: 0, character: 3 },
    end: { line: 0, character: 3 },
    text: "aa",
    deleted: "",
  });
  NodeAssert.deepEqual(textChange("aaaaa", "aaa"), {
    start: { line: 0, character: 3 },
    end: { line: 0, character: 5 },
    text: "",
    deleted: "aa",
  });
  NodeAssert.deepEqual(textChange("ab", "ba"), {
    start: { line: 0, character: 0 },
    end: { line: 0, character: 2 },
    text: "ba",
    deleted: "ab",
  });
});

NodeTest.test("textChange: multi-line positions are zero-based and use exclusive end", () => {
  NodeAssert.deepEqual(textChange("one\ntwo\nthree", "one\nTWO\nthree"), {
    start: { line: 1, character: 0 },
    end: { line: 1, character: 3 },
    text: "TWO",
    deleted: "two",
  });
  NodeAssert.deepEqual(textChange("one\ntwo\nthree", "one\ninserted\ntwo\nthree"), {
    start: { line: 1, character: 0 },
    end: { line: 1, character: 0 },
    text: "inserted\n",
    deleted: "",
  });
  NodeAssert.deepEqual(textChange("one\ntwo\nthree", "one\n\nthree"), {
    start: { line: 1, character: 0 },
    end: { line: 1, character: 3 },
    text: "",
    deleted: "two",
  });
  NodeAssert.deepEqual(textChange("a\nb", "a\n\nb"), {
    start: { line: 1, character: 0 },
    end: { line: 1, character: 0 },
    text: "\n",
    deleted: "",
  });
  NodeAssert.deepEqual(textChange("a\n", "a\nb"), {
    start: { line: 1, character: 0 },
    end: { line: 1, character: 0 },
    text: "b",
    deleted: "",
  });
  NodeAssert.deepEqual(textChange("a\nb", "a\n"), {
    start: { line: 1, character: 0 },
    end: { line: 1, character: 1 },
    text: "",
    deleted: "b",
  });
});

NodeTest.test("textChange: CRLF and CR inputs are normalized to LF before diffing", () => {
  NodeAssert.deepEqual(textChange("one\r\ntwo\rthree", "one\nTWO\nthree"), {
    start: { line: 1, character: 0 },
    end: { line: 1, character: 3 },
    text: "TWO",
    deleted: "two",
  });
  NodeAssert.deepEqual(textChange("a\r\nb", "a\r\nc"), {
    start: { line: 1, character: 0 },
    end: { line: 1, character: 1 },
    text: "c",
    deleted: "b",
  });
  NodeAssert.deepEqual(textChange("a", "a\r\nb"), {
    start: { line: 0, character: 1 },
    end: { line: 0, character: 1 },
    text: "\nb",
    deleted: "",
  });
  NodeAssert.deepEqual(textChange("a\r\nb\r\nc", "a\nb\nX\nc"), {
    start: { line: 2, character: 0 },
    end: { line: 2, character: 0 },
    text: "X\n",
    deleted: "",
  });
});

NodeTest.test("textChange: characters are UTF-16 code units and emoji count as two", () => {
  NodeAssert.deepEqual(textChange("a😀b", "a😀c"), {
    start: { line: 0, character: 3 },
    end: { line: 0, character: 4 },
    text: "c",
    deleted: "b",
  });
  NodeAssert.deepEqual(textChange("😀a\nb", "😀b\nb"), {
    start: { line: 0, character: 2 },
    end: { line: 0, character: 3 },
    text: "b",
    deleted: "a",
  });
  NodeAssert.deepEqual(textChange("a\n😀", "a\n😀!"), {
    start: { line: 1, character: 2 },
    end: { line: 1, character: 2 },
    text: "!",
    deleted: "",
  });
});

NodeTest.test("textChange: surrogate pairs are never split for replacements", () => {
  // Same high surrogate, different low surrogate: replace both code units.
  NodeAssert.deepEqual(textChange("😀a", "😁a"), {
    start: { line: 0, character: 0 },
    end: { line: 0, character: 2 },
    text: "😁",
    deleted: "😀",
  });
  NodeAssert.deepEqual(textChange("x😀", "x😁"), {
    start: { line: 0, character: 1 },
    end: { line: 0, character: 3 },
    text: "😁",
    deleted: "😀",
  });
  // ZWJ sequences share a suffix, but only complete code points are kept there.
  NodeAssert.deepEqual(textChange("👩‍💻x", "👨‍💻x"), {
    start: { line: 0, character: 0 },
    end: { line: 0, character: 2 },
    text: "👨",
    deleted: "👩",
  });
  // Lone surrogates are replaced as whole code points rather than merged.
  NodeAssert.deepEqual(textChange("\ud83dx", "😀x"), {
    start: { line: 0, character: 0 },
    end: { line: 0, character: 1 },
    text: "😀",
    deleted: "\ud83d",
  });
  NodeAssert.deepEqual(textChange("😀", "x\ude00"), {
    start: { line: 0, character: 0 },
    end: { line: 0, character: 2 },
    text: "x\ude00",
    deleted: "😀",
  });
});

NodeTest.test(
  "textChange: normalized before[:start] + text + before[end:] equals normalized after",
  () => {
    const pairs = [
      ["", "abc"],
      ["abc", ""],
      ["hello", "hello world"],
      ["hello world", "hello"],
      ["a\nb\nc", "a\nX\nb\nc"],
      ["a\r\nb\rc", "a\nb\nc!"],
      ["a😀b", "a😁b"],
      ["👩‍💻 code", "👨‍💻 code"],
      ["line\n😀x\nend", "line\n😀y\nend\nmore"],
      ["\ud83dx", "😀x"],
      ["aaa", "aaaaa"],
      ["aaaaa", "aaa"],
    ];
    for (const [before, after] of pairs) {
      const a = before.replace(/\r\n?/g, "\n");
      const b = after.replace(/\r\n?/g, "\n");
      const change = textChange(before, after);
      if (change === null) {
        NodeAssert.equal(a, b);
        continue;
      }
      const lines = a.split("\n");
      const offset = (position) =>
        lines.slice(0, position.line).reduce((sum, line) => sum + line.length + 1, 0) +
        position.character;
      const start = offset(change.start);
      const end = offset(change.end);
      NodeAssert.equal(a.slice(start, end), change.deleted, `${JSON.stringify(before)} deleted`);
      NodeAssert.equal(
        a.slice(0, start) + change.text + a.slice(end),
        b,
        `${JSON.stringify(before)} -> ${JSON.stringify(after)}`,
      );
      NodeAssert.ok(!change.text.includes("\r") && !change.deleted.includes("\r"));
      if (change.start.line === change.end.line) {
        NodeAssert.ok(change.start.character <= change.end.character);
      } else {
        NodeAssert.ok(change.start.line < change.end.line);
      }
    }
  },
);
