import { createFileRoute, Outlet } from "@tanstack/react-router";
import { SettingsHeader, SettingsNav } from "@/components/settings/SettingsNav";
import {
  settingsAside,
  settingsColumns,
  settingsContent,
  settingsSticky,
} from "@/components/settings/settingsLayout";
import { EffectView } from "@/components/ui/EffectView";

export const Route = createFileRoute("/_app/settings")({
  component: SettingsLayout,
});

function SettingsLayout() {
  return (
    <>
      <EffectView component={SettingsHeader} props={{}} />
      <div className={settingsColumns}>
        <aside className={settingsAside}>
          <div className={settingsSticky}>
            <EffectView component={SettingsNav} props={{}} />
          </div>
        </aside>
        <div className={settingsContent} data-slot="settings-content">
          <Outlet />
        </div>
      </div>
    </>
  );
}
