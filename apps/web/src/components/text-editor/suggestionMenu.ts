import type { Editor } from "@tiptap/core";
import type { PluginKey } from "@tiptap/pm/state";
import {
  exitSuggestion,
  type SuggestionOptions,
  type SuggestionProps,
} from "@tiptap/suggestion";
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

/**
 * The list that opens at the caret as you type `/` or `[[`. Tiptap says when
 * it opens, changes and closes; each opening is one mounted Effect UI tree in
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
  | { kind: "error" | "loading" | "none"; text: string }
  | undefined;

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
  | { status: "error" | "loading" }
  | { items: readonly Item[]; status: "ready" };

export interface SuggestionSource<Item> {
  class: string;
  key: PluginKey;
  label: () => string;
  note?: (status: Found<Item>["status"], query: string) => SuggestionNote;
  option: (item: Item) => SuggestionOption;
  placement?: EditorAnchor["placement"];
  /** Finds the items itself, when Tiptap's own `items` can't. */
  search?: (query: string) => Effect.Effect<readonly Item[], unknown>;
  slot: string;
}

export const suggestionMenu =
  <Item>(
    source: SuggestionSource<Item>
  ): NonNullable<SuggestionOptions<Item>["render"]> =>
  () => {
    let current: SuggestionProps<Item> | undefined;
    let found: Found<Item> = { status: "loading" };
    let selected = 0;
    let render: ((props: typeof Suggestions.props.Type) => void) | undefined;
    let close: (() => void) | undefined;
    let stopSearch: (() => void) | undefined;

    const items = () => (found.status === "ready" ? found.items : []);
    const menuId = (editor: Editor) =>
      `teak-${source.slot}-${editor.instanceId}`;
    const read = (props: SuggestionProps<Item>) => ({
      anchor: {
        clientRect: props.clientRect,
        dom: props.editor.view.dom,
        placement: source.placement,
      },
      class: source.class,
      id: menuId(props.editor),
      label: source.label(),
      note:
        (items().length === 0 && source.note?.(found.status, props.query)) ||
        null,
      options: items().map((item) => ({
        written: false,
        ...source.option(item),
      })),
      selected,
      slot: source.slot,
    });
    const draw = () => {
      if (!current || current.editor.isDestroyed) {
        return;
      }
      const { dom } = current.editor.view;
      if (items()[selected]) {
        const id = menuId(current.editor);
        dom.setAttribute("aria-controls", id);
        dom.setAttribute("aria-activedescendant", `${id}-${selected}`);
      } else {
        dom.removeAttribute("aria-controls");
        dom.removeAttribute("aria-activedescendant");
      }
      render?.(read(current));
    };
    const choose = (index: number) => {
      const item = items()[index];
      if (item) {
        current?.command(item);
      }
    };

    const find = (query: string) => {
      const { search } = source;
      if (!search) {
        return;
      }
      stopSearch?.();
      found = { status: "loading" };
      const searched = search(query).pipe(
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
    const show = (next: SuggestionProps<Item>) => {
      const query = current?.query;
      current = next;
      selected = 0;
      if (!source.search) {
        found = { items: next.items, status: "ready" };
      } else if (next.query !== query) {
        find(next.query);
      }
    };

    const open = (props: SuggestionProps<Item>) =>
      Effect.gen(function* () {
        const { view } = props.editor;
        const { dom } = view;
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
          read(props),
          element,
          {
            head: false,
            key: menuId(props.editor),
            onEmit: ({ index }) => choose(index),
          }
        );
        render = root.setProps;
        // A dialog around the editor sees Esc first and prevents it to stay
        // open (Focus does, while a menu is up), and ProseMirror ignores
        // prevented events, so the menu listens for that Esc itself.
        yield* listen(dom, "keydown", (event: KeyboardEvent) => {
          if (event.key === "Escape" && event.defaultPrevented) {
            exitSuggestion(view, source.key);
          }
        });
      });

    return {
      onStart: (props) => {
        show(props);
        close = runInScope(open(props));
        draw();
      },
      onUpdate: (props) => {
        show(props);
        draw();
      },
      onExit: () => {
        stopSearch?.();
        close?.();
        close = undefined;
        render = undefined;
        current = undefined;
      },
      onKeyDown: ({ event, view }) => {
        if (event.key === "Escape") {
          exitSuggestion(view, source.key);
          return true;
        }
        const last = items().length - 1;
        if (!current || last < 0) {
          // Enter waits for the search rather than breaking the line.
          return (
            event.key === "Enter" &&
            Boolean(current) &&
            found.status === "loading"
          );
        }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          selected = step(selected, last, event.key === "ArrowDown" ? 1 : -1);
          draw();
          return true;
        }
        if (event.key === "Enter") {
          choose(selected);
          return true;
        }
        return false;
      },
    };
  };
