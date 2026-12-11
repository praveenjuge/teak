import { sanitizeExternalUrl } from "@teak/shared/utils/safeUrl";
import { Data, Effect } from "effect";

export interface CheckoutTab {
  close: () => void;
  location: { href: string };
  opener: unknown;
}

/** Polar answered with a URL that isn't http(s). */
export class InvalidCheckoutUrl extends Data.TaggedError("InvalidCheckoutUrl")<{
  readonly message: string;
}> {}

export interface ReservedCheckoutTab {
  navigate: <E>(
    checkoutUrl: Effect.Effect<string, E>
  ) => Effect.Effect<"new-tab" | "same-tab", E | InvalidCheckoutUrl>;
}

/**
 * Opens a blank tab for Polar checkout or its billing portal, which refuse to
 * be framed. Call it inside the click: browsers block `window.open` after an
 * awaited call, so the tab is opened before Polar's URL exists. `navigate`
 * points it at Polar, closes it if Polar's page can't start, and uses this
 * tab when the browser blocked the new one anyway.
 */
export function reserveCheckoutTab({
  assign,
  openWindow,
}: {
  assign: (url: string) => void;
  openWindow: (url: string, target: string) => CheckoutTab | null;
}): ReservedCheckoutTab {
  const tab = openWindow("", "_blank");
  if (tab) {
    // The blank tab is same-origin until it navigates; cut its way back.
    tab.opener = null;
  }

  return {
    navigate: (checkoutUrl) =>
      checkoutUrl.pipe(
        Effect.flatMap((url) => {
          const safeUrl = sanitizeExternalUrl(url);
          return safeUrl
            ? Effect.succeed(safeUrl)
            : Effect.fail(
                new InvalidCheckoutUrl({ message: "Invalid checkout URL" })
              );
        }),
        Effect.tapError(() => Effect.sync(() => tab?.close())),
        Effect.map((safeUrl) => {
          if (!tab) {
            assign(safeUrl);
            return "same-tab" as const;
          }
          tab.location.href = safeUrl;
          return "new-tab" as const;
        })
      ),
  };
}
