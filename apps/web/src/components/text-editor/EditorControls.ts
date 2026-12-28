import type { TeakTranslator } from "@teak/shared/i18n";
import { isSafeExternalUrl } from "@teak/shared/utils/safeUrl";
import { Effect, Schema } from "effect";
import * as BrowserHost from "effect/ui/html/BrowserHost";
import * as Html from "effect/ui/html/Html";
import { Tooltip } from "effect/ui/kit/Tooltip";
import * as UiSchema from "effect/ui/UiSchema";
import { Code, Italic, LetterB, Link, Strikethrough } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { ariaKeyShortcut, platformKey } from "@/lib/keyboardShortcuts";
import { inNextFrame, listen, resource } from "@/lib/scoped";
import { EditorAnchorSchema, FollowEditor } from "./editorPosition";
import {
  hasMark,
  headLeaf,
  isCollapsed,
  linkAt,
  type NoteState,
  rangeOf,
  setLink,
  toggleMark,
} from "./note/edits";
import { isPlain } from "./note/note";
import type { NoteEditor } from "./note/noteEditor";

const formats = [
  { id: "bold", icon: LetterB, keys: ["Mod", "B"] },
  { id: "italic", icon: Italic, keys: ["Mod", "I"] },
  { id: "strikethrough", icon: Strikethrough, keys: ["Mod", "Shift", "S"] },
  { id: "inlineCode", icon: Code, keys: [] },
  { id: "editLink", icon: Link, keys: ["Mod", "K"] },
] as const;
const Tool = Schema.Literals(formats.map(({ id }) => id));
type Tool = typeof Tool.Type;
const labels = Schema.Struct({
  /** The selection the bar stands over; none hides it. */
  anchor: Schema.NullOr(EditorAnchorSchema),
  toolbar: Schema.String,
  bold: Schema.String,
  italic: Schema.String,
  strikethrough: Schema.String,
  inlineCode: Schema.String,
  editLink: Schema.String,
  apply: Schema.String,
  url: Schema.String,
  invalidUrl: Schema.String,
});
const Action = UiSchema.TaggedEnum({
  Run: { tool: Tool },
  Apply: { url: Schema.String },
  Cancel: {},
});
const Message = UiSchema.TaggedEnum({
  Tooltip: { tool: Tool, open: Schema.Boolean },
  Run: { tool: Tool },
  Active: { marks: Schema.Array(Tool) },
  Link: { url: Schema.NullOr(Schema.String) },
  Apply: {},
  Cancel: {},
});
const Model = Schema.Struct({
  tip: Schema.NullOr(Tool),
  marks: Schema.Array(Tool),
  url: Schema.NullOr(Schema.String),
  invalid: Schema.Boolean,
});
type H = Html.H<typeof Message.Type>;
type Data = typeof labels.Type;
type State = typeof Model.Type;

