import { useTranslations } from "@teak/i18n/react";
import type { Editor } from "@tiptap/core";
import { Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Menu } from "effect/ui/kit/Menu";
import * as UiSchema from "effect/ui/UiSchema";
import { useRef, useState } from "react";
import { Ellipsis } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import { listen, useScoped, useScopedLayout } from "@/lib/scoped";
import { trackEditorPosition } from "./editorPosition";
import {
  cursorIntoTableElement,
  tableActions,
  tableAt,
  withTableAction,
} from "./tableEditing";

const tableElement = (editor: Editor, pos: number): HTMLElement | null => {
  const dom = editor.view.nodeDOM(pos);
  return dom instanceof HTMLElement ? dom : null;
};

export function TableMenu({ editor }: { editor: Editor }) {
  const t = useTranslations("textEditor");
  const [focusedTable, setFocusedTable] = useState<HTMLElement | null>(null);
  const [hoveredTable, setHoveredTable] = useState<HTMLElement | null>(null);
  const [overButton, setOverButton] = useState(false);
  const [buttonFocused, setButtonFocused] = useState(false);
  const [open, setOpen] = useState(false);
  const [, setRevision] = useState(0);
  const host = useRef<HTMLDivElement>(null);
  const lastTable = useRef<HTMLElement | null>(null);
  const current = focusedTable ?? hoveredTable;
  if (current) {
    lastTable.current = current;
  }
  const anchor =
    current ?? (open || overButton || buttonFocused ? lastTable.current : null);

  useScoped(() => {
    // A hidden <Activity> unmounts the editor's view while this effect's
    // cleanup is still pending, and reconnects the effect against that
    // unmounted editor before a new one arrives. Reading `editor.view` then
    // throws, so skip an unmounted editor and keep the DOM node for cleanup.
    if (editor.isDestroyed) {
      return Effect.void;
    }
    const dom = editor.view.dom;
    const update = () => {
      const table = tableAt(editor.state);
      setFocusedTable(
        table && editor.isFocused ? tableElement(editor, table.pos) : null
      );
      setRevision((value) => value + 1);
    };
    const onPointerOver = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      setHoveredTable(
        (target?.closest(".tableWrapper, table") as HTMLElement | null) ?? null
      );
    };
    const onPointerLeave = () => setHoveredTable(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey && event.key === "F10" && tableAt(editor.state)) {
        event.preventDefault();
        host.current?.querySelector("button")?.focus();
      }
    };
    const onEditor = (
      event: "selectionUpdate" | "transaction" | "focus" | "blur"
    ) =>
      Effect.acquireRelease(
        Effect.sync(() => editor.on(event, update)),
        () => Effect.sync(() => editor.off(event, update))
      );
    return Effect.all([
      onEditor("selectionUpdate"),
      onEditor("transaction"),
      onEditor("focus"),
      onEditor("blur"),
      listen(dom, "pointerover", onPointerOver),
      listen(dom, "pointerleave", onPointerLeave),
      listen(dom, "keydown", onKeyDown),
    ]);
  }, [editor]);

  // The surrounding dialog handles Escape before the menu's document listener.
  // Close just this popup when the keystroke comes from its trigger or items.
  useScopedLayout(() => {
    if (!open) {
      return Effect.void;
    }
    return listen(
      window,
      "keydown",
      (event: KeyboardEvent) => {
        if (
          event.key !== "Escape" ||
          event.isComposing ||
          event.defaultPrevented ||
          !(
            event.target instanceof Node && host.current?.contains(event.target)
          )
        ) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        if (!editor.isDestroyed) {
          editor.view.focus();
        }
      },
      { capture: true }
    );
  }, [open, editor]);

  useScopedLayout(() => {
    const button = host.current?.querySelector("button");
    return button && anchor
      ? trackEditorPosition(button, { dom: anchor }, "table")
      : Effect.void;
  }, [anchor]);

  if (!(anchor?.isConnected && editor.isEditable)) {
    return null;
  }

  const cursorIntoTable = () => {
    if (anchor) {
      cursorIntoTableElement(editor, anchor);
    }
  };
  const table = tableAt(editor.state);
  const actions = table ? tableActions(table, t) : [];
  return (
    <div className="contents" ref={host}>
      <EffectView
        component={Options}
        onEmit={(event) => {
          switch (event._tag) {
            case "Focus":
              setButtonFocused(event.active);
              break;
            case "Hover":
              setOverButton(event.active);
              break;
            case "Toggle":
              if (event.open) {
                cursorIntoTable();
              } else if (!editor.isDestroyed) {
                editor.view.focus();
              }
              setOpen(event.open);
              break;
            case "Run": {
              const item = actions.find((a) => a.action === event.value);
              if (item && !item.disabled && !editor.isDestroyed) {
                cursorIntoTable();
                withTableAction(editor.chain().focus(), item.action).run();
              }
              break;
            }
            default:
              break;
          }
        }}
        props={{
          open,
          label: t("table.options"),
          items: actions.map(({ action, label, disabled }) => ({
            value: action,
            label,
            reason: disabled ?? null,
          })),
        }}
      />
    </div>
  );
}

