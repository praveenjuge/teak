import { englishMessages } from "@teak/i18n";
import type { ReactNode } from "react";
import { GlobalFileDropOverlay } from "@/components/feedback/GlobalFileDropOverlay";
import { EffectView } from "@/components/ui/EffectView";
import type { AppSession } from "@/lib/appSession";
import { AppShellSkeleton } from "../app-shell/AppShellSkeleton";
import AppDataProvider from "./AppDataProvider";
import { LocaleProvider } from "./LocaleProvider";
import { WorkosAuthBoundary } from "./WorkosAuthBoundary";

export default function AuthenticatedAppProvider({
  children,
  loading,
  session,
}: {
  children: ReactNode;
  loading?: ReactNode;
  session: AppSession;
}) {
  const loadingFrame = loading ?? <AppShellSkeleton {...session.sidebar} />;
  return (
    <LocaleProvider
      initial={{
        locale: session.locale,
        messages: session.messages ?? englishMessages,
      }}
    >
      <AppDataProvider
        pageToken={session.accessToken}
        sessionId={session.sessionId}
        userId={session.userId}
      >
        <WorkosAuthBoundary loading={loadingFrame} userId={session.userId}>
          <EffectView component={GlobalFileDropOverlay} props={{}} />
          {children}
        </WorkosAuthBoundary>
      </AppDataProvider>
    </LocaleProvider>
  );
}
