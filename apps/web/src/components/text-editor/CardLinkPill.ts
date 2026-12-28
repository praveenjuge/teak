import type { TeakTranslator } from "@teak/shared/i18n";
import { cardTypes } from "@teak/shared/constants";
import { APP_BASE_PATH } from "@teak/shared/web/webRoutes";
import { NodeView, type NodeViewRendererProps } from "@tiptap/core";
import { Effect, Schema } from "effect";
import * as BrowserHost from "effect/ui/html/BrowserHost";
import * as Html from "effect/ui/html/Html";
import { LinkBroken } from "vadivam";
import { Icon } from "@/components/ui/Icon";
import { cardTypeIcons } from "@/lib/cardTypeIcons";
import { englishTranslator } from "@/lib/englishTranslators";
import { cardHref } from "@/lib/libraryUrl";
import { runInScope } from "@/lib/scoped";
import { CardLinkNode } from "./CardLinkNode";
import type { CardLinkTarget } from "./types";

interface CardLinkView {
  onOpenCard?: (cardId: string) => void;
  targets?: ReadonlyMap<string, CardLinkTarget>;
}

const englishEditor = englishTranslator("textEditor");

const PILL_CLASS =
  "mx-px inline-flex max-w-[min(40ch,100%)] items-center gap-1 rounded-full border px-2 align-baseline font-medium text-[0.9em] leading-normal no-underline transition-colors";
const OPEN_PILL_CLASS =
  "cursor-pointer bg-secondary text-secondary-foreground hover:bg-secondary/80";
const MISSING_PILL_CLASS = "cursor-default border-dashed text-muted-foreground";

export function cardLinkPillState(
  cardId: string,
  storedTitle: string,
  targets?: ReadonlyMap<string, CardLinkTarget>,
  t: TeakTranslator<"textEditor"> = englishEditor
) {
  const target = targets?.get(cardId);
  if (target?.missing) {
    return { missing: true, title: t("cardLink.missing"), type: undefined };
  }
  return {
    missing: false,
    title: target?.title || storedTitle || t("cardLink.fallbackTitle"),
    type: target?.type ?? undefined,
  };
}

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
          .attrs({ href: APP_BASE_PATH + cardHref(cardId), tabindex: "-1" })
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
        Icon(h, missing ? LinkBroken : cardTypeIcons[type], {
          class: "size-3 shrink-0",
        }),
        h.span.attr("dir", "auto").class("truncate").children(title)
      );
  },
});

export interface Links extends CardLinkView {
  t: TeakTranslator<"textEditor">;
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
      hint: missing ? t("cardLink.missingHint") : title,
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

/**
 * The card-link node with its live pills. `show` hands them new titles, a new
 * language or a new opener without editing the saved document.
 */
export function cardLinkPills(initial: Links) {
  const views = new Set<PillView>();
  const links = { ...initial };
  const node = CardLinkNode.extend({
    addNodeView() {
      return (props) => new PillView(props, links, views);
    },
  });
  const show = (next: Links) => {
    if (
      links.t === next.t &&
      links.targets === next.targets &&
      links.onOpenCard === next.onOpenCard
    ) {
      return;
    }
    Object.assign(links, {
      onOpenCard: next.onOpenCard,
      targets: next.targets,
      t: next.t,
    });
    for (const view of views) {
      view.refresh();
    }
  };
  return { node, show };
}
