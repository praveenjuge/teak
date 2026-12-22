import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const signedOut = mock(() => undefined);
mock.module("@/lib/sign-out-client", () => ({
  signOut: Effect.sync(signedOut),
}));
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { EffectView } = await import("@/__tests__/helpers/EffectView");
const { DeleteAccount } = await import("../DeleteAccount");

let root: Root;

beforeEach(async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(() =>
    root.render(
      <transport.Provider>
        <EffectView component={DeleteAccount} props={{}} />
      </transport.Provider>
    )
  );
  await click("Delete your account");
});
afterEach(async () => {
  await act(() => root.unmount());
  transport.reset();
  signedOut.mockClear();
  document.body.replaceChildren();
});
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
  act(async () => {
    button(name).click();
    await transport.settle();
  });
const field = () => {
  const found = document.querySelector<HTMLInputElement>("#deleteConfirm");
  if (!found) {
    throw new Error("No confirmation field");
  }
  return found;
};
const type = (value: string) =>
  act(async () => {
    field().value = value;
    field().dispatchEvent(new Event("input", { bubbles: true }));
    await transport.settle();
  });
const submit = () =>
  act(async () => {
    field().form?.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true })
    );
    await transport.settle();
  });

test("reopening the dialog starts with an empty confirmation", async () => {
  expect(field().value).toBe("");
  expect(field().getAttribute("placeholder")).toBeNull();
  await type("delete acc");
  expect(button("Delete account").disabled).toBe(true);
  await click("Cancel");
  await click("Delete your account");
  expect(field().value).toBe("");
});

test("only the exact phrase deletes, once, then signs out", async () => {
  let finish: () => void = () => undefined;
  transport.onCall(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(null);
      })
  );
  await type("delete account now");
  await submit();
  expect(transport.calls).toEqual([]);
  await type(" DELETE ACCOUNT ");
  expect(button("Delete account").disabled).toBe(false);
  await submit();
  await submit();
  expect(transport.calls.map(({ path }) => path)).toEqual(["deleteMe"]);
  expect(signedOut).not.toHaveBeenCalled();
  await act(async () => {
    finish();
    await transport.settle();
  });
  expect(signedOut).toHaveBeenCalledTimes(1);
});

test("a refused deletion says so, doesn't sign out, and can be tried again", async () => {
  transport.onCall(() => Promise.reject(new Error("Temporary failure")));
  await type("delete account");
  await submit();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Something went wrong while deleting your account."
  );
  expect(signedOut).not.toHaveBeenCalled();
  expect(button("Delete account").disabled).toBe(false);
  // Opened again, it starts without the last attempt's error.
  await click("Cancel");
  await click("Delete your account");
  expect(document.querySelector('[role="alert"]')).toBeNull();
});
