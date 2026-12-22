import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const toast = {
  dismiss: mock(),
  error: mock(),
  info: mock(),
  loading: mock(() => "toast-id"),
  success: mock(),
};
mock.module("@/components/ui/toast", () => ({ toast }));

const { act } = await import("react");
const { hydrateRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { testRouter } = await import("@/__tests__/helpers/router");
const { routerAtom } = await import("@/lib/routerAtom");
const { accountQueries } = await import("@/lib/queries/account");
const { EffectView } = await import("@/components/ui/EffectView");
const { PlanSettings } = await import("../PlanSettings");

const me = (plan: "free" | "pro", cardCount = 12) => ({
  data: { cardCount, email: "a@example.test", id: "A", name: "Ada", plan },
});
const billing = (subscription: object | null = null, enabled = true) => ({
  enabled,
  subscription,
});
const view = (
  <transport.Provider>
    <EffectView component={PlanSettings} props={{}} />
  </transport.Provider>
);

let root: Root | undefined;
let container: HTMLElement;
let router: ReturnType<typeof testRouter>;
let tab: { close: () => void; location: { href: string }; opener: unknown };
const openWindow = mock(() => tab as unknown as Window | null);
window.open = openWindow as never;

const open = async (
  account: ReturnType<typeof me> | null,
  sold: object = billing(),
  url = "/settings/plan"
) => {
  tab = { close: mock(), location: { href: "" }, opener: window };
  router = testRouter(url);
  await router.load();
  transport.client.registry.set(routerAtom, router);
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
  container.innerHTML = renderToString(view);
  const html = container.textContent ?? "";
  await act(() => {
    root = hydrateRoot(container, view);
  });
  await act(transport.settle);
  return html;
};
afterEach(async () => {
  await act(() => root?.unmount());
  transport.reset();
  document.body.replaceChildren();
  openWindow.mockClear();
  for (const said of Object.values(toast)) {
    said.mockClear();
  }
});
afterAll(() => GlobalRegistrator.unregister());

const radios = () => [
  ...container.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
];
const click = (label: string) =>
  act(async () => {
    const button = [...container.querySelectorAll("button")].find(
      ({ textContent }) => textContent?.trim() === label
    );
    if (!button) {
      throw new Error(`No ${label} in ${container.textContent}`);
    }
    button.click();
    await transport.settle();
  });
const nowPro = () =>
  act(async () => {
    await transport.reply("getMe", me("pro"));
    await transport.settle();
  });

test("the free plan shows its usage and the upgrade choice", async () => {
  const html = await open(me("free", 150));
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
});

test("a full free plan says so", async () => {
  const html = await open(me("free", 200));
  expect(html).toContain("Limit reached");
  expect(html).toContain("card limit");
});

test("Pro offers the subscription portal instead of checkout", async () => {
  const html = await open(me("pro", 1234));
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
});

test("a cancelled Pro plan says when it ends and offers to keep it", async () => {
  const html = await open(
    me("pro"),
    billing({ endsAt: "2027-01-05T12:00:00.000Z" })
  );
  expect(html).toContain("Ends on January 5, 2027");
  expect(html).toContain("Keep Pro");
  expect(html).not.toContain("Manage subscription");
});

test("shows neither plan while the account loads", async () => {
  const html = await open(null);
  expect(html).not.toContain("Free Plan");
  expect(html).not.toContain("Continue to checkout");
  expect(html).not.toContain("Manage subscription");
});

test("checks out the picked plan in a tab opened by the click", async () => {
  await open(me("free"));
  const [yearly, monthly] = radios();
  expect(yearly?.checked).toBe(true);
  await act(async () => {
    monthly?.click();
    await transport.settle();
  });
  let answer: (value: unknown) => void = () => undefined;
  transport.onCall(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      })
  );
  await click("Continue to checkout");
  expect(openWindow).toHaveBeenCalledTimes(1);
  expect(tab.opener).toBeNull();
  expect(radios().every(({ disabled }) => disabled)).toBe(true);
  expect(transport.calls.map(({ args, path }) => [path, args])).toEqual([
    ["createCheckout", { body: { productId: monthly?.value } }],
  ]);
  await act(async () => {
    answer({ url: "https://polar.sh/checkout/1" });
    await transport.settle();
  });
  expect(tab.location.href).toBe("https://polar.sh/checkout/1");
  expect(radios().some(({ disabled }) => disabled)).toBe(false);

  // Paid in the other tab: this one welcomes them once.
  await nowPro();
  expect(toast.success).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain("Manage subscription");
});

test("a checkout that can't start closes its tab and says so", async () => {
  await open(me("free"));
  transport.onCall(() => Promise.reject(new Error("offline")));
  await click("Continue to checkout");
  expect(tab.close).toHaveBeenCalledTimes(1);
  expect(toast.error).toHaveBeenCalledTimes(1);
  expect(radios().some(({ disabled }) => disabled)).toBe(false);
});

test("the billing portal opens in a new tab", async () => {
  await open(me("pro"));
  transport.onCall(() => Promise.resolve({ url: "https://polar.sh/portal" }));
  await click("Manage subscription");
  expect(tab.location.href).toBe("https://polar.sh/portal");
  expect(toast.success).toHaveBeenCalledTimes(1);
});

test("back from checkout, it waits for Pro, welcomes them and drops the param", async () => {
  const html = await open(
    me("free"),
    billing(),
    "/settings/plan?checkout=success"
  );
  expect(html).toContain("Finishing your upgrade");
  expect(html).not.toContain("Continue to checkout");
  expect(toast.success).not.toHaveBeenCalled();
  await nowPro();
  expect(toast.success).toHaveBeenCalledTimes(1);
  expect(router.state.location.search).toEqual({});
  expect(container.textContent).toContain("Manage subscription");
});

test("goes to Account where plans aren't sold", async () => {
  const html = await open(me("pro"), billing(null, false));
  expect(html).toBe("");
  expect(router.state.location.pathname).toBe("/settings");
});
