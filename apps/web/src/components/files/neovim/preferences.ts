import * as Schema from "effect/Schema";
import { useLocalStorage } from "~/hooks/useLocalStorage";

export function useNeovimAutoConnect() {
  return useLocalStorage("t3code.neovim.autoConnect", true, Schema.Boolean);
}

export function useNeovimSneakHighlights() {
  return useLocalStorage("t3code.neovim.sneakHighlights", true, Schema.Boolean);
}
