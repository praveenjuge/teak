import { createFileRoute } from "@tanstack/react-router";
import { SettingsError } from "@/components/settings/SettingsError";
import { titleHead } from "@/lib/pageTitle";
import { prewarmPageLoader } from "@/lib/routePrefetch";
import { AppearancePage } from "@/screens/SettingsScreen";

export const Route = createFileRoute("/_app/settings/appearance")({
  loader: prewarmPageLoader,
  head: titleHead((t) =>
    t("settings.header.subpageTitle", { page: t("settings.nav.appearance") })
  ),
  errorComponent: SettingsError,
  component: AppearancePage,
});
