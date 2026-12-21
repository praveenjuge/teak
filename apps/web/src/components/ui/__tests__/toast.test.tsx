import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { toast, Toaster } = await import("../toast");
afterAll(() => GlobalRegistrator.unregister());

// A closed toast leaves the stack once its exit has run: a frame later, on an
// Effect fiber happy-dom doesn't wait for. Settle until the check holds.
const settleUntil = async (check: () => boolean) => {
  for (let round = 0; round < 50 && !check(); round++) {
    await window.happyDOM.waitUntilComplete();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

test("pending uploads, replacement, cancelable undo and cleanup", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(() => root.render(<Toaster />));
  const id = toast.loading("Uploading", { dismissible: false });
  toast.dismiss(toast("Transient"));
  const settle = () => window.happyDOM.waitUntilComplete();
  await import("../ToastStack");
  await settle();
  const group = host.querySelector('[role="group"]');
  expect(group?.textContent).toBe("Uploading");
  expect(group?.hasAttribute("data-swipe-ignore")).toBe(true);
  let actions = 0;
  let dismissals = 0;
  toast.success("Uploaded", {
    id,
    duration: Number.POSITIVE_INFINITY,
    description: "Two files",
    action: {
      label: "Undo",
      onClick(event) {
        actions++;
        if (actions === 1) {
          event.preventDefault();
        }
      },
    },
    onDismiss: () => {
      dismissals++;
    },
  });
  await settle();
  expect(host.querySelector('[role="group"]')).toBe(group);
  expect(group?.hasAttribute("data-swipe-ignore")).toBe(false);
  expect(group?.textContent).toBe("UploadedTwo filesUndo");
  const undo = host.querySelector("button");
  undo?.click();
  await settle();
  expect(actions).toBe(1);
  expect(dismissals).toBe(0);
  undo?.click();
  await settle();
  expect(actions).toBe(2);
  expect(dismissals).toBe(1);
  toast.dismiss(id);
  expect(dismissals).toBe(1);
  toast.info("Offline", {
    closeButton: true,
    duration: Number.POSITIVE_INFINITY,
    onDismiss: () => {
      dismissals++;
    },
  });
  await settle();
  host.querySelector<HTMLButtonElement>("[data-slot=toast-close]")?.click();
  await settle();
  expect(dismissals).toBe(2);
  toast("Last", {
    duration: Number.POSITIVE_INFINITY,
    onDismiss: () => {
      dismissals++;
    },
  });
  await settle();
  await act(() => root.unmount());
  toast.dismiss();
  expect(dismissals).toBe(2);
  host.remove();
});

test("the stack limits visible groups and resumes after a timeout", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(() => root.render(<Toaster />));
  for (const title of ["One", "Two", "Three"]) {
    toast(title, { duration: Number.POSITIVE_INFINITY });
  }
  let expired = false;
  const id = toast.loading("Four");
  await import("../ToastStack");
  await window.happyDOM.waitUntilComplete();
  expect(host.querySelector("[role=group][inert]")?.textContent).toBe("One");
  toast.success("Done", {
    id,
    duration: 20,
    onDismiss: () => {
      expired = true;
    },
  });
  await settleUntil(
    () => expired && host.querySelectorAll("[role=group]").length === 3
  );
  expect(expired).toBe(true);
  expect(host.querySelector("[role=group][inert]")).toBeNull();
  expect(host.querySelectorAll("[role=group]")).toHaveLength(3);
  toast.dismiss();
  await settleUntil(() => host.querySelectorAll("[role=group]").length === 0);
  expect(host.querySelectorAll("[role=group]")).toHaveLength(0);
  await act(() => root.unmount());
  host.remove();
});
