import { REVISIT_DECK_SIZE } from "@teak/shared/cards/revisit";
import { Effect, Equal, Predicate, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Html from "effect/ui/html/Html";
import { Dialog } from "effect/ui/kit/Dialog";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { kbdClass } from "@/components/ui/partStyles";
import { keyName } from "@/lib/appCommands";
import { dataOf, skipToken } from "@/lib/appStore/store";
import {
  detached,
  StoreService,
  shareQueries,
  writer,
} from "@/lib/appStore/ui";
import { recordCardRevisited } from "@/lib/cardMutations";
import { makeCardRunner } from "@/lib/cardRunner";
import type { CardsSearchQueryArgs } from "@/lib/cardsSearchState";
import { currentTranslations, I18n, type Translations } from "@/lib/i18n";
import { REVISIT_KEYS } from "@/lib/keyboardShortcuts";
import { cardQueries } from "@/lib/queries/cards";
import { CardTile } from "../cards/CardTile";
import { getCardAccessibleLabel } from "../cards/cardAccessibleLabel";
import { mediaAspectRatio } from "../cards/cardDisplay";
import { cardTypeLabel } from "../cards/cardTypeLabel";
import type { CardWithUrls } from "../cards/types";
import {
  DeckAction,
  DeckKeys,
  DragCard,
  type Gesture,
  LeaveScreen,
  SwipeHint,
  TrackRound,
} from "./deckMounts";
import { REVISIT_DECK_ATTRIBUTE } from "./focusRevisitDeck";
import { DeckActions, DeckHeader, DeckNotice } from "./RevisitControls";
import { dealRevisitCards, type RevisitCard } from "./revisitDeal";

const UNDO_KEY = keyName(REVISIT_KEYS.undo);

const Card = Schema.declare(
  (value: unknown): value is RevisitCard =>
    typeof value === "object" && value !== null && "id" in value
);
const Move = Schema.Literals(["archive", "keep"]);

const Pending = Schema.Struct({
  archived: Schema.Boolean,
  cardId: Schema.String,
  /** Undo was pressed while this archive was on its way. */
  thenUndo: Schema.Boolean,
});

const Model = Schema.Struct({
  /** The archived cards, the last one last. */
  archivedIds: Schema.Array(Schema.String),
  cards: Schema.Array(Card),
  decisions: Schema.Record(
    Schema.String,
    Schema.Literals(["archived", "kept"])
  ),
  /** No card in the view is left to deal after these. */
  exhausted: Schema.Boolean,
  hint: SwipeHint,
  index: Schema.Number,
  /** The card on its way off the screen. */
  leaving: Schema.NullOr(Schema.Struct({ card: Card, move: Move })),
  pending: Schema.NullOr(Pending),
  /** Counts the deals, so an answer meant for an earlier one is dropped. */
  round: Schema.Number,
  /** Every card dealt from this view, so no round repeats one. */
  seen: Schema.Array(Schema.String),
  /** This deal starts the view over, and so does its retry. */
  startOver: Schema.Boolean,
  status: Schema.Literals(["error", "loading", "ready"]),
  /** Undo brought the card on top back, so it enters from where it left. */
  undone: Schema.Boolean,
});
type Model = typeof Model.Type;

const Message = UiSchema.TaggedEnum({
  Acted: { action: DeckAction },
  Changed: {
    archived: Schema.Boolean,
    cardId: Schema.String,
    ok: Schema.Boolean,
    round: Schema.Number,
  },
  Dealt: {
    cards: Schema.Array(Card),
    exhausted: Schema.Boolean,
    round: Schema.Number,
  },
  FailedDeal: { round: Schema.Number },
  Hinted: { hint: SwipeHint },
  Left: {},
  RequestedExit: {},
  RequestedMore: {},
  RequestedRetry: {},
  ViewChanged: {},
});
type H = Html.H<typeof Message.Type>;

const DeckEvent = UiSchema.TaggedEnum({
  Exit: {},
  OpenCard: { cardId: Schema.String },
});

/** The view the cards come from. */
const DeckQuery = Schema.declare(
  (value: unknown): value is CardsSearchQueryArgs => Predicate.isObject(value)
);

const Deal = Command.make(
  "DealRevisitCards",
  {
    args: {
      query: DeckQuery,
      round: Schema.Number,
      seen: Schema.Array(Schema.String),
      startOver: Schema.Boolean,
    },
  },
  ({ query, round, seen, startOver }) =>
    dealRevisitCards(query, { seen, startOver }).pipe(
      Effect.match({
        onFailure: () => Message.FailedDeal({ round }),
        onSuccess: ({ cards, exhausted }) =>
          Message.Dealt({ cards, exhausted, round }),
      })
    )
);

/** Tells Teak the card was kept, so no device deals it again today. */
export class TellKept extends Command.Service<TellKept>()("revisit/TellKept", {
  args: { cardId: Schema.String },
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      writer(recordCardRevisited),
      (record) =>
        ({ cardId }) =>
          Effect.ignore(record({ body: { kept: true }, params: { cardId } }))
    )
  );
}