function control(
  h: H,
  p: Data,
  state: State,
  { id, icon, keys }: (typeof formats)[number]
) {
  const pressed = state.marks.includes(id) ? "true" : "false";
  return Tooltip(h, {
    key: id,
    props: {
      open: state.tip === id,
      delay: 300,
      side: "top",
      closeOnClick: false,
    },
    onEmit: {
      RequestedOpen: () => Message.Tooltip({ tool: id, open: true }),
      RequestedClose: () => Message.Tooltip({ tool: id, open: false }),
    },
    view: (tip) => {
      const button = h.button
        .attrs({
          type: "button",
          "data-slot": "button",
          "aria-label": p[id],
          "aria-keyshortcuts": keys.length ? ariaKeyShortcut(keys) : undefined,
          "aria-pressed": id === "editLink" ? undefined : pressed,
        })
        .class(buttonVariants({ size: "icon", variant: "ghost" }))
        .on("mousedown", () => undefined, { preventDefault: "always" })
        .on("click", Message.Run({ tool: id }));
      const hint =
        keys.length > 0 &&
        h.span
          .attr("aria-hidden", "true")
          .class("inline-flex items-center gap-1")
          .children(
            keys.map((key) =>
              h.kbd
                .class(
                  "bg-background/20 text-background dark:bg-background/10 pointer-events-none inline-flex h-5 w-fit min-w-5 items-center justify-center rounded-sm border border-transparent px-1 font-sans text-[11px] leading-none font-medium select-none"
                )
                .children(platformKey(key))
            )
          );
      const popup = tip
        .popup(
          h.div
            .attr("data-slot", "tooltip-content")
            .class(
              "bg-foreground text-background flex w-fit origin-(--transform-origin) items-center gap-2 rounded-md px-3 py-1.5 text-xs text-balance transition-[opacity,scale] data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0"
            )
        )
        .children(
          p[id],
          hint,
          tip.arrow(
            h.div.class(
              "bg-foreground z-50 size-2.5 rotate-45 rounded-[2px] data-[side=bottom]:-top-1 data-[side=left]:-right-1 data-[side=right]:-left-1 data-[side=top]:-bottom-1"
            )
          )
        );
      return h.div
        .class("contents")
        .children(
          tip.trigger(button).children(Icon(h, icon, { class: "size-4" })),
          tip
            .positioner(
              h.div.class("m-0 overflow-visible border-0 bg-transparent p-0")
            )
            .children(popup)
        );
    },
  });
}
function linkEditor(h: H, p: Data, state: State) {
  if (state.url === null) {
    return;
  }
  return h.div.class("flex flex-wrap items-center gap-1").children(
    h.input
      .attrs({
        "aria-invalid": state.invalid ? "true" : "false",
        "aria-label": p.url,
        "data-slot": "input",
        placeholder: "https://…",
      })
      .class(
        "border-input selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground dark:bg-input/30 h-9 min-w-0 rounded-full border bg-transparent px-3 text-base md:text-sm flex w-full py-1 transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40"
      )
      .value(state.url)
      .on("input", ({ value }) => Message.Link({ url: value })),
    h.button
      .attrs({ type: "button", "data-slot": "button" })
      .class(buttonVariants({ size: "sm", variant: "ghost" }))
      .on("click", Message.Apply())
      .children(p.apply),
    state.invalid &&
      h.span
        .attr("role", "alert")
        .class("text-destructive text-sm")
        .children(p.invalidUrl)
  );
}

const Toolbar = Html.component({
  name: "EditorFormatting",
  props: labels,
  model: Model,
  message: Message,
  events: Action,
}).make({
  init: () => ({ tip: null, marks: [], url: null, invalid: false }),
  update: {
    Tooltip: ($, { tool, open }) => {
      if (open) {
        return $.evolve({ tip: tool });
      }
      return $.model.tip === tool ? $.evolve({ tip: null }) : $.model;
    },
    Active: ($, { marks }) => $.evolve({ marks }),
    Run: ($, { tool }) => $.evolve({ tip: null }).emit(Action.Run({ tool })),
    Link: ($, { url }) => $.evolve({ url, invalid: false }),
    Cancel: ($) => $.emit(Action.Cancel()),
    Apply: ($) => {
      const { url } = $.model;
      if (url === null) {
        return $.model;
      }
      if (url && !isSafeExternalUrl(url)) {
        return $.evolve({ invalid: true });
      }
      return $.emit(Action.Apply({ url: url.trim() }));
    },
  },
  view: (h, state) => {
    const { anchor } = h.props;
    if (!anchor) {
      return h.div.class("hidden");
    }
    return (
      h.div
        .attrs({ "aria-label": h.props.toolbar, role: "toolbar" })
        // The top layer, so a narrow composer doesn't cut the bar off.
        .popover("manual", true)
        .onMount(FollowEditor({ anchor }))
        .class(
          "teak-editor-formatting max-w-[calc(100dvw-1rem)] bg-popover text-popover-foreground flex flex-wrap items-center gap-1 rounded-xl border p-1 shadow-md"
        )
        .children(
          formats.map((tool) => control(h, h.props, state, tool)),
          linkEditor(h, h.props, state)
        )
    );
  },
});

