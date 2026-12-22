import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { toast, Toaster } = await import("../toast");
afterAll(() => GlobalRegistrator.unregister());

// The stack mounts, updates and drops toasts on Effect fibers happy-dom
// doesn't wait for, so a check waits for its outcome, up to two seconds.
const eventually = async (check: () => void) => {
  const deadline = Date.now() + 2000;
  while (true) {
    await window.happyDOM.waitUntilComplete();
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() > deadline) {
        throw error;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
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
  await eventually(() =>
    expect(host.querySelector('[role="group"]')?.textContent).toBe("Uploading")
  );
  const group = host.querySelector('[role="group"]');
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
  await eventually(() =>
    expect(group?.textContent).toBe("UploadedTwo filesUndo")
  );
  expect(host.querySelector('[role="group"]')).toBe(group);
  expect(group?.hasAttribute("data-swipe-ignore")).toBe(false);
  const undo = host.querySelector("button");
  undo?.click();
  await eventually(() => expect(actions).toBe(1));
  await settle();
  expect(dismissals).toBe(0);
  undo?.click();
  await eventually(() => expect(dismissals).toBe(1));
  expect(actions).toBe(2);
  toast.dismiss(id);
  expect(dismissals).toBe(1);
  toast.info("Offline", {
    closeButton: true,
    duration: Number.POSITIVE_INFINITY,
    onDismiss: () => {
      dismissals++;
    },
  });
  const close = () =>
    host.querySelector<HTMLButtonElement>("[data-slot=toast-close]");
  await eventually(() => expect(close()).not.toBeNull());
  close()?.click();
  await eventually(() => expect(dismissals).toBe(2));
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
  await eventually(() =>
    expect(host.querySelector("[role=group][inert]")?.textContent).toBe("One")
  );
  toast.success("Done", {
    id,
    duration: 20,
    onDismiss: () => {
      expired = true;
    },
  });
  await eventually(() => {
    expect(expired).toBe(true);
    expect(host.querySelectorAll("[role=group]")).toHaveLength(3);
  });
  expect(host.querySelector("[role=group][inert]")).toBeNull();
  toast.dismiss();
  await eventually(() =>
    expect(host.querySelectorAll("[role=group]")).toHaveLength(0)
  );
  await act(() => root.unmount());
  host.remove();
});
