import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Menu } from "effect/ui/kit/Menu";
import * as UiSchema from "effect/ui/UiSchema";
import { Mic, PenLine, Plus, Upload } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { sidebarMenuButtonVariants } from "@/components/ui/sidebarStyles";
import { appActionKeys } from "@/lib/appCommands";
import { I18n } from "@/lib/i18n";
import { runShortcuts } from "@/lib/runMenuShortcuts";

const icons = { newNote: PenLine, uploadFiles: Upload, recordAudio: Mic };
export const NewAction = Schema.Literals([
  "newNote",
  "uploadFiles",
  "recordAudio",
]);
const Message = UiSchema.TaggedEnum({
  Toggle: { open: Schema.Boolean },
  /** On or off the button, for the sidebar to name it. */
  Pointed: { show: Schema.Boolean },
  Pick: { value: NewAction },
  Closed: {},
});
const NewActionsEvent = UiSchema.TaggedEnum({
  Picked: { value: NewAction },
  Pointed: { show: Schema.Boolean },
});
const positioner = "m-0 overflow-visible border-0 bg-transparent p-0";
/** What adding a card can do now. */
export const AddState = Schema.Struct({
  canStartRecording: Schema.Boolean,
  isUploading: Schema.Boolean,
  newNote: Schema.Boolean,
});

/** The New button and its menu, opened at once: it loads with the first press. */
export const NewActions = Html.component({
  name: "NewMenu",
  props: Schema.Struct({
    add: AddState,
    className: Schema.String,
    phone: Schema.Boolean,
  }),
  model: Schema.Struct({
    note: Schema.Boolean,
    open: Schema.Boolean,
    returnFocus: Schema.Boolean,
  }),
  message: Message,
  events: NewActionsEvent,
  reads: { i18n: I18n },
}).make({
  init: () => ({ note: false, open: true, returnFocus: true }),
  update: {
    Toggle: ($, { open }) =>
      $.evolve({ open, ...(open ? { returnFocus: true } : {}) }).emit(
        NewActionsEvent.Pointed({ show: false })
      ),
    Pointed: ($, { show }) =>
      $.emit(NewActionsEvent.Pointed({ show: show && !$.model.open })),
    // The chooser and the microphone start in the user's activation. A note
    // waits for the menu to close before the composer takes the focus.
    Pick: ($, { value }) =>
      value === "newNote"
        ? $.evolve({ note: true, returnFocus: false })
        : $.evolve({ returnFocus: false }).emit(
            NewActionsEvent.Picked({ value })
          ),
    Closed: ($) =>
      $.model.note
        ? $.evolve({ note: false }).emit(
            NewActionsEvent.Picked({ value: "newNote" })
          )
        : $.model,
  },
  view: (h, state) => {
    const p = h.props;
    const t = h.reads.i18n.t("forms.addCardActions");
    const newLabel = t("new");
    const items = NewAction.literals
      .filter((value) => value !== "newNote" || p.add.newNote)
      .map((value) => ({
        value,
        key: appActionKeys(value)[0],
        label: t(value === "newNote" ? "noteOrLink" : value),
        disabled:
          (value === "recordAudio" && !p.add.canStartRecording) ||
          (value === "uploadFiles" && p.add.isUploading),
      }));
    return Menu(h, {
      props: {
        open: state.open,
        items,
        align: p.phone ? "end" : "start",
        side: "bottom",
        sideOffset: 4,
        finalFocus: state.returnFocus,
      },
      onEmit: {
        RequestedOpen: () => Message.Toggle({ open: true }),
        RequestedClose: () => Message.Toggle({ open: false }),
        Picked: ({ value }) => {
          const item = items.find((row) => row.value === value);
          return item && !item.disabled
            ? Message.Pick({ value: item.value })
            : undefined;
        },
        Settled: ({ open }) => (open ? undefined : Message.Closed()),
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
      },
      view: (m) => {
        const trigger = m
          .trigger({
            element: h.button
              .attrs({
                "aria-label": newLabel,
                type: "button",
                "data-slot": p.phone ? "button" : "sidebar-menu-button",
                "data-sidebar": p.phone ? undefined : "menu-button",
                "data-size": p.phone ? undefined : "default",
                "data-active": p.phone ? undefined : "false",
              })
              .class(
                p.phone
                  ? buttonVariants({ size: "icon", variant: "ghost" })
                  : sidebarMenuButtonVariants({}),
                p.className
              )
              .on("focus", ({ focusVisible }) =>
                Message.Pointed({ show: focusVisible })
              )
              .on("pointerenter", ({ pointerType }) =>
                Message.Pointed({ show: pointerType !== "touch" })
              )
              .on("pointerleave", Message.Pointed({ show: false }))
              .on("blur", Message.Pointed({ show: false })),
          })
          .children(
            Icon(h, Plus, { class: p.phone ? "size-4" : undefined }),
            !p.phone && h.span.children(newLabel)
          );
        const popup = m
          .popup(
            h.div
              .attr("data-slot", "dropdown-menu-content")
              .onMount(runShortcuts())
              .class(
                "bg-popover text-popover-foreground max-h-(--available-height) w-52 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-xl border p-1 shadow-md outline-none transition-[opacity,scale] duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0"
              )
          )
          .children(
            items.map(({ value, key, label }) =>
              m
                .item({
                  value,
                  element: h.div
                    .attrs({
                      "data-slot": "dropdown-menu-item",
                      "aria-keyshortcuts": key,
                    })
                    .class(
                      "relative flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-hidden data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0 data-highlighted:bg-accent data-highlighted:text-accent-foreground [&_svg]:text-muted-foreground"
                    ),
                })
                .children(
                  Icon(h, icons[value]),
                  label,
                  h.span
                    .attr("aria-hidden", "true")
                    .class(
                      "text-muted-foreground ml-auto text-xs tracking-widest pointer-coarse:hidden"
                    )
                    .children(key)
                )
            )
          );
        return h.div
          .class("contents")
          .children(
            trigger,
            m.positioner(h.div.class(positioner)).children(popup)
          );
      },
    });
  },
});
