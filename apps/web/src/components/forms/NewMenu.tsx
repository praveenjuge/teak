import { useTranslations } from "@teak/i18n/react";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Menu } from "effect/ui/kit/Menu";
import { Tooltip } from "effect/ui/kit/Tooltip";
import * as UiSchema from "effect/ui/UiSchema";
import { useRef } from "react";
import { Mic, PenLine, Plus, Upload } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import { useSidebar } from "@/components/ui/sidebar";
import { sidebarMenuButtonVariants } from "@/components/ui/sidebarStyles";
import { appActionKeys } from "@/lib/appCommands";
import { runMenuItemShortcut } from "@/lib/menuShortcuts";
import type { AddCardControls } from "./AddCardActions";

const icons = { newNote: PenLine, uploadFiles: Upload, recordAudio: Mic };
const Command = Schema.Literals(["newNote", "uploadFiles", "recordAudio"]);
const Message = UiSchema.TaggedEnum({
  Toggle: { open: Schema.Boolean },
  Tip: { open: Schema.Boolean },
  Pick: { value: Command },
  Closed: {},
});
const positioner = "m-0 overflow-visible border-0 bg-transparent p-0";
const Actions = Html.component({
  name: "NewMenu",
  props: Schema.Struct({
    label: Schema.String,
    phone: Schema.Boolean,
    className: Schema.String,
    tooltip: Schema.Boolean,
    items: Schema.Array(
      Schema.Struct({
        value: Command,
        label: Schema.String,
        key: Schema.String,
        disabled: Schema.Boolean,
      })
    ),
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    tip: Schema.Boolean,
    returnFocus: Schema.Boolean,
  }),
  message: Message,
  events: Message,
}).make({
  init: () => ({ open: true, tip: false, returnFocus: true }),
  update: {
    Toggle: ($, { open }) =>
      $.evolve({ open, tip: false, ...(open ? { returnFocus: true } : {}) }),
    Tip: ($, { open }) => $.evolve({ tip: open }),
    Pick: ($, event) => $.evolve({ returnFocus: false }).emit(event),
    Closed: ($, event) => $.emit(event),
  },
  view: (h, state) => {
    const p = h.props;
    return Menu(h, {
      props: {
        open: state.open,
        items: p.items,
        align: p.phone ? "end" : "start",
        side: "bottom",
        sideOffset: 4,
        finalFocus: state.returnFocus,
      },
      onEmit: {
        RequestedOpen: () => Message.Toggle({ open: true }),
        RequestedClose: () => Message.Toggle({ open: false }),
        Picked: ({ value }) => {
          const item = p.items.find((row) => row.value === value);
          return item && !item.disabled
            ? Message.Pick({ value: item.value })
            : undefined;
        },
        Settled: ({ open }) => (open ? undefined : Message.Closed()),
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
      },
      view: (m) => {
        const trigger = Tooltip(h, {
          props: {
            open: p.tooltip && state.tip && !state.open,
            side: "right",
            disabled: !p.tooltip,
            describesTrigger: true,
          },
          onEmit: {
            RequestedOpen: () => Message.Tip({ open: true }),
            RequestedClose: () => Message.Tip({ open: false }),
          },
          view: (tip) =>
            h.div.class("contents").children(
              m
                .trigger({
                  element: tip.trigger(
                    h.button
                      .attrs({
                        "aria-label": p.label,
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
                  ),
                })
                .children(
                  Icon(h, Plus, { class: p.phone ? "size-4" : undefined }),
                  !p.phone && h.span.children(p.label)
                ),
              tip
                .positioner(h.div.class(positioner))
                .children(
                  tip
                    .popup(
                      h.div.class(
                        "bg-foreground text-background rounded-md px-3 py-1.5 text-xs"
                      )
                    )
                    .children(p.label)
                )
            ),
        });
        const popup = m
          .popup(
            h.div
              .attr("data-slot", "dropdown-menu-content")
              .class(
                "bg-popover text-popover-foreground max-h-(--available-height) w-52 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-xl border p-1 shadow-md outline-none transition-[opacity,scale] duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0"
              )
          )
          .children(
            p.items.map(({ value, key, label }) =>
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

export function NewMenu({
  controls,
  phone,
  className,
}: {
  controls: AddCardControls;
  phone: boolean;
  className: string;
}) {
  const t = useTranslations("forms.addCardActions");
  const sidebar = useSidebar();
  const pending = useRef<(() => void) | null>(null);
  const items = Command.literals
    .filter((value) => value !== "newNote" || controls.newNote)
    .map((value) => ({
      value,
      key: appActionKeys(value)[0],
      label: t(value === "newNote" ? "noteOrLink" : value),
      disabled:
        (value === "recordAudio" && !controls.canStartRecording) ||
        (value === "uploadFiles" && controls.isUploading),
    }));
  return (
    <div
      className="contents"
      onKeyDownCapture={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('[role="menu"]')
        ) {
          runMenuItemShortcut(event);
        }
      }}
    >
      <EffectView
        component={Actions}
        onEmit={(event) => {
          if (event._tag === "Closed") {
            const action = pending.current;
            pending.current = null;
            action?.();
          } else if (event._tag === "Pick") {
            // Start the chooser and microphone in the user's activation. Wait for
            // dismissal before moving keyboard focus to the composer.
            if (event.value === "newNote") {
              pending.current = controls.newNote ?? null;
            } else {
              controls[event.value]();
            }
          }
        }}
        props={{
          label: t("new"),
          phone,
          className,
          tooltip: !phone && sidebar.state === "collapsed" && !sidebar.isMobile,
          items,
        }}
      />
    </div>
  );
}
