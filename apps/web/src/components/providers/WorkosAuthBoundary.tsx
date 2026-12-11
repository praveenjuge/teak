import type { V1Result } from "@teak/api/operations";
import { useTranslations } from "@teak/i18n/react";
import {
  useAccessToken,
  useAuth,
} from "@workos/authkit-tanstack-react-start/client";
import { Effect } from "effect";
import { Fragment, type ReactNode, useCallback, useRef, useState } from "react";
import { AppLoading } from "@/components/app-shell/AppLoading";
import { Button } from "@/components/ui/button";
import { useSignOut } from "@/hooks/useSignOut";
import { v1Mutation } from "@/lib/appQueries";
import { skipToken, useAppStore, useMutation, useQuery } from "@/lib/appStore";
import { readAuthMethod } from "@/lib/auth-method";
import { signInPath } from "@/lib/authUrls";
import { keepLibrarySnapshot } from "@/lib/librarySnapshot";
import { accountQueries } from "@/lib/queries/account";
import { after, resource, useScoped, useScopedLayout } from "@/lib/scoped";
import { StatusScreen } from "../StatusScreen";
import { useAppAuth } from "./AppDataProvider";
import { AuthUnavailable } from "./AuthUnavailable";
import { PostHogIdentify } from "./PostHogIdentify";

type Bootstrap = V1Result<"bootstrapAccount">;

const BLOCKED_MESSAGE_KEYS = {
  verify_email: "verifyEmail",
  frozen: "frozen",
  quarantined: "quarantined",
} as const;

// These screens show while the server may still hold the session the app
// rejected, so `renew` asks AuthKit for a fresh one instead of going straight
// back to the same page.
const signInHere = () =>
  window.location.replace(
    signInPath({
      renew: true,
      next: window.location.pathname + window.location.search,
    })
  );
const signIn = () => window.location.replace(signInPath({ renew: true }));

/**
 * How long the session check may take before the app offers Try again. The
 * first request after a deploy wakes a cold backend and has taken over 10 s
 * (`/v1/me` once took 10.3 s), so this is the same budget a write gets.
 */
const SESSION_CHECK_TIMEOUT_MS = 30_000;

