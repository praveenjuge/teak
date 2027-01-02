import { Effect } from "effect";
import { type Browser, expect } from "./test";

/**
 * Stand-ins for the Playwright page events that e2e doesn't offer: init
 * scripts in the page, reporting back through routes the test process
 * answers. Each takes effect from the next navigation on.
 */

const HOOK_PATH = "/__teak-e2e-hook/";

export const capturePageErrors = (browser: Browser) =>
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
          // eslint-disable-next-line teak/no-promise-code -- Serialized into the browser page without access to the Effect runtime.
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
      get errors(): readonly string[] {
        return errors;
      },
    };
  });

export const recordToasts = (browser: Browser) =>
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
              // eslint-disable-next-line teak/no-promise-code -- Serialized into the browser page without access to the Effect runtime.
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
  });

export const blockAndRecordRequests = (browser: Browser, pattern: RegExp) =>
  Effect.gen(function* () {
    const urls: string[] = [];
    yield* Effect.promise(() =>
      browser.route(pattern, (route) => {
        urls.push(route.request.url);
        return route.abort();
      })
    );
    return urls;
  });

/**
 * What the app copies: a headless browser refuses the real clipboard. Takes
 * effect from the next navigation on.
 */
export const recordCopies = (browser: Browser) =>
  Effect.gen(function* () {
    yield* Effect.promise(() =>
      browser.addInitScript(() => {
        const copied: string[] = [];
        Object.assign(globalThis, { __teakCopied: copied });
        Object.defineProperty(navigator, "clipboard", {
          value: {
            writeText: (text: string) => {
              copied.push(text);
              // eslint-disable-next-line teak/no-promise-code -- Serialized into the browser page without access to the Effect runtime.
              return Promise.resolve();
            },
          },
        });
      })
    );
    const copies = Effect.promise(() =>
      browser.evaluate(
        () => (globalThis as unknown as { __teakCopied: string[] }).__teakCopied
      )
    );
    return { copies };
  });

/**
 * Presses `key` as a Japanese, Chinese or Korean keyboard does while it still
 * picks a word, and checks that the page leaves it alone. Playwright can't
 * type with such a keyboard.
 */
export const pressWhileComposing = (
  browser: Browser,
  key: string,
  { ctrlKey = false } = {}
) =>
  Effect.promise(() =>
    browser.evaluate(
      (pressed) =>
        document.activeElement?.dispatchEvent(
          new KeyboardEvent("keydown", {
            bubbles: true,
            cancelable: true,
            isComposing: true,
            ...pressed,
          })
        ) ?? null,
      { ctrlKey, key }
    )
  ).pipe(Effect.map((untouched) => expect(untouched).toBe(true)));

/**
 * e2e has no network emulation, so this does what the browser does when the
 * connection drops or comes back: `navigator.onLine` changes and the window
 * hears `offline` or `online`.
 */
export const setOnline = (browser: Browser, online: boolean) =>
  Effect.promise(() =>
    browser.evaluate((isOnline: boolean) => {
      Object.defineProperty(navigator, "onLine", {
        configurable: true,
        get: () => isOnline,
      });
      window.dispatchEvent(new Event(isOnline ? "online" : "offline"));
      return null;
    }, online)
  );
