import { afterAll, afterEach, beforeEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Deferred, Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

GlobalRegistrator.register({ url: "http://localhost:3000" });

const { act, openPage, renderHtml, draw } =
  await import("@/__tests__/helpers/page");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { loadMessages } = await import("@teak/shared/i18n");
const { localeAtom } = await import("@/lib/localeAtom");
const { accountQueries } = await import("@/lib/queries/account");
const { EmailSection } = await import("../EmailSection");

const ADDRESS = "save@in.teakvault.com";
const on = {
  address: ADDRESS,
  enabled: true,
  lastReceivedAt: null as number | null,
  sender: "ada@example.com",
  senderVerified: true,
};
const off = { ...on, enabled: false };
const view = draw(EmailSection, {});

let root: Page | undefined;
let container: HTMLElement;
let copied: ReturnType<typeof mock>;

beforeEach(() => {
  copied = mock(() => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: copied },
  });
});
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      transport.reset();
      document.body.replaceChildren();
    })
  )
);
afterAll(() => GlobalRegistrator.unregister());

/** The server's HTML for `state`, then the live page over it. */
const open = Effect.fnUntraced(function* (state: typeof on | null | undefined) {
  if (state !== undefined) {
    transport.seed("getEmailSaving", state);
    transport.client.setQueryData(accountQueries.emailSaving().queryKey, state);
  }
  container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderHtml(view, transport.client);
  const html = container.textContent;
  yield* act(() => {
    root = openPage(container, transport.client, view);
  });
  yield* act(transport.settle);
  return html;
});
const emailSwitch = () => {
  const found = container.querySelector<HTMLButtonElement>('[role="switch"]');
  if (!found) {
    throw new Error("No Save by email switch");
  }
  return found;
};
const click = (element: HTMLElement) =>
  act(() =>
    Effect.gen(function* () {
      element.click();
      yield* transport.settle();
    })
  );

it.live("the server renders what the store holds, and the page keeps it", () =>
  Effect.gen(function* () {
    const html = yield* open({ ...on, lastReceivedAt: Date.now() - 180_000 });
    expect(html).toContain(ADDRESS);
    // The server's clock isn't the browser's, so it leaves relative time out.
    expect(html).not.toContain("3 minutes ago");
    expect(container.textContent).toContain("3 minutes ago");
    expect(emailSwitch().getAttribute("aria-checked")).toBe("true");
  })
);

it.live("loads the setting itself when nothing did", () =>
  Effect.gen(function* () {
    yield* open(undefined);
    expect(container.querySelector('[role="switch"]')).toBeNull();
    yield* act(() => transport.reply("getEmailSaving", off));
    expect(emailSwitch().getAttribute("aria-label")).toBe("Save by email");
    expect(emailSwitch().getAttribute("aria-checked")).toBe("false");
  })
);

it.live("the switch turns it on once, however often it's clicked", () =>
  Effect.gen(function* () {
    let finish: () => void = () => undefined;
    transport.onCall(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(on);
        })
    );
    yield* open(off);
    expect(container.textContent).not.toContain(ADDRESS);
    yield* click(emailSwitch());
    yield* click(emailSwitch());
    expect(transport.calls).toEqual([
      {
        kind: "mutation",
        path: "setEmailSaving",
        args: { body: { enabled: true } },
      },
    ]);
    expect(emailSwitch().disabled).toBe(true);
    transport.seed("getEmailSaving", on);
    yield* act(() =>
      Effect.gen(function* () {
        finish();
        yield* transport.settle();
      })
    );
    expect(emailSwitch().disabled).toBe(false);
    expect(container.textContent).toContain(ADDRESS);
  })
);

it.live("a write carries on after its page closes", () =>
  Effect.gen(function* () {
    const answer = yield* Deferred.make<typeof on>();
    let landed = false;
    transport.onCall(() =>
      Effect.tap(Deferred.await(answer), () =>
        Effect.sync(() => {
          landed = true;
        })
      )
    );
    yield* open(off);
    yield* click(emailSwitch());
    yield* act(() => root?.close());
    yield* Deferred.succeed(answer, on);
    yield* transport.settle();
    expect(landed).toBe(true);
  })
);

it.live("a refused change says so and can be tried again", () =>
  Effect.gen(function* () {
    transport.onCall(() => Effect.fail(new Error("Fixture outage")));
    yield* open(off);
    yield* click(emailSwitch());
    expect(container.querySelector('[role="alert"]')?.textContent).toBeTruthy();
    expect(emailSwitch().disabled).toBe(false);
  })
);

it.live(
  "off with an unverified sign-in email: says to verify it, and the switch is disabled",
  () =>
    Effect.gen(function* () {
      yield* open({ ...off, senderVerified: false });
      expect(container.textContent).toContain(
        "Verify your sign-in email, ada@example.com, to turn this on."
      );
      expect(emailSwitch().disabled).toBe(true);
      yield* click(emailSwitch());
      expect(transport.calls).toEqual([]);
    })
);

it.live(
  "on with an unverified sign-in email: says mail isn't saved, and the switch still turns it off",
  () =>
    Effect.gen(function* () {
      yield* open({ ...on, senderVerified: false });
      expect(container.textContent).toContain(
        "Mail isn't saved until you verify your sign-in email, ada@example.com."
      );
      expect(container.textContent).not.toContain("Send from");
      yield* click(emailSwitch());
      expect(transport.calls[0]?.args).toEqual({ body: { enabled: false } });
    })
);

it.live("Copy copies the address", () =>
  Effect.gen(function* () {
    yield* open(on);
    const button = container.querySelector<HTMLButtonElement>(
      '[aria-label="Copy address"], [data-slot="button"]'
    );
    yield* click(button as HTMLButtonElement);
    expect(copied).toHaveBeenCalledWith(ADDRESS);
  })
);

it.live("a language change re-renders it in that language", () =>
  Effect.gen(function* () {
    yield* open(on);
    const messages = yield* Effect.promise(() => loadMessages("de"));
    yield* act(() =>
      transport.client.registry.set(localeAtom, { locale: "de", messages })
    );
    expect(emailSwitch().getAttribute("aria-label")).toBe(
      "Per E-Mail speichern"
    );
    yield* act(() =>
      transport.client.registry.set(localeAtom, { locale: "en", messages: {} })
    );
  })
);
