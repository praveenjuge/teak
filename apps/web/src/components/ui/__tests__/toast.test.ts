import { afterAll, expect } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

GlobalRegistrator.register({ url: "http://localhost:3000" });
const { showToastsIn, toast } = await import("../toast");
const { runInScope } = await import("@/lib/scoped");

const showIn = (host: HTMLElement) => {
  const close = runInScope(
    showToastsIn(host).pipe(
      Effect.forkScoped,
      Effect.provideService(AtomRegistry.AtomRegistry, AtomRegistry.make())
    )
  );
  // The stack ends on its own fiber, just after its Scope.
  return () => {
    close();
    return Bun.sleep(0);
  };
};
afterAll(() => GlobalRegistrator.unregister());

// The stack mounts, updates and drops toasts on Effect fibers happy-dom
// doesn't wait for, so a check waits for its outcome, up to two seconds.
const eventually = Effect.fnUntraced(function* (check: () => void) {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    yield* Effect.promise(() => window.happyDOM.waitUntilComplete());
    try {
      check();
      return;
    } catch {
      yield* Effect.sleep(5);
    }
  }
  check();
});

it.live("pending uploads, replacement, cancelable undo and cleanup", () =>
  Effect.gen(function* () {
    const host = document.body.appendChild(document.createElement("div"));
    const stop = showIn(host);
    const id = toast.loading("Uploading", { dismissible: false });
    toast.dismiss(toast("Transient"));
    const settle = () => window.happyDOM.waitUntilComplete();
    yield* Effect.promise(() => import("../ToastStack"));
    yield* eventually(() =>
      expect(host.querySelector('[role="group"]')?.textContent).toBe(
        "Uploading"
      )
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
    yield* eventually(() =>
      expect(group?.textContent).toBe("UploadedTwo filesUndo")
    );
    expect(host.querySelector('[role="group"]')).toBe(group);
    expect(group?.hasAttribute("data-swipe-ignore")).toBe(false);
    const undo = host.querySelector("button");
    undo?.click();
    yield* eventually(() => expect(actions).toBe(1));
    yield* Effect.promise(() => settle());
    expect(dismissals).toBe(0);
    undo?.click();
    yield* eventually(() => expect(dismissals).toBe(1));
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
    yield* eventually(() => expect(close()).not.toBeNull());
    close()?.click();
    yield* eventually(() => expect(dismissals).toBe(2));
    toast("Last", {
      duration: Number.POSITIVE_INFINITY,
      onDismiss: () => {
        dismissals++;
      },
    });
    yield* Effect.promise(() => settle());
    yield* Effect.promise(() => stop());
    toast.dismiss();
    expect(dismissals).toBe(2);
    host.remove();
  })
);

it.live("the stack limits visible groups and resumes after a timeout", () =>
  Effect.gen(function* () {
    const host = document.body.appendChild(document.createElement("div"));
    const stop = showIn(host);
    for (const title of ["One", "Two", "Three"]) {
      toast(title, { duration: Number.POSITIVE_INFINITY });
    }
    let expired = false;
    const id = toast.loading("Four");
    yield* Effect.promise(() => import("../ToastStack"));
    yield* eventually(() =>
      expect(host.querySelector("[role=group][inert]")?.textContent).toBe("One")
    );
    toast.success("Done", {
      id,
      duration: 20,
      onDismiss: () => {
        expired = true;
      },
    });
    yield* eventually(() => {
      expect(expired).toBe(true);
      expect(host.querySelectorAll("[role=group]")).toHaveLength(3);
    });
    expect(host.querySelector("[role=group][inert]")).toBeNull();
    toast.dismiss();
    yield* eventually(() =>
      expect(host.querySelectorAll("[role=group]")).toHaveLength(0)
    );
    yield* Effect.promise(() => stop());
    host.remove();
  })
);
