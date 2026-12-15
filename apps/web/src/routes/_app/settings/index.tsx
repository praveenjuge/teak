import { createFileRoute, redirect } from "@tanstack/react-router";
import { SETTINGS_PATHS } from "@teak/shared/webRoutes";
import { SettingsError } from "@/components/settings/SettingsError";
import { textParam } from "@/lib/appSearch";
import { parseSettingsDialogParam } from "@/lib/commandPalette";
import { loadPageQueries } from "@/lib/pageQueries";
import { titleHead } from "@/lib/pageTitle";
import { SettingsPage } from "@/screens/SettingsScreen";

export const Route = createFileRoute("/_app/settings/")({
  loader: loadPageQueries,
  beforeLoad: ({ search }) => {
    const dialog = textParam(search, "dialog");
    if (dialog === undefined) {
      return;
    }
    const tab = parseSettingsDialogParam(dialog);
    // `to`, not `href`: the router adds the /app base path only to `to`.
    throw redirect({
      to: tab ? SETTINGS_PATHS.data : SETTINGS_PATHS.account,
      hash: tab ?? undefined,
      replace: true,
    });
  },
  head: titleHead((t) => t("settings.header.title")),
  errorComponent: SettingsError,
  component: SettingsPage,
});
