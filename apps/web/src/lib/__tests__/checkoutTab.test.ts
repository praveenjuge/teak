import { describe, expect, mock } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { type CheckoutTab, reserveCheckoutTab } from "@/lib/checkout-tab";

const CHECKOUT_URL = "https://sandbox.polar.sh/checkout/polar_c_123";

const fakeTab = () => {
  const tab: CheckoutTab & { closed: boolean } = {
    closed: false,
    close: () => {
      tab.closed = true;
    },
    location: { href: "about:blank" },
    opener: "settings window",
  };
  return tab;
};

describe("reserveCheckoutTab", () => {
  it.live(
    "opens the tab before the checkout URL is requested, then points it at checkout",
    () =>
      Effect.gen(function* () {
        const tab = fakeTab();
        const events: string[] = [];
        const reserved = reserveCheckoutTab({
          assign: () => events.push("assign"),
          openWindow: (url, target) => {
            events.push(`open ${url || "blank"} ${target}`);
            return tab;
          },
        });
        expect(events).toEqual(["open blank _blank"]);
        expect(tab.opener).toBeNull();

        const result = yield* reserved.navigate(
          Effect.sync(() => {
            events.push("create");
            return CHECKOUT_URL;
          })
        );

        expect(result).toBe("new-tab");
        expect(events).toEqual(["open blank _blank", "create"]);
        expect(tab.location.href).toBe(CHECKOUT_URL);
        expect(tab.opener).toBeNull();
        expect(tab.closed).toBe(false);
      })
  );

  it.live("closes the tab when checkout can't start", () =>
    Effect.gen(function* () {
      const tab = fakeTab();
      yield* Effect.promise(() =>
        expect(
          Effect.runPromise(
            reserveCheckoutTab({
              assign: mock(),
              openWindow: () => tab,
            }).navigate(Effect.fail(new Error("Invalid product")))
          )
        ).rejects.toThrow("Invalid product")
      );
      expect(tab.closed).toBe(true);
      expect(tab.location.href).toBe("about:blank");
    })
  );

  it.live("refuses a checkout URL that isn't http(s)", () =>
    Effect.gen(function* () {
      const tab = fakeTab();
      yield* Effect.promise(() =>
        expect(
          Effect.runPromise(
            reserveCheckoutTab({
              assign: mock(),
              openWindow: () => tab,
            }).navigate(Effect.succeed("javascript:alert(1)"))
          )
        ).rejects.toThrow("Invalid checkout URL")
      );
      expect(tab.closed).toBe(true);
      expect(tab.location.href).toBe("about:blank");
    })
  );

  it.live(
    "opens checkout in this tab when the browser blocks the new one",
    () =>
      Effect.gen(function* () {
        const assign = mock();
        const result = yield* reserveCheckoutTab({
          assign,
          openWindow: () => null,
        }).navigate(Effect.succeed(CHECKOUT_URL));

        expect(result).toBe("same-tab");
        expect(assign).toHaveBeenCalledWith(CHECKOUT_URL);
      })
  );
});
