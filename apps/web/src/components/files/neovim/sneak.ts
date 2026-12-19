export interface SneakTarget {
  line: number;
  start: number;
  finish: number;
  current: boolean;
}

const candidate = "t3-neovim-sneak";
const destination = "t3-neovim-landed";
export const SNEAK_CSS = `
  ::highlight(${candidate}) {
    color: var(--foreground);
    background-color: color-mix(in srgb, var(--warning) 44%, var(--background));
  }
  ::highlight(${destination}) {
    color: var(--primary-foreground);
    background-color: var(--primary);
  }
`;

// Rows can be recycled or split into several syntax tokens. Paint ranges on the
// actual text nodes so cursor movement, selection and the undo history stay intact.
export function createSneakHighlights(root: HTMLElement) {
  const doc = root.ownerDocument;
  const view = doc.defaultView!;
  const registry = view.CSS.highlights;
  let observer: MutationObserver | undefined;
  let frame: number | undefined;
  let targets: SneakTarget[] = [];
  let enabled = true;

  function clear() {
    if (frame !== undefined) view.cancelAnimationFrame(frame);
    frame = undefined;
    if (!observer) return;
    observer.disconnect();
    observer = undefined;
    registry.delete(candidate);
    registry.delete(destination);
  }

  function show(next?: SneakTarget[]) {
    targets = next ?? [];
    clear();
    if (!enabled || !targets.length || !registry || !view.Highlight) return;
    const shadow = root.querySelector("diffs-container")?.shadowRoot;
    if (!shadow) return;

    const byLine = new Map<number, SneakTarget[]>();
    for (const target of targets) {
      const line = target.line + 1;
      const row = byLine.get(line) ?? [];
      row.push(target);
      byLine.set(line, row);
    }

    for (const row of byLine.values()) row.sort((a, b) => a.start - b.start);
    const hints = new view.Highlight();
    const landed = new view.Highlight();
    registry.set(candidate, hints);
    registry.set(destination, landed);
    const paint = () => {
      frame = undefined;
      hints.clear();
      landed.clear();
      for (const row of shadow.querySelectorAll<HTMLElement>("[data-content] [data-line]")) {
        const hits = byLine.get(Number(row.dataset.line));
        if (!hits) continue;
        const walk = doc.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        let offset = 0;
        let first = 0;
        for (let text = walk.nextNode(); text; text = walk.nextNode()) {
          const end = offset + (text.nodeValue?.length ?? 0);
          while (first < hits.length && hits[first]!.finish <= offset) first++;
          if (first === hits.length) break;
          if (end === offset) continue;
          for (let i = first; i < hits.length; ++i) {
            const hit = hits[i]!;
            if (hit.start >= end) break;
            const range = doc.createRange();
            range.setStart(text, Math.max(hit.start - offset, 0));
            range.setEnd(text, Math.min(hit.finish, end) - offset);
            (hit.current ? landed : hints).add(range);
          }
          offset = end;
        }
      }
    };
    observer = new view.MutationObserver(() => {
      frame ??= view.requestAnimationFrame(paint);
    });
    observer.observe(shadow, { childList: true, subtree: true, characterData: true });
    paint();
  }

  return {
    show,
    clear,
    setEnabled(value: boolean) {
      enabled = value;
      show(targets);
    },
  };
}
