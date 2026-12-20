import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { DeleteAccountDialog } = await import("../DeleteAccountDialog");

let root: Root | undefined;

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const onDelete = mock(() => Effect.void);
const render = (open: boolean, loading = false, error: string | null = null) =>
  act(() =>
    root?.render(
      <DeleteAccountDialog
        error={error}
        loading={loading}
        onDelete={onDelete}
        onOpenChange={() => undefined}
        open={open}
      />
    )
  );

const field = () =>
  document.querySelector<HTMLInputElement>("#deleteConfirm") as
    | HTMLInputElement
    | undefined;

async function type(value: string) {
  const input = field();
  if (!input) {
    throw new Error("No confirmation field");
  }
  await act(() => {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const deleteButton = () =>
  [...document.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === "Delete account"
  );

test("reopening the dialog starts with an empty confirmation", async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await render(true);
  await type("delete acc");
  expect(field()?.value).toBe("delete acc");

  await render(false);
  await render(true);

  expect(field()?.value).toBe("");
  expect(deleteButton()?.disabled).toBe(true);
});

test("the empty field doesn't look filled in", async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await render(true);

  expect(field()?.value).toBe("");
  expect(field()?.getAttribute("placeholder") ?? "").not.toContain(
    "delete account"
  );
  await type("Delete Account");
  expect(deleteButton()?.disabled).toBe(false);
});

test("direct submit still checks the phrase and ignores a pending deletion", async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await render(true);
  const submit = () =>
    act(() => {
      field()?.form?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
  await type("delete account now");
  await submit();
  expect(onDelete).not.toHaveBeenCalled();
  await type(" DELETE ACCOUNT ");
  await submit();
  expect(onDelete).toHaveBeenCalledTimes(1);
  await render(true, true);
  await submit();
  expect(onDelete).toHaveBeenCalledTimes(1);
  await render(true, false, "Temporary failure");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Temporary failure"
  );
  expect(deleteButton()?.disabled).toBe(false);
});
