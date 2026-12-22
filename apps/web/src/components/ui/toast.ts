import { Data, Effect, Queue, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { type Translations, translationsAtom } from "@/lib/i18n";
import { onlineRetry } from "@/lib/onlineRetry";
import type { ToastStack } from "./ToastStack";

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

type ToastCommand = Data.TaggedEnum<{
  /** Its time ran out, or the person closed it. */
  Closed: { readonly id: string };
  /** The app takes it down: one, or all without an id. */
  Dismiss: { readonly id: string | undefined };
  Show: { readonly item: Notification };
}>;
const ToastCommand = Data.taggedEnum<ToastCommand>();

// The app shows toasts from plain code as well as from Effects, some before
// the page is live. They wait here for the fiber that shows them.
const commands = Effect.runSync(Queue.unbounded<ToastCommand>());
let lastId = 0;

function show(type: ToastType, title: string, options?: ToastOptions) {
  lastId += 1;
  const id = options?.id ?? `toast-${lastId}`;
  if (typeof document !== "undefined") {
    Queue.offerUnsafe(
      commands,
      ToastCommand.Show({ item: { ...options, id, title, type } })
    );
  }
  return id;
}

function dismiss(id?: string) {
  if (typeof document !== "undefined") {
    Queue.offerUnsafe(commands, ToastCommand.Dismiss({ id }));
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
 * stack's code loads with that first toast; one replaced or dismissed before
 * it arrives never shows.
 */
export const showToastsIn = Effect.fnUntraced(function* (host: HTMLElement) {
  const active = new Map<string, Notification>();
  let stack: ToastStack | undefined;

  const remove = (id: string, close: boolean) =>
    Effect.suspend(() => {
      const item = active.get(id);
      if (!item) {
        return Effect.void;
      }
      active.delete(id);
      return Effect.andThen(
        close && stack ? stack.close(id) : Effect.void,
        Effect.sync(() => item.onDismiss?.())
      );
    });
  const obey = ToastCommand.$match({
    Closed: ({ id }) => remove(id, false),
    Dismiss: ({ id }) =>
      Effect.forEach(
        id === undefined ? [...active.keys()] : [id],
        (key) => remove(key, true),
        { discard: true }
      ),
    Show: ({ item }) =>
      Effect.suspend(() => {
        active.set(item.id, item);
        return stack?.add(item) ?? Effect.void;
      }),
  });
  const obeyAll = (batch: readonly ToastCommand[]) =>
    Effect.forEach(batch, obey, { discard: true });

  while (active.size === 0) {
    yield* obeyAll(yield* Queue.takeAll(commands));
  }
  const { mountStack } = yield* Effect.tryPromise(
    () => import("./ToastStack")
  ).pipe(Effect.retry(onlineRetry));
  const closeLabel = (i18n: Translations) => i18n.t("ui")("close");
  const mounted = yield* mountStack({
    active,
    closed: (id) => Queue.offerUnsafe(commands, ToastCommand.Closed({ id })),
    dismiss,
    host,
    label: closeLabel(yield* Atom.get(translationsAtom)),
  });
  yield* obeyAll(yield* Queue.clear(commands));
  stack = mounted;
  yield* Effect.forEach([...active.values()], mounted.add, { discard: true });
  yield* Atom.toStream(translationsAtom).pipe(
    Stream.runForEach((i18n) =>
      Effect.sync(() => mounted.label(closeLabel(i18n)))
    ),
    Effect.forkScoped
  );
  return yield* Queue.takeAll(commands).pipe(
    Effect.flatMap(obeyAll),
    Effect.forever
  );
}, Effect.orDie);
