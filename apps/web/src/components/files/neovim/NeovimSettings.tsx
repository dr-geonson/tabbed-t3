import { T } from "gt-react";
import { Switch } from "~/components/ui/switch";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { useSearchableSetting } from "~/components/settings/settingsSearch";
import { useNeovimAutoConnect, useNeovimSneakHighlights } from "./preferences";

export function NeovimSettings() {
  const setting = useSearchableSetting();
  const [auto, setAuto] = useNeovimAutoConnect();
  const [highlight, setHighlight] = useNeovimSneakHighlights();
  const connect = setting("neovim-auto-connect");
  const sneak = setting("neovim-sneak-highlights");
  return (
    <SettingsSection id="neovim" title={<T>Neovim</T>}>
      <SettingsRow
        {...connect}
        devicePreference
        description={<T>Connect to the local bridge when you open an editable file.</T>}
        control={<Switch checked={auto} onCheckedChange={setAuto} aria-label={connect.title} />}
      />
      <SettingsRow
        {...sneak}
        devicePreference
        description={<T>Show jump targets as you type after pressing s or S with vim-sneak.</T>}
        control={
          <Switch checked={highlight} onCheckedChange={setHighlight} aria-label={sneak.title} />
        }
      />
    </SettingsSection>
  );
}
