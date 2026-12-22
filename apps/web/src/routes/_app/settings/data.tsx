import { createFileRoute } from "@tanstack/react-router";
import { DataSettings } from "@/components/settings/DataSettings";
import { SettingsError } from "@/components/settings/SettingsError";
import { EffectView } from "@/components/ui/EffectView";
import { loadPageQueries } from "@/lib/pageQueries";
import { titleHead } from "@/lib/pageTitle";

export const Route = createFileRoute("/_app/settings/data")({
  loader: loadPageQueries,
  head: titleHead((t) =>
    t("settings.header.subpageTitle", { page: t("settings.nav.data") })
  ),
  errorComponent: SettingsError,
  component: DataPage,
});

function DataPage() {
  return <EffectView component={DataSettings} props={{}} />;
}
