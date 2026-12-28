import "./editor.css";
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
import { kbdGroup } from "@/components/ui/parts";
import { inputClass } from "@/components/ui/partStyles";
import {
  tooltipArrow,
  tooltipPopup,
  tooltipPositioner,
} from "@/components/ui/tooltipStyles";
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
        kbdGroup(
          h,
          keys.map((key) => platformKey(key))
        );
      const popup = tip
        .popup(h.div.attr("data-slot", "tooltip-content").class(tooltipPopup))
        .children(p[id], hint, tip.arrow(h.div.class(tooltipArrow)));
      return h.div
        .class("no-box")
        .children(
          tip.trigger(button).children(Icon(h, icon)),
          tip.positioner(h.div.class(tooltipPositioner)).children(popup)
        );
    },
  });
}
function linkEditor(h: H, p: Data, state: State) {
  if (state.url === null) {
    return;
  }
  return h.div.class("editor-link").children(
    h.input
      .attrs({
        "aria-invalid": state.invalid ? "true" : "false",
        "aria-label": p.url,
        "data-slot": "input",
        placeholder: "https://…",
      })
      .class(inputClass)
      .value(state.url)
      .on("input", ({ value }) => Message.Link({ url: value })),
    h.button
      .attrs({ type: "button", "data-slot": "button" })
      .class(buttonVariants({ size: "sm", variant: "ghost" }))
      // The field keeps the focus: with it gone, the bar closes before the click.
      .on("mousedown", () => undefined, { preventDefault: "always" })
      .on("click", Message.Apply())
      .children(p.apply),
    state.invalid &&
      h.span.attr("role", "alert").class("error-text").children(p.invalidUrl)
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
      return h.div.class("not-shown");
    }
    return (
      h.div
        .attrs({ "aria-label": h.props.toolbar, role: "toolbar" })
        // The top layer, so a narrow composer doesn't cut the bar off.
        .popover("manual", true)
        .onMount(FollowEditor({ anchor }))
        .class("menu teak-editor-formatting")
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
  element.className = "no-box";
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
