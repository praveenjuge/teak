import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";
import * as BrowserHost from "effect/ui/html/BrowserHost";
import * as Html from "effect/ui/html/Html";
import { step } from "effect/ui/kit/ListNavigation";
import * as UiSchema from "effect/ui/UiSchema";
import type { IconNode } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { listen, resource, runInScope } from "@/lib/scoped";
import {
  type EditorAnchor,
  EditorAnchorSchema,
  FollowEditor,
} from "./editorPosition";
import { type Edit, isCollapsed, type NoteState } from "./note/edits";
import { headLeaf, spliceLeaf } from "./note/edits";
import { type Blocks, sliceInline, textOf } from "./note/note";
import type { EditorKey, NoteEditor } from "./note/noteEditor";

/**
 * The list that opens at the caret as you type `/` or `[[`. Each opening is one mounted Effect UI tree in
 * its own Scope, and focus stays in the editor, which names the highlighted
 * option for screen readers.
 */

export interface SuggestionOption {
  icon: IconNode;
  key: string;
  label: string;
  /** Text someone wrote: shown in its own direction, cut to one line. */
  written?: boolean;
}

/** What the list says when it has no options to show. */
export type SuggestionNote =
  { kind: "error" | "loading" | "none"; text: string } | undefined;

const IconSchema = Schema.declare((value: unknown): value is IconNode =>
  Array.isArray(value)
);

const Reveal = Mount.make(
  "RevealSuggestion",
  { args: { selected: Schema.Number } },
  (node: HTMLElement, _args, changes) =>
    Stream.runForEach(changes, ({ selected }) =>
      Effect.sync(() =>
        node.children.item(selected)?.scrollIntoView({ block: "nearest" })
      )
    ).pipe(Effect.as(Component.noop))
);

const Choose = UiSchema.TaggedEnum({ Choose: { index: Schema.Number } });

const Suggestions = Html.component({
  name: "EditorSuggestions",
  props: Schema.Struct({
    anchor: EditorAnchorSchema,
    class: Schema.String,
    id: Schema.String,
    label: Schema.String,
    note: Schema.NullOr(
      Schema.Struct({
        kind: Schema.Literals(["error", "loading", "none"]),
        text: Schema.String,
      })
    ),
    options: Schema.Array(
      Schema.Struct({
        icon: IconSchema,
        key: Schema.String,
        label: Schema.String,
        written: Schema.Boolean,
      })
    ),
    selected: Schema.Number,
    slot: Schema.String,
  }),
  model: Schema.Struct({}),
  message: Choose,
  events: Choose,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) => {
    const { anchor, id, label, note, options, selected, slot } = h.props;
    if (!(options.length || note)) {
      return h.div.class("hidden");
    }
    const rows = options.map((option, index) => {
      const active = index === selected;
      return h.button
        .key(option.key)
        .attrs({
          "aria-selected": active ? "true" : "false",
          "data-slot": "button",
          id: `${id}-${index}`,
          role: "option",
          title: option.written ? option.label : undefined,
          type: "button",
        })
        .class(
          buttonVariants({ variant: active ? "secondary" : "ghost" }),
          "w-full justify-start"
        )
        .on("mousedown", () => undefined, { preventDefault: "always" })
        .on("click", Choose.Choose({ index }))
        .children(
          Icon(h, option.icon, {
            class: option.written ? "text-muted-foreground" : undefined,
          }),
          option.written
            ? h.span
                .attr("dir", "auto")
                .class("min-w-0 truncate")
                .children(option.label)
            : option.label
        );
    });
    return (
      h.div
        .attr("data-slot", slot)
        .class(
          "bg-popover text-popover-foreground fixed inset-auto m-0 max-w-[calc(100vw-2rem)] overflow-auto rounded-md border p-1 shadow-md",
          h.props.class
        )
        // The top layer: a grid tile with a transform would keep the menu under
        // the cards after it.
        .popover("manual", true)
        .onMount(FollowEditor({ anchor }))
        .children(
          h.div
            .attrs({
              "aria-label": label,
              "data-editor-popup": "",
              id,
              role: "listbox",
            })
            .onMount(Reveal({ selected }))
            .children(rows),
          note?.kind === "loading" &&
            h.div
              .attr("aria-busy", "true")
              .class("flex items-center gap-2 px-2 py-2")
              .children(
                h.span.class("bg-muted size-4 animate-pulse rounded"),
                h.span.class("bg-muted h-3 w-40 animate-pulse rounded-full"),
                h.span.class("sr-only").children(note.text)
              ),
          note &&
            note.kind !== "loading" &&
            h.p
              .attr("role", note.kind === "error" ? "alert" : "status")
              .class("text-muted-foreground px-2 py-1.5 text-sm")
              .children(note.text)
        )
    );
  },
});

