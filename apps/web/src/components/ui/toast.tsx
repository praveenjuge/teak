import { Toast as ToastPrimitive } from "@base-ui/react/toast";
import { useTranslations } from "@teak/i18n/react";
import type { MouseEvent, ReactNode } from "react";
import {
  CircleCheckIcon,
  CircleXIcon,
  InfoIcon,
  LoaderCircleIcon,
  TriangleExclamationPointIcon,
  XIcon,
} from "vadivam-react";

import { cn } from "../../lib/utils";

// Teak's toasts, on Base UI's Toast. `toast()` keeps the call shape the app
// has always used (a message, then `id`, `description`, `duration`, `action`,
// `closeButton`, `dismissible`, `onDismiss`), so callers don't know what
// draws them. A toast added again with the same `id` updates in place.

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
    label: ReactNode;
    onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  };
  closeButton?: boolean;
  description?: ReactNode;
  /** Swiping it away; off for toasts that must stay, like an upload's. */
  dismissible?: boolean;
  /** Milliseconds; `Infinity` keeps it until it's closed. */
  duration?: number;
  id?: string;
  /** Called when the toast closes, however it closes. */
  onDismiss?: () => void;
}

interface ToastData {
  closeButton: boolean;
  dismissible: boolean;
}

const DEFAULT_DURATION_MS = 4000;

const manager = ToastPrimitive.createToastManager<ToastData>();

let lastId = 0;

const show = (
  type: ToastType,
  message: ReactNode,
  {
    action,
    closeButton = false,
    description,
    dismissible = true,
    duration,
    id,
    onDismiss,
  }: ToastOptions = {}
): string => {
  lastId += 1;
  const toastId = id ?? `toast-${lastId}`;
  // Every field is set, even to `undefined`: an update merges over the toast
  // it replaces, and a loading toast turned success must lose its spinner.
  manager.add({
    actionProps: action
      ? {
          children: action.label,
          onClick: (event) => {
            action.onClick(event);
            if (!event.defaultPrevented) {
              manager.close(toastId);
            }
          },
        }
      : undefined,
    data: { closeButton, dismissible },
    description,
    id: toastId,
    onClose: onDismiss,
    // Polite for every toast, errors too: a high-priority one is also
    // copied into a hidden alert, so its text would be on the page twice.
    priority: "low",
    timeout: duration === undefined || Number.isFinite(duration) ? duration : 0,
    title: message,
    type,
  });
  return toastId;
};

export const toast = Object.assign(
  (message: ReactNode, options?: ToastOptions) =>
    show("default", message, options),
  {
    dismiss: (id?: string) => manager.close(id),
    error: (message: ReactNode, options?: ToastOptions) =>
      show("error", message, options),
    info: (message: ReactNode, options?: ToastOptions) =>
      show("info", message, options),
    loading: (message: ReactNode, options?: ToastOptions) =>
      show("loading", message, options),
    success: (message: ReactNode, options?: ToastOptions) =>
      show("success", message, options),
    warning: (message: ReactNode, options?: ToastOptions) =>
      show("warning", message, options),
  }
);

const ToastIcon = ({ type }: { type: string | undefined }) => {
  const className = "size-4 shrink-0";
  switch (type) {
    case "success":
      return (
        <CircleCheckIcon
          aria-hidden
          className={cn(className, "text-(--teak-toast-success)")}
        />
      );
    case "error":
      return (
        <CircleXIcon
          aria-hidden
          className={cn(className, "text-(--teak-toast-error)")}
        />
      );
    case "warning":
      return (
        <TriangleExclamationPointIcon
          aria-hidden
          className={cn(className, "text-(--teak-toast-muted)")}
        />
      );
    case "info":
      return (
        <InfoIcon
          aria-hidden
          className={cn(className, "text-(--teak-toast-muted)")}
        />
      );
    case "loading":
      return (
        <LoaderCircleIcon
          aria-hidden
          className={cn(className, "animate-spin text-(--teak-toast-muted)")}
        />
      );
    default:
      return null;
  }
};