export function WorkosAuthBoundary({
  children,
  loading: loadingState = <AppLoading fullscreen />,
}: {
  children: ReactNode;
  loading?: ReactNode;
}) {
  const t = useTranslations("providers.auth");
  const tc = useTranslations("common");
  const { user, sessionId, loading } = useAuth();
  const { error: tokenError, refresh } = useAccessToken();
  const auth = useAppAuth();
  const ensureWithSignup = useMutation(v1Mutation("bootstrapAccount")).run;
  const identity = user ? `${user.id}:${sessionId ?? ""}` : null;
  const established = useRef(identity);
  if (established.current === null && identity) {
    established.current = identity;
  }
  const changed =
    established.current !== null &&
    identity !== null &&
    established.current !== identity;
  const signedIn = auth.isAuthenticated && identity !== null && !changed;
  // While the session token is on its way, the profile the server fetched
  // for this page (its seed) opens the app at once.
  const awaitingToken =
    auth.isLoading && !loading && identity !== null && !changed;
  const profile = useQuery(
    accountQueries.me(signedIn || awaitingToken ? {} : skipToken)
  ).data;
  const openEarly = awaitingToken && Boolean(profile);
  const [owner, setOwner] = useState<{
    identity: string;
    teakUserId: string;
  } | null>(null);
  if (profile && identity && owner?.identity !== identity) {
    setOwner({ identity, teakUserId: profile.id });
  }
  const ownerId = owner?.identity === identity ? owner.teakUserId : null;
  const store = useAppStore();
  const snapshotOwner = signedIn && profile?.id === ownerId ? ownerId : null;
  useScopedLayout(
    () =>
      resource(() =>
        snapshotOwner ? keepLibrarySnapshot(store, snapshotOwner) : undefined
      ),
    [store, snapshotOwner]
  );
  const [bootstrap, setBootstrap] = useState<{
    identity: string;
    result: Bootstrap;
  } | null>(null);
  const [failed, setFailed] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const needsBootstrap = signedIn && profile === null && ownerId === null;
  const blocked =
    bootstrap?.identity === identity && bootstrap.result.status !== "ok"
      ? bootstrap.result.status
      : null;
  // A vault opened early is already in use, so a slow session check must not
  // tear it down; a rejected session still closes it below.
  const waiting =
    loading ||
    (auth.isLoading && !openEarly) ||
    (signedIn &&
      (profile === undefined || (needsBootstrap && blocked === null)));
  useScoped(
    () =>
      waiting
        ? after(SESSION_CHECK_TIMEOUT_MS, () => setTimedOut(true))
        : Effect.sync(() => setTimedOut(false)),
    [waiting]
  );
  useScoped(
    () =>
      Effect.sync(() => {
        if (changed) {
          window.location.reload();
        }
      }),
    [changed]
  );
  const bootstrapFor = useCallback(
    (forIdentity: string) => {
      const authMethod = readAuthMethod(document.cookie);
      return ensureWithSignup({
        body: { platform: "web", ...(authMethod ? { authMethod } : {}) },
      }).pipe(
        Effect.matchEffect({
          onFailure: () => Effect.sync(() => setFailed(true)),
          onSuccess: (result) =>
            Effect.sync(() => {
              setBootstrap({ identity: forIdentity, result });
              if (result.status === "ok") {
                setOwner({
                  identity: forIdentity,
                  teakUserId: result.teakUserId,
                });
              }
              setFailed(false);
            }),
        })
      );
    },
    [ensureWithSignup]
  );
  // A newer identity interrupts the older one's answer.
  useScoped(
    () =>
      needsBootstrap && identity
        ? Effect.forkScoped(bootstrapFor(identity))
        : Effect.void,
    [needsBootstrap, identity, bootstrapFor]
  );
  const retryBootstrap = () => {
    if (needsBootstrap && identity) {
      Effect.runFork(bootstrapFor(identity));
    }
  };
  const authLost = failed || (tokenError && !auth.isAuthenticated);
  if (authLost) {
    return (
      <AuthUnavailable
        retry={() => {
          Effect.runFork(
            Effect.tryPromise(() => refresh()).pipe(
              Effect.flatMap(() =>
                Effect.sync(() => {
                  setFailed(false);
                  retryBootstrap();
                })
              ),
              Effect.ignore
            )
          );
        }}
      />
    );
  }
  if (timedOut) {
    return <AuthUnavailable />;
  }
  if (loading || (auth.isLoading && !openEarly) || changed) {
    return loadingState;
  }
  if (!(openEarly || (user && auth.isAuthenticated))) {
    return (
      <AuthUnavailable
        action={t("signIn")}
        message={t("signInAgain")}
        retry={signInHere}
      />
    );
  }
  if (profile === undefined) {
    return loadingState;
  }
  if (ownerId !== null && profile?.id !== ownerId) {
    return (
      <AuthUnavailable
        action={t("signIn")}
        message={t("sessionChanged")}
        retry={signIn}
      />
    );
  }
  if (profile) {
    return (
      <Fragment key={profile.id}>
        <PostHogIdentify
          email={profile.email ?? undefined}
          teakUserId={profile.id}
        />
        {children}
      </Fragment>
    );
  }
  if (blocked === null) {
    return loadingState;
  }
  return (
    <StatusScreen
      action={tc("tryAgain")}
      message={t(`blocked.${BLOCKED_MESSAGE_KEYS[blocked]}`)}
      onAction={retryBootstrap}
      role="status"
    >
      <BlockedSignOutButton label={t("signOut")} />
    </StatusScreen>
  );
}

function BlockedSignOutButton({ label }: { label: string }) {
  const { signOut, signingOut } = useSignOut();
  return (
    <Button
      disabled={signingOut}
      onClick={() => void signOut()}
      variant="ghost"
    >
      {label}
    </Button>
  );
}