type Found<Item> =
  { status: "error" | "loading" } | { items: readonly Item[]; status: "ready" };

export interface SuggestionSource<Item> {
  /** Whether the list may open where the caret is. */
  allow: (state: NoteState) => boolean;
  class: string;
  /** The edit an item makes, once what was typed to find it is gone. */
  edit: (item: Item) => Edit;
  items?: (query: string) => readonly Item[];
  label: () => string;
  note?: (status: Found<Item>["status"], query: string) => SuggestionNote;
  option: (item: Item) => SuggestionOption;
  /** Finds what was typed at the end of a line: all of it, then the query. */
  pattern: RegExp;
  placement?: EditorAnchor["placement"];
  /** Looks the items up, when `items` can't know them. */
  search?: (query: string) => Effect.Effect<readonly Item[], unknown>;
  slot: string;
}

/** What was typed to open the list, and where. */
interface Trigger {
  readonly end: number;
  readonly leaf: number;
  readonly query: string;
  readonly start: number;
}

export interface SuggestionMenu {
  readonly isOpen: () => boolean;
}

/** Watches what is typed, for as long as the Scope lives. */
export const suggestionMenu = <Item>(
  editor: NoteEditor,
  source: SuggestionSource<Item>
) =>
  Effect.gen(function* () {
    const { dom } = editor;
    const menuId = `teak-${source.slot}-${editor.id}`;
    let trigger: Trigger | null = null;
    /** Closed with Escape: it stays closed until something else opens it. */
    let dismissed: Trigger | null = null;
    let blocks: Blocks = editor.state().blocks;
    let found: Found<Item> = { status: "loading" };
    let selected = 0;
    let render: ((props: typeof Suggestions.props.Type) => void) | undefined;
    let close: (() => void) | undefined;
    let stopSearch: (() => void) | undefined;

    const items = () => (found.status === "ready" ? found.items : []);
    const findTrigger = (): Trigger | null => {
      const state = editor.state();
      if (!(isCollapsed(state) && editor.isEditable() && source.allow(state))) {
        return null;
      }
      const { leaf, offset: end } = state.head;
      const typed = textOf(sliceInline(headLeaf(state).inline, 0, end));
      const match = source.pattern.exec(typed);
      return (
        match && { end, leaf, query: match[2], start: end - match[1].length }
      );
    };

    const read = ({ leaf, query, start }: Trigger) => ({
      anchor: {
        clientRect: () => editor.view.rectOf({ leaf, offset: start }),
        dom,
        placement: source.placement,
      },
      class: source.class,
      id: menuId,
      label: source.label(),
      note:
        (items().length === 0 && source.note?.(found.status, query)) || null,
      options: items().map((item) => ({
        written: false,
        ...source.option(item),
      })),
      selected,
      slot: source.slot,
    });
    const draw = () => {
      if (!trigger || editor.isClosed()) {
        return;
      }
      if (items()[selected]) {
        dom.setAttribute("aria-controls", menuId);
        dom.setAttribute("aria-activedescendant", `${menuId}-${selected}`);
      } else {
        dom.removeAttribute("aria-controls");
        dom.removeAttribute("aria-activedescendant");
      }
      render?.(read(trigger));
    };

    const find = (query: string) => {
      selected = 0;
      if (!source.search) {
        found = { items: source.items?.(query) ?? [], status: "ready" };
        return;
      }
      stopSearch?.();
      found = { status: "loading" };
      const searched = source.search(query).pipe(
        Effect.match({
          onFailure: (): Found<Item> => ({ status: "error" }),
          onSuccess: (matches): Found<Item> => ({
            items: matches,
            status: "ready",
          }),
        }),
        Effect.tap((next) =>
          Effect.sync(() => {
            found = next;
            selected = 0;
            draw();
          })
        )
      );
      stopSearch = runInScope(Effect.forkScoped(searched));
    };

    const open = (at: Trigger) =>
      Effect.gen(function* () {
        const element = dom.ownerDocument.createElement("div");
        element.className = "contents";
        yield* resource(() => {
          dom.parentElement?.append(element);
          return () => {
            element.remove();
            dom.removeAttribute("aria-controls");
            dom.removeAttribute("aria-activedescendant");
          };
        });
        const root = yield* BrowserHost.mountEffect(
          Suggestions,
          read(at),
          element,
          {
            head: false,
            key: menuId,
            onEmit: ({ index }) => choose(index),
          }
        );
        render = root.setProps;
      });

    const hide = () => {
      stopSearch?.();
      close?.();
      stopSearch = undefined;
      close = undefined;
      render = undefined;
      trigger = null;
    };
    const dismiss = () => {
      dismissed = trigger;
      hide();
    };

    const update = () => {
      const state = editor.state();
      const isEdited = state.blocks !== blocks;
      ({ blocks } = state);
      const next = findTrigger();
      const isDismissed =
        next?.leaf === dismissed?.leaf && next?.start === dismissed?.start;
      if (!next || !isDismissed) {
        dismissed = null;
      }
      // It opens as someone types, not as the caret passes a "/".
      if (!next || dismissed || !(trigger || isEdited)) {
        hide();
        return;
      }
      const before = trigger;
      trigger = next;
      if (before?.leaf !== next.leaf || before.start !== next.start) {
        hide();
        trigger = next;
        find(next.query);
        close = runInScope(open(next));
      } else if (before.query !== next.query) {
        find(next.query);
      }
      draw();
    };

    const choose = (index: number) => {
      const item = items()[index];
      const at = trigger;
      if (!(item && at)) {
        return;
      }
      hide();
      editor.focus();
      editor.run((state) => {
        const without = spliceLeaf(state, at.leaf, at.start, at.end, []);
        return source.edit(item)(without) ?? without;
      });
    };

    const onKey = ({ key, mod }: EditorKey) => {
      if (!trigger || mod) {
        return false;
      }
      if (key === "Escape") {
        dismiss();
        return true;
      }
      const last = items().length - 1;
      if (last < 0) {
        // Enter waits for the search rather than breaking the line.
        return key === "Enter" && found.status === "loading";
      }
      if (key === "ArrowDown" || key === "ArrowUp") {
        selected = step(selected, last, key === "ArrowDown" ? 1 : -1);
        draw();
        return true;
      }
      if (key === "Enter") {
        choose(selected);
        return true;
      }
      return false;
    };

    yield* resource(() => editor.onChange(update));
    yield* resource(() => editor.onKey(onKey));
    yield* resource(() => hide);
    // A dialog around the editor sees Esc first and prevents it to stay open
    // (Focus does, while a menu is up), and the editor ignores prevented keys,
    // so the menu listens for that Esc itself.
    yield* listen(dom, "keydown", (event: KeyboardEvent) => {
      if (event.key === "Escape" && event.defaultPrevented && trigger) {
        dismiss();
      }
    });
    return { isOpen: () => trigger !== null } satisfies SuggestionMenu;
  });
