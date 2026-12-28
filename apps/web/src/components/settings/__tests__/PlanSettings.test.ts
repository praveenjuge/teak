import { afterAll, afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

GlobalRegistrator.register({ url: "http://localhost:3000" });

const toast = {
  dismiss: mock(),
  error: mock(),
  info: mock(),
  loading: mock(() => "toast-id"),
  success: mock(),
};
mock.module("@/components/ui/toast", () => ({ toast }));

const { act, openPage, renderHtml, draw } = await import(
  "@/__tests__/helpers/page"
);
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { testRouter } = await import("@/__tests__/helpers/router");
const { routerAtom } = await import("@/lib/routerAtom");
const { accountQueries } = await import("@/lib/queries/account");
const { PlanSettings } = await import("../PlanSettings");

const me = (plan: "free" | "pro", cardCount = 12) => ({
  data: { cardCount, email: "a@example.test", id: "A", name: "Ada", plan },
});
const billing = (subscription: object | null = null, enabled = true) => ({
  enabled,
  subscription,
});
const view = draw(PlanSettings, {});

let root: Page | undefined;
let container: HTMLElement;
let router: ReturnType<typeof testRouter>;
let tab: { close: () => void; location: { href: string }; opener: unknown };
const openWindow = mock(() => tab as unknown as Window | null);
window.open = openWindow as never;

const open = Effect.fnUntraced(function* (
  account: ReturnType<typeof me> | null,
  sold: object = billing(),
  url = "/settings/plan"
) {
  tab = { close: mock(), location: { href: "" }, opener: window };
  router = testRouter(url);
  transport.client.registry.set(routerAtom, router.router);
  if (account) {
    transport.seed("getMe", account);
    transport.client.setQueryData(
      accountQueries.me().queryKey,
      account as never
    );
  }
  transport.seed("getBilling", sold);
  transport.client.setQueryData(
    accountQueries.billing().queryKey,
    sold as never
  );
  container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderHtml(view, transport.client);
  const html = container.textContent ?? "";
  yield* act(() => {
    root = openPage(container, transport.client, view);
  });
  yield* act(transport.settle);
  return html;
});
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      transport.reset();
      document.body.replaceChildren();
      openWindow.mockClear();
      for (const said of Object.values(toast)) {
        said.mockClear();
      }
    })
  )
);
afterAll(() => GlobalRegistrator.unregister());

const radios = () => [
  ...container.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
];
const click = (label: string) =>
  act(() =>
    Effect.gen(function* () {
      const button = [...container.querySelectorAll("button")].find(
        ({ textContent }) => textContent?.trim() === label
      );
      if (!button) {
        throw new Error(`No ${label} in ${container.textContent}`);
      }
      button.click();
      yield* transport.settle();
    })
  );
const nowPro = () =>
  act(() =>
    Effect.gen(function* () {
      yield* transport.reply("getMe", me("pro"));
      yield* transport.settle();
    })
  );

it.live("the free plan shows its usage and the upgrade choice", () =>
  Effect.gen(function* () {
    const html = yield* open(me("free", 150));
    const meter = container.querySelector('[role="progressbar"]');
    expect(meter?.getAttribute("aria-valuenow")).toBe("150");
    expect(meter?.getAttribute("aria-valuemax")).toBe("200");
    for (const text of [
      "150 of 200 cards",
      "50 cards left",
      "Upgrade to Pro",
      "Continue to checkout",
      "Save 57%",
    ]) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain("Manage subscription");
  })
);

it.live("a full free plan says so", () =>
  Effect.gen(function* () {
    const html = yield* open(me("free", 200));
    expect(html).toContain("Limit reached");
    expect(html).toContain("card limit");
  })
);

it.live("Pro offers the subscription portal instead of checkout", () =>
  Effect.gen(function* () {
    const html = yield* open(me("pro", 1234));
    for (const text of [
      "Manage subscription",
      "Everything, unlimited.",
      "Included in your plan",
      "1,234 cards saved",
    ]) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain("Continue to checkout");
    expect(container.querySelector('[role="progressbar"]')).toBeNull();
  })
);

it.live("a cancelled Pro plan says when it ends and offers to keep it", () =>
  Effect.gen(function* () {
    const html = yield* open(
      me("pro"),
      billing({ endsAt: "2027-01-05T12:00:00.000Z" })
    );
    expect(html).toContain("Ends on January 5, 2027");
    expect(html).toContain("Keep Pro");
    expect(html).not.toContain("Manage subscription");
  })
);

it.live("shows neither plan while the account loads", () =>
  Effect.gen(function* () {
    const html = yield* open(null);
    expect(html).not.toContain("Free Plan");
    expect(html).not.toContain("Continue to checkout");
    expect(html).not.toContain("Manage subscription");
  })
);

it.live("checks out the picked plan in a tab opened by the click", () =>
  Effect.gen(function* () {
    yield* open(me("free"));
    const [yearly, monthly] = radios();
    expect(yearly?.checked).toBe(true);
    yield* act(() =>
      Effect.gen(function* () {
        monthly?.click();
        yield* transport.settle();
      })
    );
    let answer: (value: unknown) => void = () => undefined;
    transport.onCall(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        })
    );
    yield* click("Continue to checkout");
    expect(openWindow).toHaveBeenCalledTimes(1);
    expect(tab.opener).toBeNull();
    expect(radios().every(({ disabled }) => disabled)).toBe(true);
    expect(transport.calls.map(({ args, path }) => [path, args])).toEqual([
      ["createCheckout", { body: { productId: monthly?.value } }],
    ]);
    yield* act(() =>
      Effect.gen(function* () {
        answer({ url: "https://polar.sh/checkout/1" });
        yield* transport.settle();
      })
    );
    expect(tab.location.href).toBe("https://polar.sh/checkout/1");
    expect(radios().some(({ disabled }) => disabled)).toBe(false);

    // Paid in the other tab: this one welcomes them once.
    yield* nowPro();
    expect(toast.success).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("Manage subscription");
  })
);

it.live("a checkout that can't start closes its tab and says so", () =>
  Effect.gen(function* () {
    yield* open(me("free"));
    transport.onCall(() => Effect.fail(new Error("offline")));
    yield* click("Continue to checkout");
    expect(tab.close).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(radios().some(({ disabled }) => disabled)).toBe(false);
  })
);

it.live("the billing portal opens in a new tab", () =>
  Effect.gen(function* () {
    yield* open(me("pro"));
    transport.onCall(() => Effect.succeed({ url: "https://polar.sh/portal" }));
    yield* click("Manage subscription");
    expect(tab.location.href).toBe("https://polar.sh/portal");
    expect(toast.success).toHaveBeenCalledTimes(1);
  })
);

it.live(
  "back from checkout, it waits for Pro, welcomes them and drops the param",
  () =>
    Effect.gen(function* () {
      const html = yield* open(
        me("free"),
        billing(),
        "/settings/plan?checkout=success"
      );
      expect(html).toContain("Finishing your upgrade");
      expect(html).not.toContain("Continue to checkout");
      expect(toast.success).not.toHaveBeenCalled();
      yield* nowPro();
      expect(toast.success).toHaveBeenCalledTimes(1);
      expect(router.search()).toEqual({});
      expect(container.textContent).toContain("Manage subscription");
    })
);

it.live("goes to Account where plans aren't sold", () =>
  Effect.gen(function* () {
    const html = yield* open(me("pro"), billing(null, false));
    expect(html).toBe("");
    expect(router.pathname()).toBe("/settings");
  })
);