// Base UI's stacking: the newest toast in front, older ones peeking above it
// and scaled down, all fanned out while the pointer or focus is on them.
const ROOT_CLASS = cn(
  "focus-visible:ring-ring/50 pointer-events-auto absolute inset-x-0 bottom-0 z-[calc(1000-var(--toast-index))] mx-auto h-(--height) w-fit max-w-full origin-bottom rounded-full border border-(--teak-toast-border) bg-(--teak-toast-bg) text-(--teak-toast-text) shadow-[0_8px_24px_-6px_rgb(0_0_0/0.3),0_2px_6px_-2px_rgb(0_0_0/0.15)] outline-none select-none focus-visible:ring-[3px] has-data-[slot=toast-description]:rounded-[1.25rem]",
  "[--gap:0.5rem] [--height:var(--toast-frontmost-height,var(--toast-height))] [--offset-y:calc(var(--toast-offset-y)*-1+calc(var(--toast-index)*var(--gap)*-1)+var(--toast-swipe-movement-y))] [--peek:0.5rem] [--scale:calc(max(0,1-(var(--toast-index)*0.05)))] [--shrink:calc(1-var(--scale))]",
  "[transform:translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)-(var(--toast-index)*var(--peek))-(var(--shrink)*var(--height))))_scale(var(--scale))] [transition:transform_400ms_cubic-bezier(0.22,1,0.36,1),opacity_400ms,height_150ms]",
  "after:absolute after:top-full after:left-0 after:h-[calc(var(--gap)+1px)] after:w-full after:content-['']",
  "data-expanded:h-(--toast-height) data-expanded:[transform:translateX(var(--toast-swipe-movement-x))_translateY(var(--offset-y))]",
  "data-ending-style:opacity-0 data-limited:opacity-0 data-starting-style:[transform:translateY(150%)]",
  "[&[data-ending-style]:not([data-limited]):not([data-swipe-direction])]:[transform:translateY(150%)]",
  "data-ending-style:data-[swipe-direction=down]:[transform:translateY(calc(var(--toast-swipe-movement-y)+150%))]",
  "data-ending-style:data-[swipe-direction=left]:[transform:translateX(calc(var(--toast-swipe-movement-x)-150%))_translateY(var(--offset-y))]",
  "data-ending-style:data-[swipe-direction=right]:[transform:translateX(calc(var(--toast-swipe-movement-x)+150%))_translateY(var(--offset-y))]"
);

const ToastList = () => {
  const t = useTranslations("ui");
  const { toasts } = ToastPrimitive.useToastManager<ToastData>();
  return toasts.map((item) => (
    <ToastPrimitive.Root
      className={ROOT_CLASS}
      data-slot="toast"
      key={item.id}
      // Base UI calls each toast a non-modal dialog, which screen readers
      // and the page's own dialog queries take for a real one. The viewport
      // already announces it, so it's a plain group of its text and buttons.
      role="group"
      swipeDirection={
        item.data?.dismissible === false ? [] : ["down", "left", "right"]
      }
      toast={item}
    >
      <ToastPrimitive.Content className="flex h-full items-center gap-2.5 overflow-hidden py-2.5 pr-2 pl-4 text-sm leading-5 font-medium transition-opacity duration-250 data-behind:opacity-0 data-expanded:opacity-100 [&:not(:has([data-slot=toast-action],[data-slot=toast-close]))]:pr-4">
        <ToastIcon type={item.type} />
        <div className="flex min-w-0 flex-col">
          <ToastPrimitive.Title className="font-medium" />
          <ToastPrimitive.Description
            className="font-normal text-(--teak-toast-text)/65"
            data-slot="toast-description"
          />
        </div>
        <ToastPrimitive.Action
          className="focus-visible:ring-ring/50 ml-1 h-7 shrink-0 rounded-full bg-(--teak-toast-text)/12 px-3 text-xs font-medium text-(--teak-toast-text) outline-none hover:bg-(--teak-toast-text)/20 focus-visible:ring-[3px]"
          data-slot="toast-action"
        />
        {item.data?.closeButton ? (
          <ToastPrimitive.Close
            aria-label={t("close")}
            className="focus-visible:ring-ring/50 flex size-6 shrink-0 items-center justify-center rounded-full text-(--teak-toast-text)/55 outline-none hover:bg-(--teak-toast-text)/12 hover:text-(--teak-toast-text) focus-visible:ring-[3px]"
            data-slot="toast-close"
          >
            <XIcon aria-hidden className="size-3.5" />
          </ToastPrimitive.Close>
        ) : null}
      </ToastPrimitive.Content>
    </ToastPrimitive.Root>
  ));
};

/** Mount once, at the root; `toast()` works anywhere after that. */
export const Toaster = () => (
  <ToastPrimitive.Provider timeout={DEFAULT_DURATION_MS} toastManager={manager}>
    <ToastPrimitive.Portal>
      {/* Centered under the content, beside the sidebar (`theme.css`). */}
      <ToastPrimitive.Viewport
        className="pointer-events-none fixed bottom-4 left-(--teak-toaster-center) z-[1000] w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 transition-[left] duration-200 ease-linear outline-none md:bottom-6"
        data-slot="toast-viewport"
      >
        <ToastList />
      </ToastPrimitive.Viewport>
    </ToastPrimitive.Portal>
  </ToastPrimitive.Provider>
);
