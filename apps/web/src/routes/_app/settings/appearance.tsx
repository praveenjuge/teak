import { createFileRoute } from "@tanstack/react-router";
import { AppearanceSettings } from "@/components/settings/AppearanceSettings";
import { SettingsError } from "@/components/settings/SettingsError";
import { useSettings } from "@/components/settings/SettingsProvider";
import { loadPageQueries } from "@/lib/pageQueries";
import { titleHead } from "@/lib/pageTitle";

export const Route = createFileRoute("/_app/settings/appearance")({
  loader: loadPageQueries,
  head: titleHead((t) =>
    t("settings.header.subpageTitle", { page: t("settings.nav.appearance") })
  ),
  errorComponent: SettingsError,
  component: AppearancePage,
});

function AppearancePage() {
  const { language } = useSettings();
  return <AppearanceSettings language={language} />;
}
