import type { V1Result } from "@teak/api/operations";
import { useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import { Fragment, type ReactNode, useCallback, useRef, useState } from "react";
import { AppLoading } from "@/components/app-shell/AppLoading";
import { useSignOut } from "@/hooks/useSignOut";
import { renewAppSession } from "@/lib/appApi";
import { v1Mutation } from "@/lib/appQueries";
import { skipToken, useAppStore, useMutation, useQuery } from "@/lib/appStore";
import { readAuthMethod } from "@/lib/auth-method";
import { appRelativePath, signInPath } from "@/lib/authUrls";
import { keepLibrarySnapshot } from "@/lib/librarySnapshot";
import { accountQueries } from "@/lib/queries/account";
import { after, resource, useScoped, useScopedLayout } from "@/lib/scoped";
import { StatusScreen } from "../StatusScreen";
import { usePageSession } from "./AppDataProvider";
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
      next: appRelativePath(window.location.pathname) + window.location.search,
    })
  );
const signIn = () => window.location.replace(signInPath({ renew: true }));

const SESSION_CHECK_TIMEOUT_MS = 30_000;

export function WorkosAuthBoundary({
  children,
  loading: loadingState = <AppLoading fullscreen />,
}: {
  children: ReactNode;
  loading?: ReactNode;
}) {
  const t = useTranslations("providers.auth");
  const { failed: tokenFailed, phase, sessionId, userId } = usePageSession();
  const ensureWithSignup = useMutation(v1Mutation("bootstrapAccount")).run;
  const identity = userId ? `${userId}:${sessionId ?? ""}` : null;
  const established = useRef(identity);
  if (established.current === null && identity) {
    established.current = identity;
  }
  const changed =
    established.current !== null &&
    identity !== null &&
    established.current !== identity;
  const signedIn = phase === "ready" && identity !== null && !changed;
  const awaitingToken = phase === "checking" && identity !== null && !changed;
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
    (phase === "checking" && !openEarly) ||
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
  const authLost = failed || (tokenFailed && phase !== "ready");
  if (authLost) {
    return (
      <AuthUnavailable
        retry={() => {
          Effect.runFork(
            Effect.andThen(
              renewAppSession,
              Effect.sync(() => {
                setFailed(false);
                retryBootstrap();
              })
            )
          );
        }}
      />
    );
  }
  if (timedOut) {
    return <AuthUnavailable />;
  }
  if ((phase === "checking" && !openEarly) || changed) {
    return loadingState;
  }
  if (!(openEarly || (userId && phase === "ready"))) {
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
    <BlockedScreen
      message={t(`blocked.${BLOCKED_MESSAGE_KEYS[blocked]}`)}
      onRetry={retryBootstrap}
    />
  );
}

function BlockedScreen({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  const t = useTranslations("providers.auth");
  const tc = useTranslations("common");
  const { signOut, signingOut } = useSignOut();
  return (
    <StatusScreen
      action={tc("tryAgain")}
      message={message}
      onAction={onRetry}
      role="status"
      secondary={{
        label: t("signOut"),
        disabled: signingOut,
        onClick: signOut,
      }}
    />
  );
}