const marks = {
  bold: "bold",
  italic: "italic",
  strikethrough: "strike",
  inlineCode: "code",
} as const;
/** The formatting bar over a selection, for as long as the Scope lives. */
export const editorFormatting = Effect.fnUntraced(function* (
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
  /** The note and selection a link is being written for. */
  let linking: NoteState | null = null;
  const enabled = () =>
    editor.isEditable() && !isPlain(headLeaf(editor.state()));
  const anchorFor = () => {
    const state = linking ?? editor.state();
    const isUsed =
      editor.isFocused() || element.contains(dom.ownerDocument.activeElement);
    if (
      !(enabled() && isUsed) ||
      (isCollapsed(state) && !linking) ||
      editor.view.pillAt(state)
    ) {
      return null;
    }
    const { from, to } = rangeOf(state);
    return {
      clientRect: () => editor.view.rectOf(from, to),
      dom,
      placement: "selection" as const,
    };
  };
  const props = () => ({
    anchor: anchorFor(),
    toolbar: t("formatting.toolbar"),
    bold: t("formatting.bold"),
    italic: t("formatting.italic"),
    strikethrough: t("formatting.strikethrough"),
    inlineCode: t("formatting.inlineCode"),
    editLink: t("formatting.editLink"),
    url: t("linkEditor.url"),
    apply: t("linkEditor.apply"),
    invalidUrl: t("linkEditor.invalidUrl"),
  });
  const focusLink = yield* inNextFrame(() => {
    if (linking && !editor.isClosed()) {
      element.querySelector("input")?.focus();
    }
  });
  const root = yield* BrowserHost.mountEffect(Toolbar, props(), element, {
    head: false,
    key: `${editor.id}-formatting`,
    onEmit: handle,
  });

  let shown = false;
  let shownFor: NoteState | null = null;
  let active: readonly Tool[] = [];
  const draw = (moved = true) => {
    const state = editor.state();
    if (linking && linking.blocks !== state.blocks) {
      linking = null;
      root.send(Message.Link({ url: null }));
    }
    const next = props();
    const isShown = next.anchor !== null;
    if (isShown !== shown || (isShown && (moved || shownFor !== state))) {
      root.setProps(next);
    }
    shown = isShown;
    shownFor = state;
    const now = formats.flatMap(({ id }) =>
      id !== "editLink" && isShown && hasMark(state, marks[id]) ? [id] : []
    );
    if (now.join() !== active.join()) {
      active = now;
      root.send(Message.Active({ marks: now }));
    }
  };
  function closeLink() {
    linking = null;
    root.send(Message.Link({ url: null }));
    draw();
  }
  function openLink() {
    if (!enabled()) {
      return;
    }
    if (!linking) {
      linking = editor.state();
      root.send(Message.Link({ url: linkAt(linking)?.href ?? "" }));
      draw();
    }
    focusLink();
  }
  function handle(action: typeof Action.Type) {
    if (editor.isClosed()) {
      return;
    }
    switch (action._tag) {
      case "Apply": {
        const at = linking;
        if (at) {
          linking = null;
          editor.focus();
          editor.select(at.anchor, at.head);
          editor.run(setLink(action.url || null));
          closeLink();
        }
        return;
      }
      case "Cancel":
        editor.focus();
        closeLink();
        return;
      default:
        if (action.tool !== "editLink") {
          editor.run(toggleMark(marks[action.tool]));
        } else if (linking) {
          closeLink();
        } else {
          openLink();
        }
    }
  }
  yield* resource(() => {
    draw();
    return editor.onChange(() => draw(false));
  });
  yield* listen(element, "focusout", () => {
    queueMicrotask(() => {
      if (!editor.isClosed()) {
        draw();
      }
    });
  });
  yield* listen(dom, "keydown", (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      openLink();
    } else if (event.key === "Escape" && linking && !event.isComposing) {
      // The link field is open but hasn't got the focus yet.
      event.preventDefault();
      event.stopPropagation();
      closeLink();
    }
  });
  // Keep Escape and Enter inside the link editor, even in a card dialog.
  yield* listen(element, "keydown", (event: KeyboardEvent) => {
    if (
      !(event.target instanceof HTMLInputElement) ||
      event.isComposing ||
      event.keyCode === 229
    ) {
      return;
    }
    if (event.key === "Enter" || event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      root.send(event.key === "Enter" ? Message.Apply() : Message.Cancel());
    }
  });
});
