import { createFileRoute } from "@tanstack/react-router";
import { SecuritySettings } from "@/components/settings/SecuritySettings";
import { SettingsError } from "@/components/settings/SettingsError";
import { EffectView } from "@/components/ui/EffectView";
import { loadPageQueries } from "@/lib/pageQueries";
import { titleHead } from "@/lib/pageTitle";

export const Route = createFileRoute("/_app/settings/security")({
  loader: loadPageQueries,
  head: titleHead((t) =>
    t("settings.header.subpageTitle", { page: t("settings.nav.security") })
  ),
  errorComponent: SettingsError,
  component: SecurityPage,
});

function SecurityPage() {
  return <EffectView component={SecuritySettings} props={{}} />;
}
