import { Effect } from "effect";
import type { Browser } from "./test";

/**
 * Stand-ins for the Playwright page events that e2e doesn't offer: init
 * scripts in the page, reporting back through routes the test process
 * answers. Each takes effect from the next navigation on.
 */

const HOOK_PATH = "/__teak-e2e-hook/";

export const capturePageErrors = (browser: Browser) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const errors: string[] = [];
      yield* Effect.promise(() =>
        browser.route(new RegExp(`${HOOK_PATH}page-error$`), (route) => {
          errors.push(route.request.postData ?? "");
          return route.fulfill({ status: 204, body: "" });
        })
      );
      yield* Effect.promise(() =>
        browser.addInitScript((hookPath: string) => {
          const report = (message: string) => {
            // biome-ignore lint/plugin/no-promise-code: Serialized into the browser page without access to the Effect runtime.
            fetch(`${location.origin}${hookPath}page-error`, {
              body: message,
              keepalive: true,
              method: "POST",
            }).catch(() => undefined);
          };
          addEventListener("error", (event: ErrorEvent) => {
            report(event.error?.message ?? event.message);
          });
          addEventListener(
            "unhandledrejection",
            (event: PromiseRejectionEvent) => {
              report(
                event.reason instanceof Error
                  ? event.reason.message
                  : String(event.reason)
              );
            }
          );
        }, HOOK_PATH)
      );
      return {
        /** The messages so far; reports from a page still unloading may follow. */
        get errors(): readonly string[] {
          return errors;
        },
      };
    })
  );

export const recordToasts = (browser: Browser) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const toasts: string[] = [];
      yield* Effect.promise(() =>
        browser.route(new RegExp(`${HOOK_PATH}toast$`), (route) => {
          toasts.push(route.request.postData ?? "");
          return route.fulfill({ status: 204, body: "" });
        })
      );
      yield* Effect.promise(() =>
        browser.evaluate((hookPath: string) => {
          new MutationObserver((mutations) => {
            for (const node of mutations.flatMap((m) => [...m.addedNodes])) {
              if (!(node instanceof HTMLElement)) {
                continue;
              }
              const added = node.matches('[data-slot="toast"]')
                ? [node]
                : node.querySelectorAll('[data-slot="toast"]');
              for (const toast of added) {
                // biome-ignore lint/plugin/no-promise-code: Serialized into the browser page without access to the Effect runtime.
                fetch(`${location.origin}${hookPath}toast`, {
                  body: toast.textContent ?? "",
                  keepalive: true,
                  method: "POST",
                }).catch(() => undefined);
              }
            }
          }).observe(document.body, { childList: true, subtree: true });
          return null;
        }, HOOK_PATH)
      );
      return {
        get toasts(): readonly string[] {
          return toasts;
        },
      };
    })
  );

export const blockAndRecordRequests = (browser: Browser, pattern: RegExp) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const urls: string[] = [];
      yield* Effect.promise(() =>
        browser.route(pattern, (route) => {
          urls.push(route.request.url);
          return route.abort();
        })
      );
      return urls;
    })
  );
