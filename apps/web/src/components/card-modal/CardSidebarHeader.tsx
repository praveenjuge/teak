import { type CardType, cardTypes } from "@teak/shared/constants";
import { Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import * as UiSchema from "effect/ui/UiSchema";
import type { ComponentProps, ReactNode, RefObject } from "react";
import { useState } from "react";
import { DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cardTypeIcons } from "@/lib/cardTypeIcons";
import { observeIntersection, useScoped } from "@/lib/scoped";
import { ariaKeyShortcut } from "../../lib/keyboardShortcuts";
import { cn } from "../../lib/utils";
import { SiteFavicon } from "../media";
import { ShortcutTooltip } from "../shortcuts/ShortcutTooltip";
import { EffectView } from "../ui/EffectView";
import { Icon } from "../ui/Icon";

export const ACTION_CELL_CLASS =
  "hover:bg-muted focus-visible:ring-ring data-popup-open:bg-muted data-popup-open:text-foreground flex h-13 min-w-0 flex-col items-center justify-center gap-1 rounded-lg px-1 transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-35 [&_svg]:size-4 [&_svg]:shrink-0";

export const SIDEBAR_PRIMARY_CLASS =
  "h-9 w-full rounded-full bg-foreground text-background hover:bg-foreground/85";

export const SIDEBAR_PRIMARY_COMPACT_CLASS =
  "h-8 rounded-full bg-foreground px-3.5 text-background hover:bg-foreground/85";

export function ActionCell({
  caption,
  children,
  className,
  label,
  pressed,
  shortcut,
  tone,
  ref,
  ...props
}: ComponentProps<"button"> & {
  caption: string;
  children: ReactNode;
  label: string;
  pressed?: boolean;
  shortcut?: readonly string[];
  tone?: "primary";
}) {
  return (
    <ShortcutTooltip keys={shortcut} label={label}>
      <button
        aria-keyshortcuts={shortcut ? ariaKeyShortcut(shortcut) : undefined}
        aria-label={label}
        aria-pressed={pressed}
        className={cn(
          ACTION_CELL_CLASS,
          pressed && tone === "primary"
            ? "text-primary hover:text-primary"
            : "text-muted-foreground hover:text-foreground",
          className
        )}
        ref={ref}
        type="button"
        {...props}
      >
        {children}
        <span aria-hidden="true" className="max-w-full truncate text-[11px]">
          {caption}
        </span>
      </button>
    </ShortcutTooltip>
  );
}

export function useScrolledPast(
  root: RefObject<HTMLElement | null>,
  target: HTMLElement | null
): boolean {
  const [past, setPast] = useState(false);
  useScoped(() => {
    setPast(false);
    const rootElement = root.current;
    if (!(rootElement && target)) {
      return Effect.void;
    }
    return observeIntersection(
      target,
      (entry) => {
        const top = entry.rootBounds?.top ?? 0;
        setPast(
          !entry.isIntersecting && entry.boundingClientRect.bottom <= top + 1
        );
      },
      { root: rootElement, threshold: 0 }
    );
  }, [root, target]);
  return past;
}

const titleRef = Html.ref("CardTitle", "textarea");
const Changed = Schema.TaggedStruct("Changed", { value: Schema.String });
const Message = UiSchema.TaggedEnum({
  Changed: { value: Schema.String },
  Enter: {},
  Blurred: {},
});
const TitleField = Html.component({
  name: "CardTitleField",
  props: Schema.Struct({
    value: Schema.String,
    label: Schema.String,
    placeholder: Schema.String,
  }),
  model: Schema.Null,
  message: Message,
  events: Changed,
}).make({
  init: () => null,
  update: {
    Changed: ($, event) => $.emit(event),
    Enter: ($) => $.run(HtmlCommand.blur(titleRef, () => Message.Blurred())),
    Blurred: () => null,
  },
  view: (h) =>
    h.textarea
      .ref(titleRef)
      .attrs({
        "aria-label": h.props.label,
        dir: "auto",
        maxlength: "512",
        placeholder: h.props.placeholder,
        rows: "1",
      })
      .class(
        "placeholder:text-muted-foreground/60 hover:bg-muted/70 focus-visible:bg-muted/70 -mx-1.5 block field-sizing-content max-h-[calc(3lh+0.5rem)] w-[calc(100%+0.75rem)] resize-none overflow-hidden rounded-md bg-transparent px-1.5 py-1 text-base leading-snug font-semibold transition-colors outline-none focus-visible:max-h-48 focus-visible:overflow-y-auto"
      )
      .value(h.props.value)
      .on("input", ({ value }) =>
        Message.Changed({ value: value.replace(/\s*\n\s*/g, " ") })
      )
      .on(
        "keydown",
        ({ key, composing }) =>
          key === "Enter" && !composing ? Message.Enter() : undefined,
        { preventDefault: true }
      ),
});

const Select = Schema.TaggedStruct("Select", {});
const CardTypeButton = Html.component({
  name: "CardTypeButton",
  props: Schema.Struct({
    cardType: Schema.Literals(cardTypes),
    label: Schema.String,
    title: Schema.String,
    disabled: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Select,
  events: Select,
}).make({
  init: () => null,
  update: ($, event) => $.emit(event),
  view: (h) =>
    h.button
      .attrs({ type: "button", title: h.props.title })
      .class(
        "hover:bg-foreground/5 hover:text-foreground focus-visible:ring-ring -mx-1 inline-flex h-5 shrink-0 items-center gap-1 rounded px-1 focus-visible:ring-2 focus-visible:outline-none [&_svg]:size-3"
      )
      .disabled(h.props.disabled)
      .on("click", Select.make({}))
      .children(Icon(h, cardTypeIcons[h.props.cardType]), h.props.label),
});
interface SidebarTitleProps {
  added?: string;
  cardType: CardType;
  editable: boolean;
  hostname?: string;
  label: string;
  onCommit: () => void;
  onTitleChange: (value: string | undefined) => void;
  onTypeClick?: () => void;
  placeholder: string;
  saveStatus?: { error: boolean; label: string } | null;
  showTitle: boolean;
  title: string;
  titleValue: string;
  typeLabel: string;
  typeTitle: string;
}

export function SidebarTitle({
  added,
  editable,
  hostname,
  label,
  onCommit,
  onTitleChange,
  onTypeClick,
  placeholder,
  saveStatus,
  showTitle,
  title,
  titleValue,
  cardType,
  typeLabel,
  typeTitle,
}: SidebarTitleProps) {
  return (
    <div className="space-y-1.5">
      <div className="text-muted-foreground flex min-h-5 min-w-0 items-center gap-1.5 text-xs">
        {hostname ? (
          <>
            <SiteFavicon className="size-3.5" hostname={hostname} />
            <span className="min-w-0 truncate" dir="auto">
              {hostname}
            </span>
            <span aria-hidden="true">·</span>
          </>
        ) : null}
        <EffectView
          component={CardTypeButton}
          onEmit={onTypeClick}
          props={{
            cardType,
            label: typeLabel,
            title: typeTitle,
            disabled: !onTypeClick,
          }}
        />
        {!showTitle && added ? (
          <>
            <span aria-hidden="true">·</span>
            <DialogDescription
              className="text-xs"
              render={<span className="truncate">{added}</span>}
            />
          </>
        ) : null}
        {/* Always in the page, so screen readers hear "Saving…", "Saved"
            and "Couldn't save" as they change, not only the first one. */}
        <span
          className={cn(
            "ml-auto shrink-0 pl-2 whitespace-nowrap",
            saveStatus?.error && "text-destructive"
          )}
          role="status"
        >
          {saveStatus?.label}
        </span>
      </div>

      {editable ? (
        <div
          className="group/title relative"
          onBlurCapture={(event) => {
            const field = event.target;
            if (field instanceof HTMLTextAreaElement) {
              field.scrollTop = 0;
              if (field.value.trim()) {
                onCommit();
              } else {
                onTitleChange(undefined);
              }
            }
          }}
        >
          {/* Names the dialog; hidden from reading so the title isn't heard
              twice, as this heading and as the "Title" field below. */}
          <DialogTitle aria-hidden="true" className="sr-only">
            {title}
          </DialogTitle>
          <EffectView
            component={TitleField}
            onEmit={({ value }) => onTitleChange(value)}
            props={{ label, placeholder, value: titleValue }}
          />
        </div>
      ) : (
        <DialogTitle
          className={cn(
            "line-clamp-3 text-base leading-snug font-semibold break-words",
            !showTitle && "sr-only"
          )}
          dir="auto"
          title={title}
        >
          {title}
        </DialogTitle>
      )}
    </div>
  );
}
