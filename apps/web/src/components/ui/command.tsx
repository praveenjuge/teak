import { Autocomplete } from "@base-ui/react/autocomplete";
import { useTranslations } from "@teak/i18n/react";
import type * as React from "react";
import { SearchIcon } from "vadivam-react";

import { cn } from "../../lib/utils";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./dialog";

// A command menu on Base UI's Autocomplete, its list drawn inline rather than
// in a popup. The caller filters and orders the rows; the first row is always
// highlighted, Enter runs it, and the arrow keys move through the rest.

function Command({
  onValueChange,
  value,
  ...props
}: {
  children?: React.ReactNode;
  onValueChange: (value: string) => void;
  value: string;
}) {
  return (
    <Autocomplete.Root
      autoHighlight="always"
      filter={null}
      inline
      // Choosing a row runs it; it doesn't write the row into the input.
      onValueChange={(next, { reason }) => {
        if (reason !== "item-press") {
          onValueChange(next);
        }
      }}
      open
      value={value}
      {...props}
    />
  );
}

function CommandDialog({
  title,
  description,
  children,
  className,
  finalFocus,
  showCloseButton = false,
  ...props
}: Omit<React.ComponentProps<typeof Dialog>, "children"> & {
  children?: React.ReactNode;
  className?: string;
  description?: string;
  finalFocus?: React.ComponentProps<typeof DialogContent>["finalFocus"];
  showCloseButton?: boolean;
  title?: string;
}) {
  const t = useTranslations("ui.commandDialog");
  return (
    <Dialog {...props}>
      <DialogContent
        className={cn("overflow-hidden p-0", className)}
        finalFocus={finalFocus}
        showCloseButton={showCloseButton}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{title ?? t("title")}</DialogTitle>
          <DialogDescription>
            {description ?? t("description")}
          </DialogDescription>
        </DialogHeader>
        <div
          className="bg-popover text-popover-foreground flex h-full w-full flex-col overflow-hidden"
          data-slot="command"
        >
          {children}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CommandInput({
  className,
  ...props
}: Omit<React.ComponentProps<typeof Autocomplete.Input>, "className"> & {
  className?: string;
}) {
  return (
    <div
      className="flex h-10 items-center gap-2 border-b px-3"
      data-slot="command-input-wrapper"
    >
      <SearchIcon className="text-muted-foreground size-4 shrink-0" />
      <Autocomplete.Input
        className={cn(
          "placeholder:text-muted-foreground flex h-10 w-full rounded-md bg-transparent py-3 text-sm outline-hidden disabled:cursor-not-allowed disabled:opacity-50",
          className
        )}
        data-slot="command-input"
        {...props}
      />
    </div>
  );
}

function CommandList({
  className,
  ...props
}: Omit<React.ComponentProps<typeof Autocomplete.List>, "className"> & {
  className?: string;
}) {
  return (
    <Autocomplete.List
      className={cn(
        "fallback:max-h-[300px] scroll-py-1 overflow-x-hidden overflow-y-auto",
        className
      )}
      data-slot="command-list"
      {...props}
    />
  );
}

function CommandEmpty({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("fallback:py-6 fallback:text-sm text-center", className)}
      data-slot="command-empty"
      {...props}
    />
  );
}

function CommandGroup({
  children,
  className,
  heading,
  ...props
}: Omit<React.ComponentProps<typeof Autocomplete.Group>, "className"> & {
  className?: string;
  heading: React.ReactNode;
}) {
  return (
    <Autocomplete.Group
      className={cn("text-foreground px-1 py-0.5", className)}
      data-slot="command-group"
      {...props}
    >
      <Autocomplete.GroupLabel className="text-muted-foreground px-2 pt-1.5 pb-0.5 text-[11px] font-medium">
        {heading}
      </Autocomplete.GroupLabel>
      {children}
    </Autocomplete.Group>
  );
}

function CommandItem({
  className,
  onSelect,
  ...props
}: Omit<
  React.ComponentProps<typeof Autocomplete.Item>,
  "className" | "onClick"
> & {
  className?: string;
  onSelect: () => void;
}) {
  return (
    <Autocomplete.Item
      className={cn(
        "data-highlighted:bg-accent data-highlighted:text-accent-foreground [&_svg:not([class*='text-'])]:text-muted-foreground relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1 text-[13px] outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 [&_kbd]:h-4 [&_kbd]:min-w-4 [&_kbd]:text-[10px] [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      data-slot="command-item"
      onClick={onSelect}
      {...props}
    />
  );
}

export {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
};
