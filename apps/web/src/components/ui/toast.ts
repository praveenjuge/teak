import { Effect, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { type Translations, translationsAtom } from "@/lib/i18n";
import { onlineRetry } from "@/lib/onlineRetry";

type ToastType =
  | "default"
  | "error"
  | "info"
  | "loading"
  | "success"
  | "warning";

export interface ToastOptions {
  /** Runs, then closes the toast unless it calls `preventDefault()`. */
  action?: {
    label: string;
    onClick: (event: MouseEvent) => void;
  };
  closeButton?: boolean;
  description?: string;
  /** Swiping it away; off for toasts that must stay, like an upload's. */
  dismissible?: boolean;
  duration?: number;
  id?: string;
  onDismiss?: () => void;
}

export interface Notification extends ToastOptions {
  id: string;
  title: string;
  type: ToastType;
}

interface Stack {
  add: (item: Notification) => void;
  close: (id: string) => void;
  label: (text: string) => void;
}

// Synchronous callers can replace or dismiss pending messages even before
// the first notification finishes loading the renderer.
const active = new Map<string, Notification>();
let stack: Stack | undefined;
let wake: (() => void) | undefined;
let lastId = 0;

function show(type: ToastType, title: string, options?: ToastOptions) {
  lastId += 1;
  const id = options?.id ?? `toast-${lastId}`;
  if (typeof document !== "undefined") {
    const item = { ...options, id, title, type };
    active.set(id, item);
    stack?.add(item);
    wake?.();
  }
  return id;
}

function remove(id: string, programmatic: boolean) {
  const item = active.get(id);
  if (!item) {
    return;
  }
  active.delete(id);
  if (programmatic) {
    stack?.close(id);
  }
  item.onDismiss?.();
}

function dismiss(id?: string) {
  if (id === undefined) {
    for (const key of [...active.keys()]) {
      remove(key, true);
    }
  } else {
    remove(id, true);
  }
}

export const toast = Object.assign(
  (message: string, options?: ToastOptions) =>
    show("default", message, options),
  {
    dismiss,
    error: (message: string, options?: ToastOptions) =>
      show("error", message, options),
    info: (message: string, options?: ToastOptions) =>
      show("info", message, options),
    loading: (message: string, options?: ToastOptions) =>
      show("loading", message, options),
    success: (message: string, options?: ToastOptions) =>
      show("success", message, options),
    warning: (message: string, options?: ToastOptions) =>
      show("warning", message, options),
  }
);

/**
 * Shows toasts in `host`, a live region the page always holds, so a screen
 * reader finds it even when a dialog opens before the first toast. The
 * stack's code loads with that first toast.
 */
export const showToastsIn = Effect.fnUntraced(function* (host: HTMLElement) {
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      stack = undefined;
      wake = undefined;
      active.clear();
    })
  );
  if (!active.size) {
    yield* Effect.callback<void>((resume) => {
      wake = () => {
        wake = undefined;
        resume(Effect.void);
      };
    });
  }
  const { mountStack } = yield* Effect.tryPromise(
    () => import("./ToastStack")
  ).pipe(Effect.retry(onlineRetry));
  const closeLabel = (i18n: Translations) => i18n.t("ui")("close");
  const mounted = yield* mountStack(
    host,
    closeLabel(yield* Atom.get(translationsAtom)),
    active,
    (id) => remove(id, false),
    dismiss
  );
  stack = mounted;
  for (const item of active.values()) {
    mounted.add(item);
  }
  yield* Atom.toStream(translationsAtom).pipe(
    Stream.runForEach((i18n) =>
      Effect.sync(() => mounted.label(closeLabel(i18n)))
    )
  );
}, Effect.orDie);
