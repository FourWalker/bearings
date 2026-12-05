import { useGT } from "gt-react";

import { usePinCatch } from "../board/BoardPinBar";
import { useSearchableSetting } from "../settings/settingsSearch";
import { SettingsRow } from "../settings/settingsLayout";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { useStatusWidgetSettings } from "./DesktopWidgetHost";

/** Project Board fork: the status widget's rows in General settings, in the desktop app only. */
export function StatusWidgetSettingRows() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const [settings, setSettings] = useStatusWidgetSettings();
  const [catching, setCatching] = usePinCatch();
  return (
    <>
      <SettingsRow
        {...setting("desktop-status-widget")}
        description={gt(
          "A small window that stays on top of every app: chats that need you, are working or are blocked, and each board's pinned item.",
        )}
        devicePreference
        control={
          <Switch
            checked={settings.enabled}
            onCheckedChange={(checked) =>
              setSettings((previous) => ({ ...previous, enabled: Boolean(checked) }))
            }
            aria-label={gt("Status widget")}
          />
        }
      />
      {settings.enabled ? (
        <>
          <SettingsRow
            title={gt("Hide when all is quiet")}
            description={gt("It comes back when a chat starts or a pinned item needs you.")}
            devicePreference
            control={
              <Switch
                checked={settings.hideWhenQuiet}
                onCheckedChange={(checked) =>
                  setSettings((previous) => ({ ...previous, hideWhenQuiet: Boolean(checked) }))
                }
                aria-label={gt("Hide when all is quiet")}
              />
            }
          />
          <SettingsRow
            title={gt("Catch my eye when it needs me")}
            description={gt(
              "The widget flashes until you click it. Shared with the board's Pin bar.",
            )}
            devicePreference
            control={
              <ToggleGroup
                aria-label={gt("Catch my eye when it needs me")}
                value={[catching]}
                onValueChange={(next) => {
                  const value = next[0];
                  if (value === "off" || value === "theme" || value === "tack") setCatching(value);
                }}
              >
                <Toggle value="off">{gt("Off")}</Toggle>
                <Toggle value="theme">{gt("By theme")}</Toggle>
                <Toggle value="tack">{gt("By Tack")}</Toggle>
              </ToggleGroup>
            }
          />
        </>
      ) : null}
    </>
  );
}
