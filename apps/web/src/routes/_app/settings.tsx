import { createFileRoute, Outlet } from "@tanstack/react-router";
import { SettingsHeader } from "@/components/settings/SettingsHeader";
import { SettingsNav } from "@/components/settings/SettingsNav";
import { SettingsShell } from "@/components/settings/SettingsShell";
import { EffectView } from "@/components/ui/EffectView";

export const Route = createFileRoute("/_app/settings")({
  component: SettingsLayout,
});

function SettingsLayout() {
  return (
    <SettingsShell
      header={<SettingsHeader />}
      nav={<EffectView component={SettingsNav} props={{}} />}
    >
      <Outlet />
    </SettingsShell>
  );
}
