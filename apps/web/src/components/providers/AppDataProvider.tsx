import {
  AuthKitProvider,
  type AuthKitProviderProps,
  useAccessToken,
  useAuth,
} from "@workos/authkit-tanstack-react-start/client";
import { Effect } from "effect";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useRef,
  useState,
} from "react";
import {
  setAppApiSessionRejectedHandler,
  setAppApiTokenSource,
} from "@/lib/appApi";
import { resource, useScoped } from "@/lib/scoped";
import { fetchSessionToken, newerSessionToken } from "@/lib/session-token";

// The server's access token can cover the first reads while AuthKit starts.
const PageTokenContext = createContext<string | undefined>(undefined);
const PAGE_TOKEN_WINDOW_MS = 10_000;

interface AppAuth {
  isAuthenticated: boolean;
  /** AuthKit or the first token is still on its way. */
  isLoading: boolean;
}

const AppAuthContext = createContext<AppAuth>({
  isAuthenticated: false,
  isLoading: true,
});

export const useAppAuth = () => useContext(AppAuthContext);

export const AppAuthProvider = AppAuthContext.Provider;

/**
 * The data layer every signed-in page sits in: AuthKit and the app API's
 * session token. The query cache comes from the router (`router.tsx`), with
 * what a page load's server render read already in it.
 */
export default function AppDataProvider({
  children,
  initialAuth,
  initialToken,
}: {
  children: ReactNode;
  initialAuth?: AuthKitProviderProps["initialAuth"];
  initialToken?: string;
}) {
  return (
    <AuthKitProvider initialAuth={initialAuth}>
      <PageTokenContext.Provider value={initialToken}>
        <AppApiSession>{children}</AppApiSession>
      </PageTokenContext.Provider>
    </AuthKitProvider>
  );
}

let handedOutPageToken: string | undefined;

function useSessionToken() {
  const { user, sessionId } = useAuth();
  const { accessToken, getAccessToken, refresh } = useAccessToken();
  const handedOut = useRef<string | null>(null);
  const initialToken = useContext(PageTokenContext);
  const page = useRef({ token: initialToken, userId: user?.id, sessionId });
  const warmUntil = useRef(0);
  const nextToken = useCallback(
    () => newerSessionToken(handedOut.current, getAccessToken, refresh),
    [getAccessToken, refresh]
  );
  return useCallback(
    ({ forceRefresh }: { forceRefresh: boolean }) =>
      Effect.gen(function* () {
        const seed = page.current;
        if (
          forceRefresh ||
          accessToken ||
          seed.userId !== user?.id ||
          seed.sessionId !== sessionId
        ) {
          seed.token = undefined;
        }
        if (!user) {
          return null;
        }
        if (seed.token && seed.token !== handedOutPageToken) {
          handedOutPageToken = seed.token;
          warmUntil.current = Date.now() + PAGE_TOKEN_WINDOW_MS;
        }
        if (seed.token && Date.now() < warmUntil.current) {
          handedOut.current = seed.token;
          return seed.token;
        }
        const token = yield* fetchSessionToken(
          forceRefresh ? nextToken : getAccessToken
        );
        handedOut.current = token;
        return token;
      }),
    [user, sessionId, accessToken, nextToken, getAccessToken]
  );
}

function AppApiSession({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const sessionToken = useSessionToken();
  const [tokenFor, setTokenFor] = useState<string | null>(null);
  const [rejectedFor, setRejectedFor] = useState<string | null>(null);
  const userId = user?.id ?? null;
  useScoped(
    () =>
      resource(() => {
        // No token for a signed-in user means AuthKit gave up refreshing the
        // session, which the backend would refuse too.
        setAppApiTokenSource((options) =>
          sessionToken(options).pipe(
            Effect.tap((token) =>
              Effect.sync(() => {
                if (token === null && userId !== null) {
                  setRejectedFor(userId);
                }
              })
            )
          )
        );
        setAppApiSessionRejectedHandler(() => setRejectedFor(userId));
        return () => {
          setAppApiTokenSource(null);
          setAppApiSessionRejectedHandler(() => undefined);
        };
      }),
    [sessionToken, userId]
  );
  useScoped(
    () =>
      userId
        ? sessionToken({ forceRefresh: false }).pipe(
            Effect.flatMap((token) =>
              Effect.sync(() => {
                if (token) {
                  setTokenFor(userId);
                }
              })
            ),
            Effect.ignore,
            Effect.forkScoped
          )
        : Effect.void,
    [sessionToken, userId]
  );
  const rejected = userId !== null && rejectedFor === userId;
  const isAuthenticated = userId !== null && tokenFor === userId && !rejected;
  const auth: AppAuth = {
    isAuthenticated,
    isLoading: loading || (userId !== null && !isAuthenticated && !rejected),
  };
  return (
    <AppAuthContext.Provider value={auth}>{children}</AppAuthContext.Provider>
  );
}
