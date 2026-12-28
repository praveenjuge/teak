import type { TeakTranslator } from "@teak/shared/i18n";
import { cardTypes } from "@teak/shared/constants";
import { APP_BASE_PATH } from "@teak/shared/web/webRoutes";
import { Effect, Schema } from "effect";
import * as BrowserHost from "effect/ui/html/BrowserHost";
import * as Html from "effect/ui/html/Html";
import { LinkBroken } from "vadivam";
import { Icon } from "@/components/ui/Icon";
import { cardTypeIcons } from "@/lib/cardTypeIcons";
import { englishTranslator } from "@/lib/englishTranslators";
import { cardHref } from "@/lib/libraryUrl";
import { runInScope } from "@/lib/scoped";
import type { CardPill } from "./note/note";
import type { PillElement } from "./note/noteView";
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

/**
 * The card links in a note, each a small Effect UI tree. `show` hands them new
 * titles, a new language or a new opener without editing the note.
 */
export const cardLinkPills = (initial: Links) => {
  let links = initial;
  const drawn = new Set<() => void>();
  const makePill = ({ cardId, title }: CardPill): PillElement => {
    const element = document.createElement("span");
    element.className = "card-link-node";
    element.contentEditable = "false";
    element.dataset.cardLinkPill = "";
    let selected = false;
    let render: ((props: typeof Props.Type) => void) | undefined;
    const read = () => {
      const { onOpenCard, t, targets } = links;
      const state = cardLinkPillState(cardId, title, targets, t);
      element.toggleAttribute("data-missing", state.missing);
      return {
        canOpen: !state.missing && Boolean(onOpenCard),
        cardId,
        hint: state.missing ? t("cardLink.missingHint") : state.title,
        missing: state.missing,
        selected,
        title: state.title,
        type: state.type ?? "text",
      };
    };
    const draw = () => render?.(read());
    drawn.add(draw);
    const dispose = runInScope(
      BrowserHost.mountEffect(Pill, read(), element, {
        head: false,
        onEmit: (event) => links.onOpenCard?.(event.cardId),
      }).pipe(
        Effect.tap((root) =>
          Effect.sync(() => {
            render = root.setProps;
          })
        )
      )
    );
    return {
      close: () => {
        drawn.delete(draw);
        dispose();
      },
      element,
      select: (next) => {
        selected = next;
        element.toggleAttribute("data-selected", next);
        draw();
      },
    };
  };
  const show = (next: Links) => {
    if (
      links.t === next.t &&
      links.targets === next.targets &&
      links.onOpenCard === next.onOpenCard
    ) {
      return;
    }
    links = next;
    for (const draw of drawn) {
      draw();
    }
  };
  return { makePill, show };
};
