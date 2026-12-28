import type { TeakTranslator } from "@teak/shared/i18n";
import { Effect, Schema } from "effect";
import * as BrowserHost from "effect/ui/html/BrowserHost";
import * as Html from "effect/ui/html/Html";
import { Menu } from "effect/ui/kit/Menu";
import * as UiSchema from "effect/ui/UiSchema";
import { Ellipsis } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { listen, resource } from "@/lib/scoped";
import { EditorAnchorSchema, FollowEditor } from "./editorPosition";
import { cellAt, startOf } from "./note/edits";
import { isGroup, leavesOf, pathTo } from "./note/note";
import type { NoteEditor } from "./note/noteEditor";
import { tableActions, tableEdits } from "./tableEditing";

const Action = UiSchema.TaggedEnum({
  Toggle: { open: Schema.Boolean },
  Focus: { active: Schema.Boolean },
  Hover: { active: Schema.Boolean },
  Run: { value: Schema.String },
});

const Options = Html.component({
  name: "TableOptions",
  props: Schema.Struct({
    /** The table the button sits on; none hides it. */
    anchor: Schema.NullOr(EditorAnchorSchema),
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
    const { anchor, open, label, items } = h.props;
    if (!anchor) {
      return h.div.class("hidden");
    }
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
                "bg-background/90 text-muted-foreground hover:text-foreground size-7 rounded-md shadow-xs backdrop-blur-sm"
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
            h.div
              .class("absolute z-20")
              .onMount(FollowEditor({ anchor }))
              .children(trigger),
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

/**
 * The options button over the table the caret or the pointer is in, for as
 * long as the Scope lives.
 */
export const tableMenu = Effect.fnUntraced(function* (
  editor: NoteEditor,
  t: TeakTranslator<"textEditor">
) {
  const { dom } = editor;
  const element = dom.ownerDocument.createElement("div");
  element.className = "contents";
  yield* resource(() => {
    dom.parentElement?.append(element);
    return () => element.remove();
  });

  let focused: HTMLElement | null = null;
  let hovered: HTMLElement | null = null;
  let last: HTMLElement | null = null;
  let overButton = false;
  let buttonFocused = false;
  let open = false;
  let shown: HTMLElement | null = null;

  const caretCell = () => {
    const { blocks, head } = editor.state();
    return cellAt(blocks, head.leaf);
  };
  const actions = () => {
    const table = caretCell();
    return table ? tableActions(table, t) : [];
  };
  const read = () => {
    const current = focused ?? hovered;
    last = current ?? last;
    const table =
      current ?? (open || overButton || buttonFocused ? last : null);
    shown = table?.isConnected && editor.isEditable() ? table : null;
    return {
      anchor: shown && { dom: shown, placement: "table" as const },
      open,
      label: t("table.options"),
      items: shown
        ? actions().map(({ action, label, disabled }) => ({
            value: action,
            label,
            reason: disabled ?? null,
          }))
        : [],
    };
  };
  /** The options change the table the caret is in, so it goes there first. */
  const cursorIntoTable = () => {
    const id = shown ? editor.view.idOf(shown) : undefined;
    if (id === undefined || caretCell()?.table.id === id) {
      return;
    }
    const table = pathTo(editor.state().blocks, id).at(-1);
    if (table && isGroup(table)) {
      editor.select(startOf(leavesOf(table.children)[0]));
    }
  };
  const handle = (event: typeof Action.Type) => {
    if (editor.isClosed()) {
      return;
    }
    switch (event._tag) {
      case "Focus":
        buttonFocused = event.active;
        break;
      case "Hover":
        overButton = event.active;
        break;
      case "Toggle":
        if (event.open) {
          cursorIntoTable();
        } else {
          editor.focus();
        }
        open = event.open;
        break;
      case "Run": {
        const item = actions().find(({ action }) => action === event.value);
        if (item && !item.disabled) {
          cursorIntoTable();
          editor.focus();
          editor.run(tableEdits[item.action]);
        }
        break;
      }
      default:
        break;
    }
    draw();
  };
  const root = yield* BrowserHost.mountEffect(Options, read(), element, {
    head: false,
    key: `${editor.id}-table`,
    onEmit: handle,
  });
  function draw() {
    const before = shown;
    const next = read();
    if (before || shown) {
      root.setProps(next);
    }
  }

  yield* resource(() => {
    const update = () => {
      const cell = editor.isFocused() ? caretCell() : null;
      focused = (cell && editor.view.elementOf(cell.table.id)) ?? null;
      draw();
    };
    update();
    return editor.onChange(update);
  });
  yield* listen(dom, "pointerover", (event: PointerEvent) => {
    const { target } = event;
    hovered =
      target instanceof Element
        ? target.closest<HTMLElement>(".tableWrapper")
        : null;
    draw();
  });
  yield* listen(dom, "pointerleave", () => {
    hovered = null;
    draw();
  });
  yield* listen(dom, "keydown", (event: KeyboardEvent) => {
    if (event.altKey && event.key === "F10" && caretCell()) {
      event.preventDefault();
      element.querySelector("button")?.focus();
    }
  });
  // The surrounding dialog handles Escape before the menu's document listener.
  // Close just this popup when the keystroke comes from its trigger or items.
  yield* listen(
    window,
    "keydown",
    (event: KeyboardEvent) => {
      if (
        open &&
        event.key === "Escape" &&
        !event.isComposing &&
        !event.defaultPrevented &&
        event.target instanceof Node &&
        element.contains(event.target)
      ) {
        event.preventDefault();
        event.stopPropagation();
        handle(Action.Toggle({ open: false }));
      }
    },
    { capture: true }
  );
});
