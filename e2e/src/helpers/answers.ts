import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import type { Browser } from "./test";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
interface Body {
  [key: string]: Json;
}

/**
 * Changes what the backend's `method path` says to the page, for states the
 * local stack can't reach, such as a paid plan. `change` gets the real answer
 * and can say something else each time.
 */
export const answer = (
  browser: Browser,
  method: string,
  path: string,
  change: (body: Body) => Json
) =>
  Effect.promise(() =>
    browser.route({ method, url: `**${path}` }, (route) =>
      runSpec(
        Effect.gen(function* () {
          const response = yield* Effect.promise(() => route.fetch());
          const body = (yield* Effect.promise(() => response.json())) as Body;
          yield* Effect.promise(() =>
            route.fulfill({ json: change(body), status: 200 })
          );
        })
      )
    )
  );

/** Answers `method path` without asking the backend; returns what was sent. */
export const pretend = (
  browser: Browser,
  method: string,
  path: string,
  reply: { json: Json; status?: number }
) =>
  Effect.gen(function* () {
    const sent: string[] = [];
    yield* Effect.promise(() =>
      browser.route({ method, url: `**${path}` }, (route) => {
        sent.push(route.request.postData ?? "");
        return route.fulfill(reply);
      })
    );
    return sent;
  });

/**
 * Keeps `method path` waiting until `send`, then hands it to the answer set
 * up before this one, or to the backend.
 */
export const hold = (browser: Browser, method: string, path: string) =>
  Effect.gen(function* () {
    const waiting: (() => void)[] = [];
    let holding = true;
    yield* Effect.promise(() =>
      browser.route({ method, url: `**${path}` }, (route) =>
        runSpec(
          Effect.gen(function* () {
            yield* Effect.callback<void>((resume) => {
              const go = () => resume(Effect.void);
              if (holding) {
                waiting.push(go);
              } else {
                go();
              }
            });
            // The page may have given up on it meanwhile.
            yield* Effect.ignore(Effect.tryPromise(() => route.fallback()));
          })
        )
      )
    );
    const send = () => {
      for (const go of waiting.splice(0)) {
        go();
      }
    };
    return {
      waiting,
      send,
      /** Sends them, and holds none that come later. */
      stop: () => {
        holding = false;
        send();
      },
    };
  });

/** The backend is out for `method path` until `browser.unroute` or `works`. */
export const refuse = (
  browser: Browser,
  method: string,
  path: string,
  status = 500
) =>
  Effect.map(
    pretend(browser, method, path, {
      json: { code: "INTERNAL_ERROR", error: "Fixture outage" },
      status,
    }),
    (sent) => ({
      sent,
      works: Effect.promise(() =>
        browser.unroute({ method, url: `**${path}` })
      ),
    })
  );
