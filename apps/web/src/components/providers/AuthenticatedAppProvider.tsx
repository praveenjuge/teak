import type { ReactNode } from "react";
import { GlobalFileDropProvider } from "@/components/providers/GlobalFileDropProvider";
import type { AppSessionResult } from "@/lib/appSession";
import { AppShellSkeleton } from "../app-shell/AppShellSkeleton";
import { WebMcpTools } from "../app-shell/WebMcpTools";
import { AccountLocaleSync } from "./AccountLocaleSync";
import AppDataProvider from "./AppDataProvider";
import { AuthUnavailable } from "./AuthUnavailable";
import { LiveLibrary } from "./LiveLibrary";
import { LocaleProvider } from "./LocaleProvider";
import { OfflineSync } from "./OfflineSync";
import { WorkosAuthBoundary } from "./WorkosAuthBoundary";

/** The providers every signed-in page sits in, fed by `loadAppSession`. */
export default function AuthenticatedAppProvider({
  children,
  loading,
  session,
}: {
  children: ReactNode;
  loading?: ReactNode;
  session: AppSessionResult;
}) {
  if ("unavailable" in session) {
    return <AuthUnavailable />;
  }
  const loadingFrame = loading ?? <AppShellSkeleton {...session.sidebar} />;
  return (
    <LocaleProvider
      initialLocale={session.locale}
      initialMessages={session.messages}
    >
      <AppDataProvider
        initialAuth={session.initialAuth}
        initialToken={session.accessToken}
      >
        <WorkosAuthBoundary loading={loadingFrame}>
          <AccountLocaleSync />
          <LiveLibrary />
          <OfflineSync />
          <WebMcpTools />
          <GlobalFileDropProvider>{children}</GlobalFileDropProvider>
        </WorkosAuthBoundary>
      </AppDataProvider>
    </LocaleProvider>
  );
}