const Action = UiSchema.TaggedEnum({
  Toggle: { open: Schema.Boolean },
  Focus: { active: Schema.Boolean },
  Hover: { active: Schema.Boolean },
  Run: { value: Schema.String },
});

const Options = Html.component({
  name: "TableOptions",
  props: Schema.Struct({
    open: Schema.Boolean,
    label: Schema.String,
    items: Schema.Array(
      Schema.Struct({
        value: Schema.String,
        label: Schema.String,
        reason: Schema.NullOr(Schema.String),
      })
    ),
  }),
  model: Schema.Struct({}),
  message: Action,
  events: Action,
}).make({
  init: () => ({}),
  update: ($, event) => $.emit(event),
  view: (h) => {
    const { open, label, items } = h.props;
    return Menu(h, {
      props: {
        open,
        items: items.map(({ value, label, reason }) => ({
          value,
          label,
          disabled: Boolean(reason),
        })),
        modal: false,
        finalFocus: false,
        align: "end",
        sideOffset: 4,
      },
      onEmit: {
        RequestedOpen: () => Action.Toggle({ open: true }),
        RequestedClose: () => Action.Toggle({ open: false }),
        Picked: ({ value }) => Action.Run({ value }),
        Settled: () => undefined,
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
      },
      view: (m) => {
        const trigger = m
          .trigger({
            element: h.button
              .attr("aria-label", label)
              .attr("data-slot", "button")
              .class(
                buttonVariants({ variant: "outline", size: "icon" }),
                "bg-background/90 text-muted-foreground hover:text-foreground absolute z-20 size-7 rounded-md shadow-xs backdrop-blur-sm"
              )
              .on("focus", Action.Focus({ active: true }))
              .on("blur", Action.Focus({ active: false }))
              .on("pointerenter", Action.Hover({ active: true }))
              .on("pointerleave", Action.Hover({ active: false })),
          })
          .children(Icon(h, Ellipsis));
        const rows = items.flatMap(({ value, label, reason }) => {
          const destructive = value === "deleteTable";
          const separator =
            destructive || value === "addColumnBefore" || value === "deleteRow";
          return [
            separator && m.separator(h.div.class("bg-border -mx-1 my-1 h-px")),
            m
              .item({
                value,
                element: h.div.class(
                  "relative flex cursor-default select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden data-disabled:pointer-events-none data-disabled:opacity-50",
                  destructive
                    ? "text-destructive data-highlighted:bg-destructive/10 dark:data-highlighted:bg-destructive/20"
                    : "data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                ),
              })
              .children(
                h.span
                  .class("flex flex-col")
                  .children(
                    h.span.children(label),
                    reason &&
                      h.span
                        .class("text-muted-foreground text-xs")
                        .children(reason)
                  )
              ),
          ];
        });
        const menu = m
          .popup(
            h.div.class(
              "bg-popover text-popover-foreground max-h-(--available-height) w-52 overflow-y-auto rounded-xl border p-1 shadow-md outline-none"
            )
          )
          .children(rows);
        return h.div
          .class("contents")
          .children(
            trigger,
            m
              .positioner(
                h.div.class("m-0 overflow-visible border-0 bg-transparent p-0")
              )
              .children(menu)
          );
      },
    });
  },
});
