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
  const base = "size-4 shrink-0";
  const muted = cn(base, "text-(--teak-toast-muted)");
  switch (type) {
    case "success":
      return Icon(h, CircleCheck, {
        class: cn(base, "text-(--teak-toast-success)"),
      });
    case "error":
      return Icon(h, CircleX, { class: cn(base, "text-(--teak-toast-error)") });
    case "warning":
      return Icon(h, TriangleExclamationPoint, { class: muted });
    case "info":
      return Icon(h, Info, { class: muted });
    case "loading":
      return Icon(h, LoaderCircle, { class: cn(muted, "animate-spin") });
    default:
      return null;
  }
}

const ROOT_CLASS = cn(
  "focus-visible:ring-ring/50 pointer-events-auto absolute inset-x-0 bottom-0 z-[calc(1000-var(--toast-index))] mx-auto h-(--height) w-fit max-w-full origin-bottom rounded-full border border-(--teak-toast-border) bg-(--teak-toast-bg) text-(--teak-toast-text) shadow-[0_8px_24px_-6px_rgb(0_0_0/0.3),0_2px_6px_-2px_rgb(0_0_0/0.15)] outline-none select-none focus-visible:ring-[3px] has-data-[slot=toast-description]:rounded-[1.25rem]",
  "[--gap:0.5rem] [--height:var(--toast-frontmost-height,var(--toast-height))] [--offset-y:calc(var(--toast-offset-y)*-1+calc(var(--toast-index)*var(--gap)*-1)+var(--toast-swipe-movement-y,0px))] [--peek:0.5rem] [--scale:calc(max(0,1-(var(--toast-index)*0.05)))] [--shrink:calc(1-var(--scale))]",
  "[transform:translateX(var(--toast-swipe-movement-x,0px))_translateY(calc(var(--toast-swipe-movement-y,0px)-(var(--toast-index)*var(--peek))-(var(--shrink)*var(--height))))_scale(var(--scale))] [transition:transform_400ms_cubic-bezier(0.22,1,0.36,1),opacity_400ms,height_150ms]",
  "after:absolute after:top-full after:left-0 after:h-[calc(var(--gap)+1px)] after:w-full after:content-['']",
  "data-expanded:h-(--toast-height) data-expanded:[transform:translateX(var(--toast-swipe-movement-x,0px))_translateY(var(--offset-y))]",
  "data-ending-style:opacity-0 data-limited:opacity-0 data-starting-style:[transform:translateY(150%)]",
  "[&[data-ending-style]:not([data-limited]):not([data-swipe-direction])]:[transform:translateY(150%)]",
  "data-ending-style:data-[swipe-direction=down]:[transform:translateY(calc(var(--toast-swipe-movement-y,0px)+150%))]",
  "data-ending-style:data-[swipe-direction=left]:[transform:translateX(calc(var(--toast-swipe-movement-x,0px)-150%))_translateY(var(--offset-y))]",
  "data-ending-style:data-[swipe-direction=right]:[transform:translateX(calc(var(--toast-swipe-movement-x,0px)+150%))_translateY(var(--offset-y))]"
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
        .class(
          "flex h-full items-center gap-2.5 overflow-hidden py-2.5 pr-2 pl-4 text-sm leading-5 font-medium transition-opacity duration-250 data-behind:opacity-0 data-expanded:opacity-100 [&:not(:has([data-slot=toast-action],[data-slot=toast-close]))]:pr-4"
        )
        .children(
          toastIcon(h, toast.type),
          h.div
            .class("flex min-w-0 flex-col")
            .children(
              provider
                .title({ element: h.div, toast })
                .class("font-medium")
                .children(toast.title),
              toast.description &&
                provider
                  .description({ element: h.div, toast })
                  .attr("data-slot", "toast-description")
                  .class("font-normal text-(--teak-toast-text)/65")
                  .children(toast.description)
            ),
          options?.action &&
            provider
              .action({ element: h.button, toast })
              .attrs({
                "data-slot": "toast-action",
                "data-toast-id": toast.id,
              })
              .class(
                "focus-visible:ring-ring/50 ml-1 h-7 shrink-0 rounded-full bg-(--teak-toast-text)/12 px-3 text-xs font-medium text-(--teak-toast-text) outline-none hover:bg-(--teak-toast-text)/20 focus-visible:ring-[3px]"
              )
              .children(options.action.label),
          options?.closeButton &&
            provider
              .close({ element: h.button, toast })
              .attrs({
                "data-slot": "toast-close",
                "aria-label": label,
              })
              .class(
                "focus-visible:ring-ring/50 flex size-6 shrink-0 items-center justify-center rounded-full text-(--teak-toast-text)/55 outline-none hover:bg-(--teak-toast-text)/12 hover:text-(--teak-toast-text) focus-visible:ring-[3px]"
              )
              .children(Icon(h, X, { class: "size-3.5" }))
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
            h.div.class("contents").children(
              ToasterRelay(h, {}),
              provider
                .viewport(
                  h.div
                    .attr("data-slot", "toast-viewport")
                    .class(
                      "pointer-events-none fixed inset-auto bottom-4 left-(--teak-toaster-center) z-[1000] m-0 w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 overflow-visible border-0 bg-transparent p-0 transition-[left] duration-200 ease-linear outline-none md:bottom-6"
                    )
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
