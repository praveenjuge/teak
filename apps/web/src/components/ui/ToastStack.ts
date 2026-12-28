import { Context, Effect, Layer, Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as BrowserHost from "effect/ui/html/BrowserHost";
import * as Html from "effect/ui/html/Html";
import {
  type ToastItem,
  ToastProvider,
  ToastProviderEvents,
} from "effect/ui/kit/Toast";
import { Toaster, ToasterRelay } from "effect/ui/kit/Toaster";
import {
  CircleCheck,
  CircleX,
  Info,
  LoaderCircle,
  TriangleExclamationPoint,
  X,
} from "vadivam";
import { listen } from "@/lib/scoped";
import { cn } from "@/lib/utils";
import { Icon } from "./Icon";
import type { Notification } from "./toast";

function toastIcon<M>(h: Html.H<M>, type?: string) {
  const base = "icon-md no-shrink";
  const muted = cn(base, "toast-icon");
  switch (type) {
    case "success":
      return Icon(h, CircleCheck, {
        class: cn(base, "toast-icon-success"),
      });
    case "error":
      return Icon(h, CircleX, { class: cn(base, "toast-icon-error") });
    case "warning":
      return Icon(h, TriangleExclamationPoint, { class: muted });
    case "info":
      return Icon(h, Info, { class: muted });
    case "loading":
      return Icon(h, LoaderCircle, { class: cn(muted, "spin") });
    default:
      return null;
  }
}

const ROOT_CLASS = cn(
  "toast",
  "toast-vars",
  "toast-motion",
  "toast-gap",
  "toast-expanded",
  "toast-hidden",
  "toast-leaving",
  "toast-swiped-down",
  "toast-swiped-left",
  "toast-swiped-right"
);

function renderToast(
  h: Html.H<ToastProviderEvents>,
  provider: Component.Headless.Parts<typeof ToastProvider>,
  toast: ToastItem,
  options: Notification | undefined,
  label: string
) {
  return provider
    .root({ element: h.div.class(ROOT_CLASS), toast })
    .attrs({
      "data-slot": "toast",
      role: "group",
      "aria-modal": undefined,
      "data-swipe-ignore": options?.dismissible === false ? "" : undefined,
    })
    .children(
      provider
        .content({ element: h.div, toast })
        .class("toast-content")
        .children(
          toastIcon(h, toast.type),
          h.div
            .class("column")
            .children(
              provider
                .title({ element: h.div, toast })
                .class("medium")
                .children(toast.title),
              toast.description &&
                provider
                  .description({ element: h.div, toast })
                  .attr("data-slot", "toast-description")
                  .class("toast-description")
                  .children(toast.description)
            ),
          options?.action &&
            provider
              .action({ element: h.button, toast })
              .attrs({
                "data-slot": "toast-action",
                "data-toast-id": toast.id,
              })
              .class("toast-action")
              .children(options.action.label),
          options?.closeButton &&
            provider
              .close({ element: h.button, toast })
              .attrs({
                "data-slot": "toast-close",
                "aria-label": label,
              })
              .class("toast-close")
              .children(Icon(h, X, { class: "icon-sm" }))
        )
    );
}

export interface ToastStack {
  /** Shows a toast, or changes the one with its id. */
  readonly add: (item: Notification) => Effect.Effect<unknown>;
  readonly close: (id: string) => Effect.Effect<unknown>;
  readonly label: (text: string) => void;
}

export function mountStack({
  active,
  closed,
  dismiss,
  host,
  label,
}: {
  readonly active: ReadonlyMap<string, Notification>;
  /** Its time ran out, or the person closed it. */
  readonly closed: (id: string) => void;
  readonly dismiss: (id: string) => void;
  readonly host: HTMLElement;
  readonly label: string;
}) {
  return Effect.gen(function* () {
    const context = yield* Layer.build(Toaster.layer);
    const service = Context.get(context, Toaster);
    const Stack = Html.component({
      name: "ToastStack",
      props: Schema.Struct({ label: Schema.String }),
      model: Schema.Null,
      message: ToastProviderEvents,
      events: ToastProviderEvents,
    }).make({
      init: () => null,
      update: ($, event) => $.emit(event),
      view: (h) =>
        ToastProvider(h, {
          props: { timeout: 4000, swipeDirections: ["down", "left", "right"] },
          onEmit: { Dismissed: (event) => event },
          view: (provider) =>
            h.div.class("no-box").children(
              ToasterRelay(h, {}),
              provider
                .viewport(
                  h.div
                    .attr("data-slot", "toast-viewport")
                    .class("toast-viewport")
                )
                .children(
                  provider.toasts.map((toast) => {
                    const options = active.get(toast.id);
                    return renderToast(
                      h,
                      provider,
                      toast,
                      options,
                      h.props.label
                    );
                  })
                )
            ),
        }),
    });
    const root = yield* BrowserHost.mountEffect(
      Component.provide(Stack, Layer.succeed(Toaster, service)),
      { label },
      host,
      {
        head: false,
        onEmit: ({ id }) => closed(id),
      }
    );
    // Action handlers need the original cancelable click to keep a toast open.
    yield* listen<HTMLElement, MouseEvent>(host, "click", (event) => {
      const id =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("[data-toast-id]")?.dataset
              .toastId
          : undefined;
      if (id === undefined) {
        return;
      }
      const action = active.get(id)?.action;
      if (!action) {
        return;
      }
      action.onClick(event);
      if (!event.defaultPrevented) {
        dismiss(id);
      }
    });
    const stack: ToastStack = {
      add: ({ id, title, description, type, duration }) =>
        service.add({
          id,
          title,
          description,
          type,
          timeout:
            duration === undefined || Number.isFinite(duration) ? duration : 0,
        }),
      close: service.close,
      label: (text) => root.setProps({ label: text }),
    };
    return stack;
  });
}
