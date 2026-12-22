import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Page } from "@/__tests__/helpers/page";

GlobalRegistrator.register({ url: "http://localhost:3000" });

interface Said {
  action?: { onClick: () => void };
}
const toast = {
  dismiss: mock(),
  error: mock((_text: string, _options?: Said) => undefined),
  success: mock((_text: string, _options?: Said) => undefined),
};
mock.module("@/components/ui/toast", () => ({ toast }));

const { act, openPage, renderHtml, draw } = await import(
  "@/__tests__/helpers/page"
);
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { localeAtom } = await import("@/lib/localeAtom");
const { ChangeLanguage } = await import("@/lib/language");
const Html = await import("effect/ui/html/Html");
const UiSchema = await import("effect/ui/UiSchema");
const Component = await import("effect/ui/Component");
const { Schema } = await import("effect");
const { AppearanceSettings } = await import("../AppearanceSettings");

const English = transport.client.registry.get(localeAtom);
const Message = UiSchema.TaggedEnum({ Clicked: {} });
// The menu itself belongs to the kit; this stands in for picking French.
const PickFrench = Html.component({
  name: "PickFrench",
  model: Schema.Struct({}),
  message: Message,
})
  .make({
    init: () => ({}),
    update: { Clicked: ($) => $.run(ChangeLanguage.make({ to: "fr" })) },
    view: (h) =>
      h.button
        .attr("id", "french")
        .on("click", Message.Clicked())
        .children("x"),
  })
  .pipe(Component.provide(ChangeLanguage.layer));

let root: Page | undefined;
let container: HTMLElement;
const open = async () => {
  const view = draw(AppearanceSettings, {});
  container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderHtml(view, transport.client);
  await act(() => {
    root = openPage(container, transport.client, view);
    root.show(view, draw(PickFrench, {}));
  });
  await act(transport.settle);
};
afterEach(async () => {
  await act(() => root?.close());
  transport.reset();
  transport.client.registry.set(localeAtom, English);
  document.body.replaceChildren();
  for (const said of Object.values(toast)) {
    said.mockClear();
  }
});
afterAll(() => GlobalRegistrator.unregister());

const wait = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    await transport.settle();
  });
const locale = () => transport.client.registry.get(localeAtom).locale;
const pickFrench = async () => {
  container.querySelector<HTMLButtonElement>("#french")?.click();
  await wait();
};

test("picking a theme keeps focus on it and applies it", async () => {
  await open();
  const dark = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Use dark theme"]'
  );
  if (!dark) {
    throw new Error("No dark theme button");
  }
  dark.focus();
  await act(async () => {
    dark.click();
    await transport.settle();
  });
  expect(document.activeElement).toBe(dark);
  expect(dark.getAttribute("aria-pressed")).toBe("true");
  expect(container.querySelectorAll('[aria-pressed="true"]')).toHaveLength(1);
  expect(document.documentElement.classList.contains("dark")).toBe(true);
});

test("a new language shows, is saved, and can be undone", async () => {
  await open();
  await pickFrench();
  expect(locale()).toBe("fr");
  expect(container.querySelector("#language")?.textContent).toContain("Langue");
  expect(transport.calls.map(({ args }) => args)).toEqual([
    { body: { locale: "fr" } },
  ]);
  toast.success.mock.calls[0]?.[1]?.action?.onClick();
  await wait();
  expect(locale()).toBe("en");
  expect(transport.calls.at(-1)?.args).toEqual({ body: { locale: "en" } });
});

test("a language the account can't keep goes back and says so", async () => {
  await open();
  transport.onCall(() => Promise.reject(new Error("offline")));
  await pickFrench();
  expect(locale()).toBe("en");
  expect(toast.error).toHaveBeenCalledTimes(1);
  expect(toast.success).not.toHaveBeenCalled();
});
