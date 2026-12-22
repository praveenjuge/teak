import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useTranslations } from "@teak/i18n/react";
import type * as React from "react";
import { X } from "vadivam";
import { IconSvg } from "@/components/ui/IconSvg";

import { cn } from "../../lib/utils";

type DialogOpenChangeDetails = DialogPrimitive.Root.ChangeEventDetails;

function Dialog({ ...props }: DialogPrimitive.Root.Props) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({ ...props }: DialogPrimitive.Portal.Props) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({ ...props }: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({
  className,
  ...props
}: Omit<DialogPrimitive.Backdrop.Props, "className"> & { className?: string }) {
  return (
    <DialogPrimitive.Backdrop
      className={cn(
        "data-closed:fade-out-0 data-open:fade-in-0 data-closed:animate-out data-open:animate-in data-closed:fill-mode-forwards fixed inset-0 z-50 bg-black/50 dark:bg-black/80",
        className
      )}
      data-slot="dialog-overlay"
      {...props}
    />
  );
}

function DialogContent({
  className,
  children,
  overlayClassName,
  showCloseButton = true,
  ...props
}: Omit<DialogPrimitive.Popup.Props, "className"> & {
  className?: string;
  overlayClassName?: string;
  showCloseButton?: boolean;
}) {
  const t = useTranslations("ui");

  return (
    <DialogPortal>
      <DialogOverlay className={overlayClassName} />
      <DialogPrimitive.Popup
        className={cn(
          "data-closed:fade-out-0 data-open:fade-in-0 data-closed:zoom-out-95 data-open:zoom-in-95 fallback:bg-background data-closed:animate-out data-open:animate-in data-closed:fill-mode-forwards fallback:top-[50%] fallback:left-[50%] fallback:grid fallback:w-full fallback:max-w-[calc(100%-2rem)] fallback:gap-4 fallback:rounded-2xl fallback:border fallback:p-6 fallback:shadow-lg fallback:sm:max-w-lg fixed z-50 translate-x-[-50%] translate-y-[-50%] duration-200 outline-none",
          showCloseButton && "[&_[data-slot=dialog-title]]:pr-8",
          className
        )}
        data-slot="dialog-content"
        {...props}
      >
        {children}
        {showCloseButton ? (
          // Inside the dialog's own corner, so it never lands on whatever
          // sits in the viewport's corner behind the backdrop.
          <DialogPrimitive.Close
            aria-label={t("close")}
            className="text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring absolute top-3 right-3 flex size-7 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0"
            data-slot="dialog-close"
          >
            <IconSvg aria-hidden="true" icon={X} />
          </DialogPrimitive.Close>
        ) : null}
      </DialogPrimitive.Popup>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "fallback:gap-2 fallback:text-center flex flex-col sm:text-left",
        className
      )}
      data-slot="dialog-header"
      {...props}
    />
  );
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
        className
      )}
      data-slot="dialog-footer"
      {...props}
    />
  );
}

function DialogTitle({
  className,
  ...props
}: Omit<DialogPrimitive.Title.Props, "className"> & { className?: string }) {
  return (
    <DialogPrimitive.Title
      className={cn("fallback:text-lg/none font-semibold", className)}
      data-slot="dialog-title"
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: Omit<DialogPrimitive.Description.Props, "className"> & {
  className?: string;
}) {
  return (
    <DialogPrimitive.Description
      className={cn("text-muted-foreground fallback:text-sm", className)}
      data-slot="dialog-description"
      {...props}
    />
  );
}

export type { DialogOpenChangeDetails };
export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
