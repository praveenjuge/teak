import { createFileRoute } from "@tanstack/react-router";
import { IntegrationsSettings } from "@/components/settings/IntegrationsSettings";
import { SettingsError } from "@/components/settings/SettingsError";
import { EffectView } from "@/components/ui/EffectView";
import { loadPageQueries } from "@/lib/pageQueries";
import { titleHead } from "@/lib/pageTitle";

export const Route = createFileRoute("/_app/settings/integrations")({
  loader: loadPageQueries,
  head: titleHead((t) =>
    t("settings.header.subpageTitle", { page: t("settings.nav.integrations") })
  ),
  errorComponent: SettingsError,
  component: IntegrationsPage,
});

function IntegrationsPage() {
  return <EffectView component={IntegrationsSettings} props={{}} />;
}