/** Archives a card, or brings it back. */
export class ChangeArchived extends Command.Service<ChangeArchived>()(
  "revisit/ChangeArchived",
  {
    args: {
      archived: Schema.Boolean,
      cardId: Schema.String,
      round: Schema.Number,
    },
    success: Message,
  }
) {
  /** With the app's own archive action and its toasts. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* StoreService;
      const words = yield* currentTranslations;
      const runner = makeCardRunner(store, words);
      return ({ archived, cardId, round }) =>
        // Leaving the deck doesn't take back the archive just made.
        detached(
          archived
            ? runner.runBulk("archive", [cardId])
            : runner.runBulk("unarchive", [cardId], { silent: true })
        ).pipe(
          Effect.map(({ failedIds }) =>
            Message.Changed({
              archived,
              cardId,
              ok: failedIds.length === 0,
              round,
            })
          )
        );
    })
  );
}

const LiveCard = shareQueries("RevisitCard", (id: string) =>
  cardQueries.card(id ? { id } : skipToken)
);

const undealt = {
  archivedIds: [],
  cards: [],
  decisions: {},
  exhausted: false,
  hint: null,
  index: 0,
  leaving: null,
  pending: null,
  status: "loading",
  undone: false,
} satisfies Partial<Model>;

const cardOnTop = (model: Model): RevisitCard | null =>
  model.cards[model.index] ?? null;

const isDone = ({ cards, index, status }: Model) =>
  status === "ready" && cards.length > 0 && index >= cards.length;

const countOf = ({ decisions }: Model, decision: "archived" | "kept"): number =>
  Object.values(decisions).filter((value) => value === decision).length;

/** The card as it is now, or as it was dealt until that has been read. */
const current = (dealt: RevisitCard, live: CardWithUrls | null | undefined) =>
  live?.id === dealt.id ? (live as RevisitCard) : dealt;

const decided = (
  model: Model,
  card: RevisitCard,
  move: typeof Move.Type
): Partial<Model> => ({
  decisions: {
    ...model.decisions,
    [card.id]: move === "archive" ? "archived" : "kept",
  },
  hint: null,
  index: model.index + 1,
  leaving: model.index + 1 < model.cards.length ? { card, move } : null,
  undone: false,
});

/** The deal after `round`, with nothing on the table until it is answered. */
const dealAgain = (
  query: CardsSearchQueryArgs | null,
  round: number,
  seen: readonly string[],
  startOver = false
) => ({
  model: { ...undealt, round: round + 1, seen, startOver },
  runs:
    query === null
      ? []
      : [Deal.make({ query, round: round + 1, seen, startOver })],
});

/** Brings back the last card archived, if one was. */
const undoLast = ({
  archivedIds,
  round,
}: Pick<Model, "archivedIds" | "round">) => {
  const cardId = archivedIds.at(-1);
  return cardId === undefined
    ? { pending: null, runs: [] }
    : {
        pending: { archived: false, cardId, thenUndo: false },
        runs: [ChangeArchived.make({ archived: false, cardId, round })],
      };
};

const DECK_TILE_RATIO = 4 / 3;
// The card is at most `max-w-md` wide.
const DECK_PICTURE_SIZES = "min(100vw, 448px)";

const deckCardWidth = (card: CardWithUrls): string => {
  if (card.type === "image" || card.type === "video") {
    const ratio = mediaAspectRatio(
      card.fileWidth ?? undefined,
      card.fileHeight ?? undefined,
      card.type === "video" ? 16 / 9 : 4 / 3
    );
    return `min(100%, calc(var(--revisit-card-height) * ${ratio}))`;
  }
  const height =
    card.type === "link"
      ? "(var(--revisit-card-height) - 2.25rem)"
      : "var(--revisit-card-height)";
  return `min(100%, calc(${height} * ${DECK_TILE_RATIO}))`;
};

const deckCard = (h: H, card: CardWithUrls) =>
  h.div
    .class("max-h-(--revisit-card-height)")
    .style({ width: deckCardWidth(card) })
    .children(
      CardTile(h, {
        key: card.id,
        props: {
          card,
          isPriority: true,
          marked: false,
          sizes: DECK_PICTURE_SIZES,
        },
      })
    );

/** A sentence whose `<kbd>` parts are drawn as keys. */
const withKeys = (
  h: H,
  t: ReturnType<typeof deckWords>,
  key: "keyHints" | "undoHint"
) =>
  t
    .markup(key, { kbd: (text) => `{key}${text}{key}`, undoKey: UNDO_KEY })
    .split("{key}")
    .map((part, index) =>
      index % 2 === 1
        ? h.kbd.attr("data-slot", "kbd").class(kbdClass).children(part)
        : part
    );

const deckWords = ({ t }: Translations) => t("revisit.deck");

const fromGesture = (gesture: Gesture) =>
  gesture._tag === "Acted"
    ? Message.Acted({ action: gesture.action })
    : Message.Hinted({ hint: gesture.hint });

const topCard = (
  h: H,
  model: Model,
  live: CardWithUrls | null | undefined,
  i18n: Translations
) => {
  const dealt = cardOnTop(model);
  if (!dealt) {
    return null;
  }
  const card = current(dealt, live);
  const now = live?.id === dealt.id ? live : null;
  const { hint, leaving } = model;
  const t = deckWords(i18n);
  const typeLabel = cardTypeLabel(card.type, i18n.t("cards.types"));
  const added = new Intl.DateTimeFormat(i18n.intl, {
    dateStyle: "medium",
  }).format(card.createdAt);
  const badge = (text: string) =>
    h.span.class("bg-muted rounded-full px-2 py-0.5 text-xs").children(text);
  return h.div
    .class("relative flex w-full max-w-md flex-col items-center")
    .children(
      leaving &&
        h.div
          .key(`leaving-${leaving.card.id}`)
          .attr("aria-hidden", "true")
          .class(
            "fade-out animate-out fill-mode-forwards pointer-events-none absolute inset-x-0 top-0 z-10 flex justify-center duration-180",
            leaving.move === "archive"
              ? "motion-safe:slide-out-to-left-24"
              : "motion-safe:slide-out-to-right-24"
          )
          .onMount(LeaveScreen().pipe(Mount.map(() => Message.Left())))
          .children(deckCard(h, leaving.card)),
      h.div
        .key(card.id)
        .class(
          "fade-in animate-in not-data-dragging:transition-transform flex w-full touch-pan-y justify-center duration-200 select-none motion-reduce:transition-none",
          model.undone
            ? "motion-safe:slide-in-from-left-24"
            : "motion-safe:slide-in-from-bottom-2"
        )
        .onMount(
          DragCard({ disabled: model.pending !== null }).pipe(
            Mount.map(fromGesture)
          )
        )
        .children(
          h.button
            .attrs({
              "aria-label": t("openDetails", { type: typeLabel }),
              type: "button",
            })
            .class(
              "focus-visible:ring-ring w-full cursor-pointer rounded-2xl text-left focus-visible:ring-2 focus-visible:outline-none"
            )
            .children(
              h.div.class("flex justify-center").children(deckCard(h, card))
            )
        ),
      h.div
        .key("about")
        .class(
          "text-muted-foreground mt-3 flex min-h-6 flex-wrap items-center justify-center gap-x-2 gap-y-1 text-sm"
        )
        .children(
          h.span.children(typeLabel),
          h.span.attr("aria-hidden", "true").children("·"),
          h.span.children(t("added", { date: added })),
          now?.isDeleted && badge(t("inTrash")),
          !now?.isDeleted && now?.isArchived && badge(t("archived")),
          hint &&
            h.span
              .class("text-foreground font-medium")
              .children(
                t(hint === "archive" ? "releaseToArchive" : "releaseToKeep")
              )
        )
    );
};

const noticeKind = (model: Model) => {
  if (model.status !== "ready") {
    return model.status;
  }
  return model.cards.length === 0 ? "empty" : "finished";
};

const notice = (h: H, model: Model, title: string, i18n: Translations) => {
  const t = deckWords(i18n);
  const common = i18n.t("common");
  const kind = noticeKind(model);
  return h.div.class("flex w-full flex-col items-center gap-4").children(
    DeckNotice(h, {
      key: kind,
      onEmit: {
        Exit: () => Message.RequestedExit(),
        More: () => Message.RequestedMore(),
        Retry: () => Message.RequestedRetry(),
      },
      props: {
        done: common("done"),
        kind,
        more: model.exhausted
          ? t("startOver")
          : t("revisitMore", { count: REVISIT_DECK_SIZE }),
        retry: common("retry"),
        summary: t("summary", {
          archived: countOf(model, "archived"),
          kept: countOf(model, "kept"),
        }),
        title,
      },
    }),
    kind === "finished" &&
      model.archivedIds.length > 0 &&
      h.p
        .class("text-muted-foreground text-xs")
        .children(withKeys(h, t, "undoHint"))
  );
};

const NOTICE_TITLES = {
  empty: "empty",
  error: "loadFailed",
  finished: "allCaughtUp",
  loading: "loadingCards",
} as const;

/** One card at a time from a view, to archive or keep. Always open. */
export const RevisitDeck = Html.component({
  name: "RevisitDeck",
  props: Schema.Struct({
    /** Null until it is known. */
    query: Schema.NullOr(DeckQuery),
  }),
  model: Model,
  message: Message,
  events: DeckEvent,
  reads: {
    i18n: I18n,
    live: {
      provider: LiveCard,
      select: (model: Model): string => cardOnTop(model)?.id ?? "",
    },
  },
}).make({
  init: ($) => {
    const { query } = $.props;
    const model = $.set({ ...undealt, round: 0, seen: [], startOver: false });
    return query === null
      ? model
      : model.run(Deal.make({ query, round: 0, seen: [], startOver: false }));
  },
  onPropsChange: ({ query }, previous) =>
    Equal.equals(query, previous.query) ? undefined : Message.ViewChanged(),
  update: {
    Acted: ($, { action }) => {
      const { model } = $;
      const { pending, round, status } = model;
      const card = cardOnTop(model);
      if (action === "undo") {
        if (pending) {
          return pending.archived
            ? $.evolve({ pending: { ...pending, thenUndo: true } })
            : model;
        }
        const undo = undoLast(model);
        return $.evolve({ pending: undo.pending }).run(...undo.runs);
      }
      if (!card || status !== "ready") {
        return model;
      }
      if (action === "details") {
        return $.emit(DeckEvent.OpenCard({ cardId: card.id }));
      }
      if (pending) {
        return model;
      }
      if (action === "keep") {
        return $.evolve(
          decided(model, current(card, dataOf($.reads.live)), "keep")
        ).run(TellKept.make({ cardId: card.id }));
      }
      return $.evolve({
        pending: { archived: true, cardId: card.id, thenUndo: false },
      }).run(ChangeArchived.make({ archived: true, cardId: card.id, round }));
    },
    Changed: ($, { archived, cardId, ok, round }) => {
      const { model } = $;
      if (round !== model.round) {
        return model;
      }
      const card = cardOnTop(model);
      if (!archived) {
        const index = model.cards.findIndex(({ id }) => id === cardId);
        if (!ok || index === -1) {
          return $.evolve({ pending: null });
        }
        const { [cardId]: _undone, ...decisions } = model.decisions;
        return $.evolve({
          archivedIds: model.archivedIds.filter((id) => id !== cardId),
          decisions,
          hint: null,
          index,
          leaving: null,
          pending: null,
          undone: true,
        });
      }
      const change: Partial<Model> =
        ok && card
          ? {
              ...decided(model, current(card, dataOf($.reads.live)), "archive"),
              archivedIds: [...model.archivedIds, cardId],
            }
          : {};
      const undo = model.pending?.thenUndo
        ? undoLast({ ...model, ...change })
        : { pending: null, runs: [] };
      return $.evolve({ ...change, pending: undo.pending }).run(...undo.runs);
    },
    Dealt: ($, { cards, exhausted, round }) =>
      round === $.model.round
        ? $.evolve({
            cards,
            exhausted,
            seen: [...$.model.seen, ...cards.map(({ id }) => id)],
            status: "ready",
          })
        : $.model,
    FailedDeal: ($, { round }) =>
      round === $.model.round ? $.evolve({ status: "error" }) : $.model,
    Hinted: ($, { hint }) => $.evolve({ hint }),
    Left: ($) => $.evolve({ leaving: null }),
    RequestedExit: ($) => $.emit(DeckEvent.Exit()),
    RequestedMore: ($) => {
      const { exhausted, round, seen } = $.model;
      const next = dealAgain(
        $.props.query,
        round,
        exhausted ? [] : seen,
        exhausted
      );
      return $.evolve(next.model).run(...next.runs);
    },
    RequestedRetry: ($) => {
      const { round, seen, startOver } = $.model;
      const next = dealAgain($.props.query, round, seen, startOver);
      return $.evolve(next.model).run(...next.runs);
    },
    ViewChanged: ($) => {
      const next = dealAgain($.props.query, $.model.round, []);
      return $.evolve(next.model).run(...next.runs);
    },
  },
  view: (h, model) => {
    const { i18n } = h.reads;
    const t = deckWords(i18n);
    const { cards, index, pending, status } = model;
    const total = cards.length;
    const dealt = cardOnTop(model);
    const showing = status === "ready" && dealt !== null;
    const progress = showing
      ? t("progress", { position: index + 1, total })
      : null;
    const noticeTitle = t(NOTICE_TITLES[noticeKind(model)]);
    let announced = status === "loading" ? null : noticeTitle;
    if (showing) {
      announced = `${progress}. ${getCardAccessibleLabel(
        dealt,
        i18n.t("cards.accessibleLabel"),
        i18n.t("lib.linkTitle")
      )}`;
    }
    let takes: readonly (typeof DeckAction.Type)[] = [];
    if (showing) {
      takes = ["archive", "details", "keep", "undo"];
    } else if (status === "ready") {
      takes = ["undo"];
    }
    return Dialog(h, {
      props: { initialFocus: false, open: true },
      onEmit: {
        RequestedClose: () => Message.RequestedExit(),
        RequestedOpen: () => undefined,
        Settled: () => undefined,
      },
      view: (d) =>
        h.div.class("contents").children(
          d.portal(h.div)?.children(
            d
              .popup(
                h.div
                  .attr(REVISIT_DECK_ATTRIBUTE, "")
                  .class(
                    "bg-background fixed top-0 left-0 h-dvh w-dvw overscroll-contain transition-opacity duration-200 outline-none [--revisit-card-height:min(50dvh,34rem)] motion-reduce:transition-none data-starting-style:opacity-0"
                  )
              )
              .children(
                d.title(h.h2.class("sr-only")).children(t("title")),
                d
                  .description(h.p.class("sr-only"))
                  .children(t("description", { undoKey: UNDO_KEY })),
                h.div
                  .class("flex h-dvh w-full flex-col overflow-hidden")
                  .onMount(DeckKeys({ takes }).pipe(Mount.map(fromGesture)))
                  .children(
                    DeckHeader(h, {
                      onEmit: () => Message.RequestedExit(),
                      props: {
                        close: t("close"),
                        fraction: showing ? (index + 1) / total : 0,
                        progress,
                        title: t("title"),
                      },
                    }),
                    // Only the position is announced, not the whole card and
                    // its buttons again on every keep or archive.
                    h.div
                      .attr("role", "status")
                      .class("sr-only")
                      .onMount(
                        TrackRound({
                          archived: countOf(model, "archived"),
                          done: isDone(model),
                          kept: countOf(model, "kept"),
                          round: total > 0 ? model.round : null,
                        })
                      )
                      .children(announced),
                    h.div
                      .class(
                        "flex min-h-0 flex-1 flex-col items-center justify-center gap-6 overflow-hidden px-4"
                      )
                      .children(
                        showing
                          ? topCard(h, model, dataOf(h.reads.live), i18n)
                          : notice(h, model, noticeTitle, i18n),
                        showing &&
                          h.div
                            .class("flex flex-col items-center gap-3")
                            .children(
                              DeckActions(h, {
                                onEmit: (action) => Message.Acted({ action }),
                                props: {
                                  archive: t("archive"),
                                  keep: t("keep"),
                                  pending: pending !== null,
                                },
                              }),
                              h.p
                                .class(
                                  "text-muted-foreground text-xs max-sm:hidden"
                                )
                                .children(withKeys(h, t, "keyHints")),
                              h.p
                                .class(
                                  "text-muted-foreground text-xs sm:hidden"
                                )
                                .children(t("swipeHint"))
                            )
                      ),
                    h.div.attr("aria-hidden", "true").class("h-20 shrink-0")
                  )
              )
          )
        ),
    });
  },
});
