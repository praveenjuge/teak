import { createFileRoute } from "@tanstack/react-router";
import { PlanSettings } from "@/components/settings/PlanSettings";
import { SettingsError } from "@/components/settings/SettingsError";
import { EffectView } from "@/components/ui/EffectView";
import { loadPageQueries } from "@/lib/pageQueries";
import { titleHead } from "@/lib/pageTitle";

export const Route = createFileRoute("/_app/settings/plan")({
  loader: loadPageQueries,
  head: titleHead((t) =>
    t("settings.header.subpageTitle", { page: t("settings.nav.plan") })
  ),
  errorComponent: SettingsError,
  component: PlanPage,
});

function PlanPage() {
  return <EffectView component={PlanSettings} props={{}} />;
}
