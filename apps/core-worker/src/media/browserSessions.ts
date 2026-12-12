import type {
  ActiveSession,
  Browser,
  WorkersLaunchOptions,
} from "@cloudflare/puppeteer";
import { Effect } from "effect";
import { errorMessage } from "../errors";
import { OpFailure } from "../opFailure";
import { log } from "../services/logging";

export interface BrowserLease {
  browser: Browser;
  release: () => Promise<void>;
}

export type AcquireBrowser = () => Promise<BrowserLease>;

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
export const createBrowserAcquirer =
  <Binding>(
    client: BrowserRunClient<Binding>,
    binding: Binding
  ): AcquireBrowser =>
  () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const running = yield* Effect.tryPromise(() =>
          client.sessions(binding)
        ).pipe(Effect.catch(() => Effect.succeed([])));
        const candidates = [...running]
          .sort(
            (a, b) =>
              Number(Boolean(a.connectionId)) - Number(Boolean(b.connectionId))
          )
          .slice(0, MAX_CONNECT_ATTEMPTS);
        for (const session of candidates) {
          const browser = yield* Effect.tryPromise(() =>
            client.connect(binding, session.sessionId)
          ).pipe(Effect.catch(() => Effect.succeed(null)));
          if (browser) {
            return { browser, release: () => browser.disconnect() };
          }
        }
        const browser = yield* Effect.tryPromise({
          try: () =>
            client.launch(binding, { keep_alive: BROWSER_KEEP_ALIVE_MS }),
          catch: (error) => {
            log.warn("[core-worker] Browser Run unavailable", {
              message: errorMessage(error),
            });
            return new OpFailure("browser_unavailable");
          },
        });
        return { browser, release: () => browser.disconnect() };
      })
    );
