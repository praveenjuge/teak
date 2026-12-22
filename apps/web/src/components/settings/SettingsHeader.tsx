import { PageHeader } from "@/components/app-shell/PageHeader";
import { SidebarToggle } from "@/components/sidebar";
import { EffectView } from "../ui/EffectView";
import { SettingsTitle } from "./SettingsNav";

export function SettingsHeader() {
  return (
    <PageHeader
      leading={<SidebarToggle className="-ml-2" />}
      title={<EffectView component={SettingsTitle} props={{}} />}
    />
  );
}
