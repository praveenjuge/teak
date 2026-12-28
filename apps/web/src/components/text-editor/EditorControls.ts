import type { TeakTranslator } from "@teak/shared/i18n";
import { isSafeExternalUrl } from "@teak/shared/utils/safeUrl";
import type { Editor } from "@tiptap/core";
import { BubbleMenuPlugin } from "@tiptap/extension-bubble-menu";
import { PluginKey } from "@tiptap/pm/state";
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
  view: (h, state) =>
    h.div
      .attrs({ "aria-label": h.props.toolbar, role: "toolbar" })
      .class(
        "teak-editor-formatting max-w-[calc(100dvw-1rem)] bg-popover text-popover-foreground flex flex-wrap items-center gap-1 rounded-xl border p-1 shadow-md"
      )
      .children(
        formats.map((tool) => control(h, h.props, state, tool)),
        linkEditor(h, h.props, state)
      ),
});

const marks = {
  bold: "bold",
  italic: "italic",
  strikethrough: "strike",
  inlineCode: "code",
} as const;
function mountToolbar(editor: Editor, props: Data) {
  return Effect.gen(function* () {
    if (editor.isDestroyed) {
      return;
    }
    const dom = editor.view.dom;
    const element = dom.ownerDocument.createElement("div");
    // The top layer, so a narrow composer doesn't cut the bar off.
    element.popover = "manual";
    element.className = "m-0 overflow-visible border-0 bg-transparent p-0";
    element.style.visibility = "hidden";
    element.style.position = "fixed";
    element.style.inset = "auto";
    const pluginKey = new PluginKey("teakFormatting");
    let selection: { from: number; to: number } | null = null;
    const enabled = () =>
      editor.isEditable &&
      !editor.isActive("codeBlock") &&
      !editor.isActive("literalMarkdown");
    const visible = () =>
      enabled() && (!editor.state.selection.empty || selection !== null);
    const position = (meta: "show" | "hide" | "updatePosition") =>
      editor.view.dispatch(editor.state.tr.setMeta(pluginKey, meta));
    // The menu can show just after its dialog or page took the editor out of
    // the document, where a popover can't open. If the editor comes back, the
    // menu's next move (`onUpdate`) opens it.
    const openPopover = () => {
      if (
        "showPopover" in element &&
        element.isConnected &&
        !element.matches(":popover-open")
      ) {
        element.showPopover();
      }
    };
    const focusLink = yield* inNextFrame(() => {
      if (!editor.isDestroyed && selection) {
        position("updatePosition");
        element.querySelector("input")?.focus();
      }
    });
    const root = yield* BrowserHost.mountEffect(Toolbar, props, element, {
      head: false,
      key: editor.instanceId,
      onEmit: handle,
    });
    function closeLink() {
      selection = null;
      root.send(Message.Link({ url: null }));
      position(visible() ? "updatePosition" : "hide");
    }
    function openLink() {
      if (!enabled()) {
        return;
      }
      if (!selection) {
        const { from, to } = editor.state.selection;
        selection = { from, to };
        root.send(
          Message.Link({ url: editor.getAttributes("link").href ?? "" })
        );
      }
      position("show");
      focusLink();
    }
    function handle(action: typeof Action.Type) {
      if (editor.isDestroyed) {
        return;
      }
      if (action._tag === "Apply") {
        if (!selection) {
          return;
        }
        const range = selection;
        selection = null;
        const chain = editor
          .chain()
          .focus()
          .setTextSelection(range)
          .extendMarkRange("link");
        if (action.url) {
          chain.setLink({ href: action.url }).run();
        } else {
          chain.unsetLink().run();
        }
        closeLink();
        return;
      }
      if (action._tag === "Cancel") {
        closeLink();
        editor.commands.focus();
        return;
      }
      switch (action.tool) {
        case "bold":
          editor.chain().focus().toggleBold().run();
          break;
        case "italic":
          editor.chain().focus().toggleItalic().run();
          break;
        case "strikethrough":
          editor.chain().focus().toggleStrike().run();
          break;
        case "inlineCode":
          editor.chain().focus().toggleCode().run();
          break;
        case "editLink":
          if (selection) {
            closeLink();
          } else {
            openLink();
          }
          break;
        default:
          break;
      }
    }
    let active: Tool[] = [];
    const sync = () => {
      const next = formats.flatMap(({ id }) =>
        id !== "editLink" && editor.isActive(marks[id]) ? [id] : []
      );
      if (
        next.length !== active.length ||
        next.some((id, i) => active[i] !== id)
      ) {
        active = next;
        root.send(Message.Active({ marks: next }));
      }
    };
    const changed = ({
      transaction,
    }: {
      transaction: Editor["state"]["tr"];
    }) => {
      if (selection && transaction.docChanged) {
        closeLink();
      }
      if (
        transaction.docChanged ||
        transaction.selectionSet ||
        transaction.storedMarksSet
      ) {
        sync();
      }
    };
    yield* resource(() => {
      editor.registerPlugin(
        BubbleMenuPlugin({
          pluginKey,
          editor,
          element,
          updateDelay: 0,
          shouldShow: visible,
          options: {
            placement: "top",
            strategy: "fixed",
            offset: 8,
            onUpdate: openPopover,
            onShow: () => {
              openPopover();
              if (selection) {
                focusLink();
              }
            },
          },
        })
      );
      editor.on("transaction", changed);
      sync();
      return () => {
        editor.off("transaction", changed);
        if (!editor.isDestroyed) {
          editor.unregisterPlugin(pluginKey);
        }
        element.remove();
      };
    });
    yield* listen(dom, "keydown", (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        openLink();
      } else if (event.key === "Escape" && selection && !event.isComposing) {
        // The link field is open but hasn't got the focus yet.
        event.preventDefault();
        event.stopPropagation();
        closeLink();
      }
    });
    yield* listen(
      dom.ownerDocument,
      "scroll",
      () => {
        if (element.isConnected && !editor.isDestroyed) {
          position("updatePosition");
        }
      },
      { capture: true, passive: true }
    );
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
}

/** The formatting bubble over a selection, for as long as the Scope lives. */
export const editorFormatting = (
  editor: Editor,
  t: TeakTranslator<"textEditor">
) =>
  mountToolbar(editor, {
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
