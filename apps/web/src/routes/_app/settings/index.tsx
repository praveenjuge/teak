import { createFileRoute, redirect } from "@tanstack/react-router";
import { SETTINGS_PATHS } from "@teak/shared/webRoutes";
import { useRunLibraryCommand } from "@/components/providers/LibraryCommandsProvider";
import { AccountSettings } from "@/components/settings/AccountSettings";
import { SettingsError } from "@/components/settings/SettingsError";
import { EffectView } from "@/components/ui/EffectView";
import { textParam } from "@/lib/appSearch";
import { parseSettingsDialogParam } from "@/lib/commandPalette";
import { loadPageQueries } from "@/lib/pageQueries";
import { titleHead } from "@/lib/pageTitle";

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

function SettingsPage() {
  const runCommand = useRunLibraryCommand();
  return (
    <EffectView
      component={AccountSettings}
      onEmit={() => runCommand("openShortcuts")}
      props={{}}
    />
  );
}
