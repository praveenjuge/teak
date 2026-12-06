import { QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import {
  AuthKitProvider,
  type AuthKitProviderProps,
  useAccessToken,
  useAuth,
} from "@workos/authkit-tanstack-react-start/client";
import {
  createContext,
  type ReactNode,
  Suspense,
  use,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  setAppApiSessionRejectedHandler,
  setAppApiTokenSource,
} from "@/lib/appApi";
import { getQueryClient } from "@/lib/appQueryClient";
import {
  type FirstLoadSeeds,
  hydrateFirstLoadSeeds,
} from "@/lib/firstLoadSeeds";
import { fetchSessionToken, newerSessionToken } from "@/lib/session-token";

// The access token the page load came with, for the first request.
const PageTokenContext = createContext<string | undefined>(undefined);

interface AppAuth {
  /** A session token is in hand for the signed-in user. */
  isAuthenticated: boolean;
  /** AuthKit or the first token is still on its way. */
  isLoading: boolean;
}

const AppAuthContext = createContext<AppAuth>({
  isAuthenticated: false,
  isLoading: true,
});

/** Whether the app API is signed in. */
export const useAppAuth = () => useContext(AppAuthContext);

/** Sets the sign-in state directly, for tests of what reads it. */
export const AppAuthProvider = AppAuthContext.Provider;

/**
 * The data layer every signed-in page sits in: AuthKit, the app API's session
 * token, the query cache, and the page load's seeds.
 */
export default function AppDataProvider({
  children,
  initialAuth,
  initialToken,
  loading = null,
  seeds,
}: {
  children: ReactNode;
  initialAuth?: AuthKitProviderProps["initialAuth"];
  initialToken?: string;
  /** Shown while a page load's seeds stream in. */
  loading?: ReactNode;
  seeds?: FirstLoadSeeds | Promise<FirstLoadSeeds>;
}) {
  const [client] = useState(getQueryClient);
  return (
    <AuthKitProvider initialAuth={initialAuth}>
      <PageTokenContext.Provider value={initialToken}>
        <QueryClientProvider client={client}>
          <Suspense fallback={loading}>
            <SeededQueries seeds={seeds}>
              <AppApiSession>{children}</AppApiSession>
            </SeededQueries>
          </Suspense>
        </QueryClientProvider>
      </PageTokenContext.Provider>
    </AuthKitProvider>
  );
}

/**
 * Puts a page load's first answers in the cache before anything below
 * renders, so the browser's first render matches the server's. On a page
 * load they arrive as a promise the server streams, so this suspends until
 * they're in. The session below hands the app API its token only once this
 * has rendered, so no answer of the browser's own can land first.
 */
function SeededQueries({
  children,
  seeds,
}: {
  children: ReactNode;
  seeds?: FirstLoadSeeds | Promise<FirstLoadSeeds>;
}) {
  const client = useQueryClient();
  const loaded = seeds instanceof Promise ? use(seeds) : seeds;
  // Once per mount: hydrating keeps any answer newer than a seed.
  useState(() => loaded && hydrateFirstLoadSeeds(client, loaded));
  return children;
}

// The page load's token goes out once per page: a layout that mounts again
// later reads the same loader data, whose token may have expired.
let handedOutPageToken: string | undefined;

function useSessionToken() {
  const { user } = useAuth();
  const { getAccessToken, refresh } = useAccessToken();
  const handedOut = useRef<string | null>(null);
  // The page load's token signs the first request in without first asking
  // the server for one; after that, tokens come from AuthKit.
  const initialToken = useContext(PageTokenContext);
  const unusedInitialToken = useRef(initialToken);
  const nextToken = useCallback(
    () => newerSessionToken(handedOut.current, getAccessToken, refresh),
    [getAccessToken, refresh]
  );
  return useCallback(
    async ({ forceRefresh }: { forceRefresh: boolean }) => {
      if (!user) {
        return null;
      }
      const pageToken = unusedInitialToken.current;
      unusedInitialToken.current = undefined;
      if (pageToken && pageToken !== handedOutPageToken && !forceRefresh) {
        handedOutPageToken = pageToken;
        handedOut.current = pageToken;
        return pageToken;
      }
      const token = await fetchSessionToken(
        forceRefresh ? nextToken : getAccessToken
      );
      handedOut.current = token;
      return token;
    },
    [user, nextToken, getAccessToken]
  );
}

/** Hands the session token to the app API and says whether there is one. */
function AppApiSession({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const sessionToken = useSessionToken();
  const [tokenFor, setTokenFor] = useState<string | null>(null);
  // The user whose session the backend refused even with a fresh token.
  const [rejectedFor, setRejectedFor] = useState<string | null>(null);
  const userId = user?.id ?? null;
  useEffect(() => {
    // No token for a signed-in user means AuthKit gave up refreshing the
    // session, which the backend would refuse too.
    setAppApiTokenSource(async (options) => {
      const token = await sessionToken(options);
      if (token === null && userId !== null) {
        setRejectedFor(userId);
      }
      return token;
    });
    setAppApiSessionRejectedHandler(() => setRejectedFor(userId));
    return () => setAppApiSessionRejectedHandler(() => undefined);
  }, [sessionToken, userId]);
  useEffect(() => {
    if (!userId) {
      return;
    }
    let current = true;
    sessionToken({ forceRefresh: false })
      .then((token) => {
        if (current && token) {
          setTokenFor(userId);
        }
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [sessionToken, userId]);
  const rejected = userId !== null && rejectedFor === userId;
  const isAuthenticated = userId !== null && tokenFor === userId && !rejected;
  const auth: AppAuth = {
    isAuthenticated,
    // A refused session is settled, so the boundary asks to sign in again.
    isLoading: loading || (userId !== null && !isAuthenticated && !rejected),
  };
  return (
    <AppAuthContext.Provider value={auth}>{children}</AppAuthContext.Provider>
  );
}
