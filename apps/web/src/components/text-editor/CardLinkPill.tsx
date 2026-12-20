import type { TeakTranslator } from "@teak/i18n";
import { useTranslations } from "@teak/i18n/react";
import { cardTypes } from "@teak/shared/constants";
import { NodeView, type NodeViewRendererProps } from "@tiptap/core";
import { Effect, Schema } from "effect";
import * as BrowserHost from "effect/ui/html/BrowserHost";
import * as Html from "effect/ui/html/Html";
import { useState } from "react";
import {
  File,
  FileText,
  Image,
  Link,
  LinkBroken,
  Palette,
  Quote,
  Video,
  Volume2,
} from "vadivam";
import { Icon } from "@/components/ui/Icon";
import { englishTranslator } from "@/lib/englishTranslators";
import { cardHref } from "@/lib/libraryUrl";
import { runInScope, useScopedLayout } from "@/lib/scoped";
import { CardLinkNode } from "./CardLinkNode";
import type { CardLinkTarget } from "./types";

interface CardLinkView {
  onOpenCard?: (cardId: string) => void;
  targets?: ReadonlyMap<string, CardLinkTarget>;
}

const englishCardLink = englishTranslator("textEditor.cardLink");

const PILL_CLASS =
  "mx-px inline-flex max-w-[min(40ch,100%)] items-center gap-1 rounded-full border px-2 align-baseline font-medium text-[0.9em] leading-normal no-underline transition-colors";
const OPEN_PILL_CLASS =
  "cursor-pointer bg-secondary text-secondary-foreground hover:bg-secondary/80";
const MISSING_PILL_CLASS = "cursor-default border-dashed text-muted-foreground";

export function cardLinkPillState(
  cardId: string,
  storedTitle: string,
  targets?: ReadonlyMap<string, CardLinkTarget>,
  t: TeakTranslator<"textEditor.cardLink"> = englishCardLink
) {
  const target = targets?.get(cardId);
  if (target?.missing) {
    return { missing: true, title: t("missing"), type: undefined };
  }
  return {
    missing: false,
    title: target?.title || storedTitle || t("fallbackTitle"),
    type: target?.type ?? undefined,
  };
}

const icons = {
  text: FileText,
  link: Link,
  image: Image,
  video: Video,
  audio: Volume2,
  document: File,
  palette: Palette,
  quote: Quote,
};
const Open = Schema.TaggedStruct("Open", { cardId: Schema.String });
const Props = Schema.Struct({
  cardId: Schema.String,
  title: Schema.String,
  type: Schema.Literals(cardTypes),
  missing: Schema.Boolean,
  hint: Schema.String,
  canOpen: Schema.Boolean,
  selected: Schema.Boolean,
});
const Pill = Html.component({
  name: "CardLinkPill",
  props: Props,
  model: Schema.Struct({}),
  message: Open,
  events: Open,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) => {
    const { cardId, missing, title, hint, type, canOpen, selected } = h.props;
    const element = canOpen
      ? h.a
          .attrs({ href: cardHref(cardId), tabindex: "-1" })
          .on("click", Open.make({ cardId }), { preventDefault: true })
      : h.span;
    return element
      .attrs({ title: hint, contenteditable: "false" })
      .class(
        PILL_CLASS,
        selected && "ring-ring/50 ring-2",
        missing ? MISSING_PILL_CLASS : OPEN_PILL_CLASS
      )
      .children(
        Icon(h, missing ? LinkBroken : icons[type], {
          class: "size-3 shrink-0",
        }),
        h.span.attr("dir", "auto").class("truncate").children(title)
      );
  },
});

interface Links extends CardLinkView {
  t: TeakTranslator<"textEditor.cardLink">;
}

class PillView extends NodeView<null> {
  private readonly element: HTMLSpanElement;
  private readonly dispose: () => void;
  private selected = false;
  private render?: (props: typeof Props.Type) => void;

  private readonly links: Links;
  private readonly views: Set<PillView>;

  constructor(
    props: NodeViewRendererProps,
    links: Links,
    views: Set<PillView>
  ) {
    super(null, props);
    this.links = links;
    this.views = views;
    this.element = props.view.dom.ownerDocument.createElement("span");
    this.element.className = "card-link-node";
    this.element.dataset.cardLinkPill = "";
    views.add(this);
    this.dispose = runInScope(
      BrowserHost.mountEffect(Pill, this.read(), this.element, {
        head: false,
        onEmit: ({ cardId }) => links.onOpenCard?.(cardId),
      }).pipe(
        Effect.tap((root) =>
          Effect.sync(() => {
            this.render = root.setProps;
          })
        )
      )
    );
  }
  override get dom() {
    return this.element;
  }
  private read() {
    const { targets, t, onOpenCard } = this.links;
    const cardId = String(this.node.attrs.cardId);
    const { missing, title, type } = cardLinkPillState(
      cardId,
      String(this.node.attrs.title),
      targets,
      t
    );
    this.element.toggleAttribute("data-missing", missing);
    return {
      cardId,
      title,
      missing,
      type: type ?? "text",
      hint: missing ? t("missingHint") : title,
      canOpen: !missing && Boolean(onOpenCard),
      selected: this.selected,
    };
  }
  refresh() {
    this.render?.(this.read());
  }
  update(node: NodeViewRendererProps["node"]) {
    if (node.type !== this.node.type) {
      return false;
    }
    this.node = node;
    this.refresh();
    return true;
  }
  selectNode() {
    this.selected = true;
    this.element.classList.add("ProseMirror-selectednode");
    this.refresh();
  }
  deselectNode() {
    this.selected = false;
    this.element.classList.remove("ProseMirror-selectednode");
    this.refresh();
  }
  destroy() {
    this.views.delete(this);
    this.dispose();
  }
}

// Keep the extension stable across asynchronous title lookups and locale
// changes. These update the visible pills without editing the saved document.
export function useCardLinkPill({ onOpenCard, targets }: CardLinkView = {}) {
  const t = useTranslations("textEditor.cardLink");
  const [state] = useState(() => {
    const views = new Set<PillView>();
    const links = { onOpenCard, targets, t };
    const extension = CardLinkNode.extend({
      addNodeView() {
        return (props) => new PillView(props, links, views);
      },
    });
    return { views, links, extension };
  });
  useScopedLayout(
    () =>
      Effect.sync(() => {
        Object.assign(state.links, { onOpenCard, targets, t });
        for (const view of state.views) {
          view.refresh();
        }
      }),
    [state, onOpenCard, targets, t]
  );
  return state.extension;
}
