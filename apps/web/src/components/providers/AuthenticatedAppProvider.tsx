import { englishMessages } from "@teak/i18n";
import { useAuth } from "@workos/authkit-tanstack-react-start/client";
import { Effect } from "effect";
import type { ReactNode } from "react";
import { GlobalFileDropOverlay } from "@/components/feedback/GlobalFileDropOverlay";
import { EffectView } from "@/components/ui/EffectView";
import { accountServices, personServices } from "@/lib/accountServices";
import type { AppSessionResult } from "@/lib/appSession";
import { useAppScoped } from "@/lib/appStore/useAppEffects";
import { AppShellSkeleton } from "../app-shell/AppShellSkeleton";
import AppDataProvider from "./AppDataProvider";
import { AuthUnavailable } from "./AuthUnavailable";
import { LocaleProvider } from "./LocaleProvider";
import { WorkosAuthBoundary } from "./WorkosAuthBoundary";

function AccountServices() {
  const userId = useAuth().user?.id ?? null;
  useAppScoped(() => accountServices, []);
  useAppScoped(() => (userId ? personServices(userId) : Effect.void), [userId]);
  return <EffectView component={GlobalFileDropOverlay} props={{}} />;
}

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
      initial={{
        locale: session.locale,
        messages: session.messages ?? englishMessages,
      }}
    >
      <AppDataProvider
        initialAuth={session.initialAuth}
        initialToken={session.accessToken}
      >
        <WorkosAuthBoundary loading={loadingFrame}>
          <AccountServices />
          {children}
        </WorkosAuthBoundary>
      </AppDataProvider>
    </LocaleProvider>
  );
}
