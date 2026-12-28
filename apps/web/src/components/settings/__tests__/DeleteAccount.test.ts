import { afterAll, afterEach, beforeEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

GlobalRegistrator.register({ url: "http://localhost:3000" });

const signedOut = mock(() => undefined);
mock.module("@/lib/sign-out-client", () => ({
  signOut: Effect.sync(signedOut),
}));
const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { DeleteAccount } = await import("../DeleteAccount");

let root: Page;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      root = openPage(
        document.body.appendChild(document.createElement("div")),
        transport.client
      );
      yield* act(() => root.show(draw(DeleteAccount, {})));
      yield* click("Delete your account");
    })
  )
);
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root.close());
      transport.reset();
      signedOut.mockClear();
      document.body.replaceChildren();
    })
  )
);
afterAll(() => GlobalRegistrator.unregister());

const button = (name: string) => {
  const found = [...document.querySelectorAll("button")].find(
    ({ textContent }) => textContent?.trim() === name
  );
  if (!found) {
    throw new Error(`No button named ${name}`);
  }
  return found;
};
const click = (name: string) =>
  act(() =>
    Effect.gen(function* () {
      button(name).click();
      yield* transport.settle();
    })
  );
const field = () => {
  const found = document.querySelector<HTMLInputElement>("#deleteConfirm");
  if (!found) {
    throw new Error("No confirmation field");
  }
  return found;
};
const type = (value: string) =>
  act(() =>
    Effect.gen(function* () {
      field().value = value;
      field().dispatchEvent(new Event("input", { bubbles: true }));
      yield* transport.settle();
    })
  );
const submit = () =>
  act(() =>
    Effect.gen(function* () {
      field().form?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
      yield* transport.settle();
    })
  );

it.live("reopening the dialog starts with an empty confirmation", () =>
  Effect.gen(function* () {
    expect(field().value).toBe("");
    expect(field().getAttribute("placeholder")).toBeNull();
    yield* type("delete acc");
    expect(button("Delete account").disabled).toBe(true);
    yield* click("Cancel");
    yield* click("Delete your account");
    expect(field().value).toBe("");
  })
);

it.live("only the exact phrase deletes, once, then signs out", () =>
  Effect.gen(function* () {
    let finish: () => void = () => undefined;
    transport.onCall(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(null);
        })
    );
    yield* type("delete account now");
    yield* submit();
    expect(transport.calls).toEqual([]);
    yield* type(" DELETE ACCOUNT ");
    expect(button("Delete account").disabled).toBe(false);
    yield* submit();
    yield* submit();
    expect(transport.calls.map(({ path }) => path)).toEqual(["deleteMe"]);
    expect(signedOut).not.toHaveBeenCalled();
    yield* act(() =>
      Effect.gen(function* () {
        finish();
        yield* transport.settle();
      })
    );
    expect(signedOut).toHaveBeenCalledTimes(1);
  })
);

it.live(
  "a refused deletion says so, doesn't sign out, and can be tried again",
  () =>
    Effect.gen(function* () {
      transport.onCall(() => Effect.fail(new Error("Temporary failure")));
      yield* type("delete account");
      yield* submit();
      expect(document.querySelector('[role="alert"]')?.textContent).toContain(
        "Something went wrong while deleting your account."
      );
      expect(signedOut).not.toHaveBeenCalled();
      expect(button("Delete account").disabled).toBe(false);
      // Opened again, it starts without the last attempt's error.
      yield* click("Cancel");
      yield* click("Delete your account");
      expect(document.querySelector('[role="alert"]')).toBeNull();
    })
);
