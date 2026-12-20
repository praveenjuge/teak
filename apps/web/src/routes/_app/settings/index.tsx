import { createFileRoute, redirect } from "@tanstack/react-router";
import { SETTINGS_PATHS } from "@teak/shared/webRoutes";
import { SettingsError } from "@/components/settings/SettingsError";
import { SettingsOverview } from "@/components/settings/SettingsOverview";
import { useSettings } from "@/components/settings/SettingsProvider";
import { useBillingEnabled } from "@/hooks/useBillingEnabled";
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
  const { inboundEmail, language, settings } = useSettings();
  const billingEnabled = useBillingEnabled();
  return (
    <SettingsOverview
      accountLoading={settings.accountLoading}
      apiKeyCount={settings.keys?.length}
      billingEnabled={billingEnabled}
      cardCount={settings.cardCount}
      deviceCount={settings.sessions?.length}
      devicesHaveMore={settings.sessionsHasMore}
      email={settings.email}
      exportState={settings.exportState}
      hasPremium={settings.hasPremium}
      inboundEmailEnabled={
        inboundEmail.state === undefined
          ? undefined
          : (inboundEmail.state?.enabled ?? null)
      }
      locale={language?.locale}
      name={settings.name}
      onSignOut={settings.handleSignOut}
      signOutLoading={settings.signOutLoading}
    />
  );
}
