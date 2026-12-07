import { createFileRoute } from "@tanstack/react-router";
import { SettingsError } from "@/components/settings/SettingsError";
import { loadPageQueries } from "@/lib/pageQueries";
import { titleHead } from "@/lib/pageTitle";
import { SecurityPage } from "@/screens/SettingsScreen";

export const Route = createFileRoute("/_app/settings/security")({
  loader: loadPageQueries,
  head: titleHead((t) =>
    t("settings.header.subpageTitle", { page: t("settings.nav.security") })
  ),
  errorComponent: SettingsError,
  component: SecurityPage,
});
