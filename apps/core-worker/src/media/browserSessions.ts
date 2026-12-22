import type {
  ActiveSession,
  Browser,
  WorkersLaunchOptions,
} from "@cloudflare/puppeteer";
import { Effect } from "effect";
import { errorMessage } from "../errors";
import { OpFailure, type OpInternal } from "../opFailure";

export interface BrowserLease {
  browser: Browser;
  /** Hands the browser back; a browser that won't let go is ignored. */
  release: Effect.Effect<void>;
}

export type AcquireBrowser = Effect.Effect<
  BrowserLease,
  OpFailure | OpInternal
>;

export interface BrowserRunClient<Binding> {
  connect: (binding: Binding, sessionId: string) => Promise<Browser>;
  launch: (
    binding: Binding,
    options?: WorkersLaunchOptions
  ) => Promise<Browser>;
  sessions: (binding: Binding) => Promise<ActiveSession[]>;
}

export const BROWSER_KEEP_ALIVE_MS = 60_000;
const MAX_CONNECT_ATTEMPTS = 2;

/**
 * New browsers count against the plan's launch rate and concurrency limits;
 * connections to a running one do not.
 */
export const createBrowserAcquirer = <Binding>(
  client: BrowserRunClient<Binding>,
  binding: Binding
): AcquireBrowser =>
  Effect.gen(function* () {
    const lease = (browser: Browser): BrowserLease => ({
      browser,
      release: Effect.promise(() => browser.disconnect()).pipe(
        Effect.ignoreCause
      ),
    });
    const running = yield* Effect.tryPromise(() =>
      client.sessions(binding)
    ).pipe(Effect.orElseSucceed(() => []));
    const candidates = [...running]
      .sort(
        (a, b) =>
          Number(Boolean(a.connectionId)) - Number(Boolean(b.connectionId))
      )
      .slice(0, MAX_CONNECT_ATTEMPTS);
    for (const session of candidates) {
      const browser = yield* Effect.tryPromise(() =>
        client.connect(binding, session.sessionId)
      ).pipe(Effect.orElseSucceed(() => null));
      if (browser) {
        return lease(browser);
      }
    }
    return yield* Effect.tryPromise(() =>
      client.launch(binding, { keep_alive: BROWSER_KEEP_ALIVE_MS })
    ).pipe(
      Effect.map(lease),
      Effect.tapError(({ cause }) =>
        Effect.logWarning("[core-worker] Browser Run unavailable", {
          message: errorMessage(cause),
        })
      ),
      Effect.mapError(() => new OpFailure("browser_unavailable"))
    );
  });
