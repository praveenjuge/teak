import { MAX_HIGHLIGHTS_PER_CARD } from "@teak/shared/highlights/constants";
import { Effect, Queue, Schema, Stream } from "effect";
import * as Html from "effect/ui/html/Html";
import { makeToggleGroup } from "effect/ui/kit/ToggleGroup";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import {
  ArticleReader,
  ReaderRequest,
  readerEvents,
} from "@/components/card-previews/ArticleReader";
import { articleReaderState } from "@/components/card-previews/articleReaderState";
import {
  CardPreview,
  previewEvents,
  previewProps,
} from "@/components/card-previews/CardPreview";
import { Jump } from "@/components/card-previews/readerMarks";
import { ShortcutTipView } from "@/components/shortcuts/shortcutTipView";
import { CardHighlights } from "@/lib/cardSchema";
import { cardStageClass, cardTitle } from "@/lib/cardTypes";
import { I18n } from "@/lib/i18n";
import { listen } from "@/lib/scoped";
import { CardLayout } from "./cardModalFrame";

export const StageView = Schema.Literals(["preview", "read"]);
export type StageView = typeof StageView.Type;

export const READ_STAGE_CLASS = "panel:px-10 panel:pt-6 panel:pb-10 px-5 py-8";

const { linkPart: _, ...shownPreview } = previewProps;

export const stageProps = {
  ...shownPreview,
  canRetry: Schema.Boolean,
  /** `null` when the article can't be highlighted. */
  highlights: Schema.NullOr(CardHighlights),
  jump: Schema.NullOr(Jump),
  request: Schema.NullOr(ReaderRequest),
  retrying: Schema.Boolean,
  view: StageView,
};

export const stageEvents = {
  ...previewEvents,
  ...readerEvents,
  PickedView: { view: StageView },
};
const Events = UiSchema.TaggedEnum(stageEvents);

const ViewGroup = makeToggleGroup({ value: StageView });
const viewItems = StageView.literals.map((value) => ({ value }));
const ViewMessage = UiSchema.TaggedEnum({
  Picked: { view: StageView },
  Tip: { open: Schema.Boolean },
});
const Picked = ViewMessage.cases.Picked;
const TIP_DELAY_MS = 300;

/**
 * Says when to name the toggle and its shortcut: once a pointer or
 * the keyboard rests on it.
 */
const WatchPointing = Mount.makeStream(
  "WatchPointing",
  {},
  (group: HTMLDivElement) =>
    Stream.callback<boolean>((queue) =>
      Effect.gen(function* () {
        const tell = (open: boolean) => () => {
          Queue.offerUnsafe(queue, open);
        };
        yield* listen<HTMLElement, PointerEvent>(group, "pointerenter", (e) => {
          if (e.pointerType !== "touch") {
            Queue.offerUnsafe(queue, true);
          }
        });
        yield* listen(group, "focusin", () => {
          if (group.querySelector(":focus-visible")) {
            Queue.offerUnsafe(queue, true);
          }
        });
        yield* listen(group, "pointerleave", tell(false));
        yield* listen(group, "pointerdown", tell(false));
        yield* listen(group, "focusout", tell(false));
      })
    ).pipe(
      Stream.switchMap((open) =>
        Stream.fromEffect(
          Effect.as(
            open ? Effect.sleep(TIP_DELAY_MS) : Effect.void,
            ViewMessage.Tip({ open })
          )
        )
      )
    )
);

/** The bar over an article that shows it as a preview or to read. */
export const StageViewToggle = Html.component({
  name: "StageViewToggle",
  props: Schema.Struct({ view: StageView }),
  /** Whether the tooltip is open. */
  model: Schema.Boolean,
  message: ViewMessage,
  events: Picked,
  reads: { i18n: I18n },
}).make({
  init: () => false,
  update: ($, event) => (event._tag === "Tip" ? event.open : $.emit(event)),
  view: (h, open) => {
    const { view } = h.props;
    const t = h.reads.i18n.t("cardModal.reader");
    const toggle = ViewGroup(h, {
      props: { items: viewItems, value: [view] },
      // Clicking the active item asks for an empty selection. A card always
      // has one view.
      onEmit: ({ value: [value] }) =>
        value ? ViewMessage.Picked({ view: value }) : undefined,
      view: (group) =>
        group
          .root(
            h.div
              .attrs({
                "data-slot": "toggle-group",
                "aria-keyshortcuts": "R",
                "aria-label": t("viewLabel"),
              })
              .class("flex w-fit items-center rounded-md shadow-xs")
          )
          .children(
            viewItems.map(({ value }) =>
              group
                .item({
                  element: h.button
                    .attrs({ "data-slot": "toggle-group-item", type: "button" })
                    .class(
                      "border-input hover:bg-accent hover:text-accent-foreground focus-visible:border-ring focus-visible:ring-ring/50 inline-flex h-8 min-w-0 flex-1 shrink-0 items-center justify-center border border-l-0 bg-transparent px-3 text-sm font-medium whitespace-nowrap transition-[color,box-shadow] outline-none first:rounded-l-md first:border-l last:rounded-r-md focus:z-10 focus-visible:z-10 focus-visible:ring-[3px] data-pressed:bg-foreground data-pressed:text-background data-pressed:hover:bg-foreground/90 data-pressed:hover:text-background"
                    ),
                  value,
                })
                .children(t(value))
            )
          ),
    });
    return h.div
      .class(
        "bg-background/80 sticky top-0 z-10 flex justify-center px-5 py-2 backdrop-blur"
      )
      .children(
        h.div
          .attr("id", h.id("toggle"))
          .class("w-fit")
          .onMount(WatchPointing())
          .children(toggle),
        ShortcutTipView(h, {
          onEmit: () => ViewMessage.Tip({ open: false }),
          props: {
            anchor: h.id("toggle"),
            keys: ["R"],
            label: t("toggleTooltip"),
            open,
            side: "bottom",
          },
        })
      );
  },
});

