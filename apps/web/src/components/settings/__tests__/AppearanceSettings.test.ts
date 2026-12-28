import { afterAll, afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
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
const open = Effect.fnUntraced(function* () {
  const view = draw(AppearanceSettings, {});
  container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderHtml(view, transport.client);
  yield* act(() => {
    root = openPage(container, transport.client, view);
    root.show(view, draw(PickFrench, {}));
  });
  yield* act(transport.settle);
});
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      transport.reset();
      transport.client.registry.set(localeAtom, English);
      document.body.replaceChildren();
      for (const said of Object.values(toast)) {
        said.mockClear();
      }
    })
  )
);
afterAll(() => GlobalRegistrator.unregister());

const wait = () =>
  act(() =>
    Effect.gen(function* () {
      yield* Effect.sleep(100);
      yield* transport.settle();
    })
  );
const locale = () => transport.client.registry.get(localeAtom).locale;
const pickFrench = Effect.fnUntraced(function* () {
  container.querySelector<HTMLButtonElement>("#french")?.click();
  yield* wait();
});

it.live("picking a theme keeps focus on it and applies it", () =>
  Effect.gen(function* () {
    yield* open();
    const dark = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Use dark theme"]'
    );
    if (!dark) {
      throw new Error("No dark theme button");
    }
    dark.focus();
    yield* act(() =>
      Effect.gen(function* () {
        dark.click();
        yield* transport.settle();
      })
    );
    expect(document.activeElement).toBe(dark);
    expect(dark.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelectorAll('[aria-pressed="true"]')).toHaveLength(1);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  })
);

it.live("a new language shows, is saved, and can be undone", () =>
  Effect.gen(function* () {
    yield* open();
    yield* pickFrench();
    expect(locale()).toBe("fr");
    expect(container.querySelector("#language")?.textContent).toContain(
      "Langue"
    );
    expect(transport.calls.map(({ args }) => args)).toEqual([
      { body: { locale: "fr" } },
    ]);
    toast.success.mock.calls[0]?.[1]?.action?.onClick();
    yield* wait();
    expect(locale()).toBe("en");
    expect(transport.calls.at(-1)?.args).toEqual({ body: { locale: "en" } });
  })
);

it.live("a language the account can't keep goes back and says so", () =>
  Effect.gen(function* () {
    yield* open();
    transport.onCall(() => Effect.fail(new Error("offline")));
    yield* pickFrench();
    expect(locale()).toBe("en");
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
  })
);
