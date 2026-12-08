import type { Browser } from "./test";

/**
 * Stand-ins for the Playwright page events that e2e doesn't offer: init
 * scripts in the page, reporting back through routes the test process
 * answers. Each takes effect from the next navigation on.
 */

const HOOK_PATH = "/__teak-e2e-hook/";

export const capturePageErrors = async (browser: Browser) => {
  const errors: string[] = [];
  await browser.route(new RegExp(`${HOOK_PATH}page-error$`), async (route) => {
    errors.push(route.request.postData ?? "");
    await route.fulfill({ status: 204, body: "" });
  });
  await browser.addInitScript((hookPath: string) => {
    const report = (message: string) => {
      fetch(`${location.origin}${hookPath}page-error`, {
        body: message,
        keepalive: true,
        method: "POST",
      }).catch(() => undefined);
    };
    addEventListener("error", (event: ErrorEvent) => {
      report(event.error?.message ?? event.message);
    });
    addEventListener("unhandledrejection", (event: PromiseRejectionEvent) => {
      report(
        event.reason instanceof Error
          ? event.reason.message
          : String(event.reason)
      );
    });
  }, HOOK_PATH);
  return {
    /** The messages so far; reports from a page still unloading may follow. */
    get errors(): readonly string[] {
      return errors;
    },
  };
};

export const recordToasts = async (browser: Browser) => {
  const toasts: string[] = [];
  await browser.route(new RegExp(`${HOOK_PATH}toast$`), async (route) => {
    toasts.push(route.request.postData ?? "");
    await route.fulfill({ status: 204, body: "" });
  });
  await browser.evaluate((hookPath: string) => {
    new MutationObserver((mutations) => {
      for (const node of mutations.flatMap((m) => [...m.addedNodes])) {
        if (!(node instanceof HTMLElement)) {
          continue;
        }
        const added = node.matches('[data-slot="toast"]')
          ? [node]
          : node.querySelectorAll('[data-slot="toast"]');
        for (const toast of added) {
          fetch(`${location.origin}${hookPath}toast`, {
            body: toast.textContent ?? "",
            keepalive: true,
            method: "POST",
          }).catch(() => undefined);
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
    return null;
  }, HOOK_PATH);
  return {
    get toasts(): readonly string[] {
      return toasts;
    },
  };
};

export const blockAndRecordRequests = async (
  browser: Browser,
  pattern: RegExp
) => {
  const urls: string[] = [];
  await browser.route(pattern, async (route) => {
    urls.push(route.request.url);
    await route.abort();
  });
  return urls;
};