/** Where a view was left: its scroll offsets, and the article block at the top. */
interface Place {
  readonly block: { readonly index: number; readonly top: number } | null;
  readonly main: number;
  readonly scroller: number;
}
const TOP: Place = { block: null, main: 0, scroller: 0 };

/** The article's block at the top edge of what scrolls, and how far above it starts. */
const blockAtTop = (
  blocks: HTMLCollection | undefined,
  edge: number
): Place["block"] => {
  let [low, high] = [0, blocks?.length ?? 0];
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const top = blocks?.[middle]?.getBoundingClientRect().top ?? 0;
    [low, high] = top <= edge ? [middle + 1, high] : [low, middle];
  }
  const block = blocks?.[low - 1];
  return block
    ? { index: low - 1, top: block.getBoundingClientRect().top - edge }
    : null;
};

/**
 * Brings each view of a card back to where it was scrolled to when the other
 * view was chosen. On a phone it is the whole card that scrolls.
 *
 * An article comes back by its block, not its offset: until its images load
 * again they hold a square, so the same offset is an earlier line.
 */
const KeepScroll = Mount.makeStream(
  "KeepScroll",
  { args: { cardId: Schema.String, view: StageView } },
  (main: HTMLElement, first, changes) =>
    Stream.fromEffectDrain(
      Effect.gen(function* () {
        const scroller = main.closest("[data-card-scroller]");
        const places = new Map<string, Place>();
        let shown = first;
        let now = TOP;
        const blocks = () =>
          main.querySelector("[data-article-blocks]")?.children;
        const edge = () =>
          (main.scrollTop > 0
            ? main
            : (scroller ?? main)
          ).getBoundingClientRect().top;
        yield* listen(
          scroller ?? main,
          "scroll",
          () => {
            now = {
              block: blockAtTop(blocks(), edge()),
              main: main.scrollTop,
              scroller: scroller?.scrollTop ?? 0,
            };
          },
          { capture: true, passive: true }
        );
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            if (next.cardId === shown.cardId) {
              places.set(`${shown.cardId}:${shown.view}`, now);
            }
            shown = next;
            now = places.get(`${next.cardId}:${next.view}`) ?? TOP;
            main.scrollTop = now.main;
            if (scroller) {
              scroller.scrollTop = now.scroller;
            }
            const block = now.block && blocks()?.[now.block.index];
            if (now.block && block) {
              const moved =
                block.getBoundingClientRect().top - edge() - now.block.top;
              (main.scrollTop > 0 ? main : (scroller ?? main)).scrollTop +=
                moved;
            }
          })
        );
      })
    )
);

/** The open card itself: its preview, or its article to read. */
export const CardStage = Html.component({
  name: "CardStage",
  props: Schema.Struct({ ...stageProps, layout: CardLayout }),
  model: Schema.Null,
  message: Events,
  events: Events,
  reads: { i18n: I18n },
}).make({
  init: () => null,
  update: ($, event) => $.emit(event),
  view: (h) => {
    const {
      canReplaceImage,
      canRetry,
      card,
      cardLinks,
      content,
      highlights,
      jump,
      layout,
      request,
      retrying,
      uploadingPreviewUrl,
      view,
    } = h.props;
    const { t } = h.reads.i18n;
    const readable = articleReaderState(card).kind !== "none";
    return h.main
      .attrs({
        "aria-label": t("cardModal.header")("contentLabel", {
          type: card.type,
        }),
        // Beside the library, the page's main part is still the library.
        role: layout === "panel" ? "region" : undefined,
      })
      .class(
        "card-view relative min-w-0 shrink-0",
        card.type === "image" && "bg-muted/40",
        card.type === "video" && "bg-black"
      )
      .onMount(KeepScroll({ cardId: card.id, view }))
      .children(
        readable &&
          StageViewToggle(h, {
            key: "view",
            onEmit: (event) => Events.PickedView({ view: event.view }),
            props: { view },
          }),
        view === "read"
          ? h.div
              .key(`read:${card.id}`)
              .class(READ_STAGE_CLASS)
              .children(
                ArticleReader(h, {
                  onEmit: (event) => event,
                  props: {
                    canRetry,
                    card,
                    full: (highlights?.length ?? 0) >= MAX_HIGHLIGHTS_PER_CARD,
                    highlights,
                    jump:
                      jump && highlights?.some(({ id }) => id === jump.id)
                        ? jump
                        : null,
                    request,
                    retrying,
                    title: cardTitle(card, t("lib.linkTitle")),
                  },
                })
              )
          : h.div
              .key(`preview:${card.id}`)
              .class(cardStageClass(card), readable && "-mt-5")
              .children(
                CardPreview(h, {
                  onEmit: (event) => event,
                  props: {
                    canReplaceImage,
                    card,
                    cardLinks,
                    content,
                    layout,
                    linkPart: "picture",
                    uploadingPreviewUrl,
                  },
                })
              )
      );
  },
});
