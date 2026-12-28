import { Effect, Schema } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as Mount from "effect/ui/Mount";
import * as UiAtom from "effect/ui/UiAtom";
import * as UiSchema from "effect/ui/UiSchema";
import { CardEscape } from "@/components/card-modal/CardEscape";
import { cardModalFrameClass } from "@/components/card-modal/cardModalFrame";
import {
  OpenCard as CardDialog,
  preloadOpenCard,
} from "@/components/card-modal/loadOpenCard";
import type { OpenCardEvent } from "@/components/card-modal/OpenCard";
import { OpeningCardDialog } from "@/components/card-modal/OpeningCardDialog";
import type { CardWithUrls } from "@/components/cards";
import { addCardActions } from "@/components/forms/addCard";
import type { EmptyLibraryEvent } from "@/components/library/EmptyLibrary";
import {
  EmptyLibrary,
  LibraryBody,
  type LibraryBodyEvent,
} from "@/components/library/LibraryBody";
import {
  LibraryHeader,
  LibraryHeaderEvent,
} from "@/components/library/LibraryHeader";
import { TabTitle } from "@/components/TabTitle";
import { toast } from "@/components/ui/toast";
import { dataOf, skipToken } from "@/lib/appStore/store";
import { type AppServices, shareQueries } from "@/lib/appStore/ui";
import { clipFolderName } from "@/lib/clipFolderName";
import type { FolderSummary } from "@/lib/folders";
import { currentTranslations, I18n } from "@/lib/i18n";
import { idle } from "@/lib/idle";
import { placeOf, screenAtom, shownAtom } from "@/lib/libraryPage/screen";
import { loadPart } from "@/lib/loadPart";
import { pageTitle } from "@/lib/pageTitle";
import { OnPhone } from "@/lib/phoneAtom";
import { cardQueries } from "@/lib/queries/cards";
import { sessionAtom } from "@/lib/sessionAtom";

const FolderDialog = Component.lazy("FolderDialog", () =>
  loadPart(
    () => import("@/components/folders/FolderDialog"),
    (m) => m.FolderDialog
  )
);
const TagDialog = Component.lazy("CardTags", () =>
  loadPart(
    () => import("@/components/tags/CardTags"),
    (m) => m.CardTags
  )
);
const Revisit = Component.lazy("LibraryRevisit", () =>
  loadPart(
    () => import("@/components/revisit/LibraryRevisit"),
    (m) => m.LibraryRevisit
  )
);

const Place = Schema.Struct({
  folderId: Schema.optionalKey(Schema.String),
  view: Schema.Literals(["all", "favorites", "archive", "trash"]),
});
const Shown = UiAtom.family(shownAtom, { name: "LibraryShown" });
const SignedIn = UiAtom.share(
  Atom.map(sessionAtom, ({ phase }) => phase === "ready"),
  { name: "SignedIn" }
);
// Adding or removing a tag can take the card out of this list (a hidden tag,
// a tag filter); read it by id so the dialog never edits a stale list.
const TagCard = shareQueries("TagCard", (id: string) =>
  cardQueries.card(id ? { id } : skipToken)
);

const Folder = Schema.declare(
  (value: unknown): value is FolderSummary =>
    typeof value === "object" && value !== null && "kind" in value
);
/** What a part of the screen said, passed on as it is. */
const said = <T extends { readonly _tag: string }>() =>
  Schema.declare(
    (value: unknown): value is T =>
      typeof value === "object" && value !== null && "_tag" in value
  );
type DeckEvent =
  | { readonly _tag: "Exit" }
  | {
      readonly _tag: "OpenCard";
      readonly cardId: string;
    };

const CLOSE: OpenCardEvent = { _tag: "Close" };

const FolderForm = Schema.Struct({
  focusQuery: Schema.Boolean,
  folder: Schema.NullOr(Folder),
  /** The search a new smart folder saves. */
  query: Schema.NullOr(Schema.String),
  queryNote: Schema.NullOr(Schema.String),
});

const Message = UiSchema.TaggedEnum({
  Asked: { form: FolderForm },
  Body: { event: said<LibraryBodyEvent>() },
  Card: { event: said<OpenCardEvent>() },
  ClosedFolder: {},
  ClosedTags: {},
  Deck: { event: said<DeckEvent>() },
  /** Nothing more to do on the screen itself. */
  Did: {},
  Header: { event: LibraryHeaderEvent },
  SavedFolder: { id: Schema.String, name: Schema.String },
});
type Screen = NonNullable<Atom.Type<ReturnType<typeof screenAtom>>>;

/** Null where there is no folder to edit. */
const editForm = (folder: FolderSummary | null | undefined) =>
  folder
    ? {
        focusQuery: folder.kind === "smart",
        folder,
        query: null,
        queryNote: null,
      }
    : null;

const onEmpty = (
  { address, page }: Screen,
  event: typeof EmptyLibraryEvent.Type
) => {
  switch (event._tag) {
    case "AddedCards":
      return address.addCardsTo(event.folderId);
    case "Reread":
      return page.retry();
    case "Retried":
      return page.retryMeaning();
    case "WentToEverything":
      return address.navigateView("all");
    case "ClearedSearch":
      return page.search.clear();
    case "RemovedChip":
      return page.removeChip(event.key);
    case "SearchedEverything":
      return address.searchEverything();
    case "UsedSuggestion":
      return page.search.show({ q: event.search });
    default:
  }
};

const onBody = (
  screen: Screen,
  event: LibraryBodyEvent,
  addTo: string | undefined
) => {
  const { address, gridFocus, page } = screen;
  switch (event._tag) {
    case "Opened":
      if (event.fromGrid) {
        gridFocus.opened();
      }
      return address.openCard(event.card.id);
    case "LeftFolder":
      return addTo && address.addedToFolder(addTo, event.added);
    case "NeededMore":
      return page.loadMore();
    case "ToggledRelated":
      return page.toggleRelated();
    case "Empty":
      return onEmpty(screen, event.event);
    default:
  }
};

const onCard = (
  { address, focusTile, page }: Screen,
  event: OpenCardEvent,
  notFound: () => string
) => {
  // These close the card and change the search, so they replace the card's
  // URL: going Back would land after the search's own URL write.
  const closeForSearch = () => address.closeCard({ replace: true });
  switch (event._tag) {
    case "Close":
      // The card moves back into the tile that has the focus.
      focusTile();
      return address.closeCard();
    case "FindSimilar":
      closeForSearch();
      return page.showsLike(event.cardId);
    case "NoSuchCard":
      address.closeCard();
      return toast.error(notFound());
    case "OpenCard":
      return address.switchCard(event.cardId);
    case "PickTag":
      if (event.tag.trim()) {
        closeForSearch();
        page.pickTag(event.tag);
      }
      return;
    case "PickType":
      closeForSearch();
      return page.pickType(event.type);
    default:
      return page.step(event.direction);
  }
};

const onDeck = ({ address, page }: Screen, event: DeckEvent) => {
  switch (event._tag) {
    case "OpenCard":
      return address.openCard(event.cardId);
    default:
      // Escape can reach the deck just before the card over it shows.
      return address.closeCard() || page.revisit.exit();
  }
};

/** Does what a part of the screen asked for, with the page's own search and URL. */
class Act extends Command.Service<Act>()("library/Act", {
  args: { message: Message, place: Place },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const services = yield* Effect.context<AppServices>();
      const words = yield* currentTranslations;
      const t = () => words().t("screens.cards");
      const onHeader = Effect.fnUntraced(function* (
        { page }: Screen,
        event: typeof LibraryHeaderEvent.Type
      ) {
        let form: typeof FolderForm.Type | null = null;
        let made: Effect.Effect<unknown, never, AppServices> = Effect.void;
        const { folder, hasUnsavableFilters, saveableQuery } = yield* Atom.get(
          page.viewAtom
        );
        page.onHeader(event, {
          editFolder: () => {
            form = editForm(folder);
          },
          pickNew: (value) => {
            made = addCardActions[value];
          },
          saveSearch: () => {
            if (saveableQuery !== null) {
              form = {
                focusQuery: false,
                folder: null,
                query: saveableQuery,
                queryNote: hasUnsavableFilters ? t()("unsavableFilters") : null,
              };
            }
          },
        });
        yield* made;
        return form ? Message.Asked({ form }) : Message.Did();
      });
      return ({ message, place }) =>
        Effect.gen(function* () {
          const screen = yield* Atom.get(screenAtom(place));
          if (!screen) {
            return Message.Did();
          }
          switch (message._tag) {
            case "Body": {
              const { addToFolder } = yield* Atom.get(screen.page.viewAtom);
              onBody(screen, message.event, addToFolder?.id);
              break;
            }
            case "Card":
              onCard(screen, message.event, () => t()("cardNotFound"));
              break;
            case "Deck":
              onDeck(screen, message.event);
              break;
            case "Header":
              return yield* onHeader(screen, message.event);
            case "SavedFolder":
              toast.success(
                t()("savedSmartFolder", { name: clipFolderName(message.name) }),
                {
                  action: {
                    label: t()("open"),
                    onClick: () => screen.address.openFolder(message.id),
                  },
                  description: t()("savedSmartFolderDescription"),
                }
              );
              break;
            default:
          }
          return Message.Did();
        }).pipe(Effect.provideContext(services));
    })
  );
}

/**
 * Loads what the page shows next, once it's idle: an open card, and a view
 * with no cards. A phone has no hover to load the card's code ahead, so the
 * first tap waited for it, and offline neither ever came.
 */
const nextViews = idle().pipe(
  Effect.andThen(
    Effect.all(
      [
        preloadOpenCard,
        Effect.ignore(Effect.tryPromise(() => EmptyLibrary.preload())),
      ],
      { concurrency: "unbounded" }
    )
  )
);

/** Keeps the page going while it's on the screen. */
const OpenPage = Mount.make(
  "OpenLibraryPage",
  { args: { place: Place } },
  (_page: Element, { place }) =>
    Effect.gen(function* () {
      yield* Effect.forkScoped(nextViews);
      const screen = yield* Atom.get(screenAtom(place));
      if (screen) {
        yield* screen.run;
      }
      return yield* Effect.never;
    })
);

/** A page of the library: a view, or a folder. */
export const LibraryScreen = Html.component({
  name: "LibraryScreen",
  props: Schema.Struct({
    folderId: Schema.optional(Schema.String),
    view: Schema.Literals(["all", "favorites", "archive", "trash"]),
  }),
  model: Schema.Struct({
    /** Goes up as a card opens or closes, so that change is drawn as a move. */
    cardMoves: Schema.Finite,
    /** What the folder dialog shows, which stays while it closes. */
    form: Schema.NullOr(FolderForm),
    formOpen: Schema.Boolean,
    /** The card whose tags the dialog edits, which stays while it closes. */
    tagCard: Schema.NullOr(Schema.String),
    tagsOpen: Schema.Boolean,
  }),
  message: Message,
  reads: {
    i18n: I18n,
    phone: OnPhone,
    shown: { provider: Shown, select: (_model, props) => placeOf(props) },
    signedIn: SignedIn,
    tagCard: { provider: TagCard, select: ({ tagCard }) => tagCard ?? "" },
  },
})
  .make({
    init: () => ({
      cardMoves: 0,
      form: null,
      formOpen: false,
      tagCard: null,
      tagsOpen: false,
    }),
    update: ($, message) => {
      const act = Act.make({ message, place: placeOf($.props) });
      // The card grows out of its tile, and goes back (viewTransitions.css).
      const move = () =>
        $.evolve({ cardMoves: $.model.cardMoves + 1 })
          .run(act)
          .viewTransition();
      switch (message._tag) {
        case "Asked":
          return $.evolve({ form: message.form, formOpen: true });
        case "ClosedFolder":
          return $.evolve({ formOpen: false });
        case "ClosedTags":
          return $.evolve({ tagsOpen: false });
        case "Did":
          return $.model;
        case "SavedFolder":
          // Only a saved search makes a folder somewhere else.
          return typeof $.model.form?.query === "string" ? $.run(act) : $.model;
        case "Body": {
          const { event } = message;
          if (event._tag === "EditedTags") {
            return $.evolve({ tagCard: event.card.id, tagsOpen: true });
          }
          if (
            event._tag === "Empty" &&
            event.event._tag === "EditedSmartFolder"
          ) {
            const form = editForm($.reads.shown?.folder);
            return form ? $.evolve({ form, formOpen: true }) : $.model;
          }
          return event._tag === "Opened" && $.reads.shown?.cardId === null
            ? move()
            : $.run(act);
        }
        case "Card":
          return message.event._tag === "Close" ? move() : $.run(act);
        default:
          return $.run(act);
      }
    },
    view: (h, { form, formOpen, tagCard, tagsOpen }) => {
      const { i18n, phone, shown, signedIn } = h.reads;
      if (!shown) {
        return h.div.class("positioned");
      }
      const t = i18n.t("screens.cards");
      const { body, cardId, cards, folder, revisit, selectedCard } = shown;
      const answered = dataOf(h.reads.tagCard);
      const tagged =
        (answered?.id === tagCard ? answered : null) ??
        cards.find(({ id }) => id === tagCard);
      const open = cardId !== null;
      const layout = phone ? "sheet" : "panel";
      return h.div.class("positioned").children(
        h.div
          .key("page")
          .attr("hidden", "")
          .onMount(OpenPage({ place: placeOf(h.props) })),
        // The address doesn't say a folder's name; the tab takes it once
        // the folder loads.
        h.props.folderId !== undefined &&
          TabTitle(h, {
            key: "title",
            props: {
              title: pageTitle(
                folder === null
                  ? t("folderNotFound")
                  : (folder?.name ?? t("folderTitle"))
              ),
            },
          }),
        LibraryHeader(h, {
          key: "header",
          onEmit: (event) => Message.Header({ event }),
          props: shown.header,
        }),
        LibraryBody(h, {
          key: "body",
          onEmit: (event) => Message.Body({ event }),
          props: {
            ...body,
            grid: { ...body.grid, cards: body.grid.cards as CardWithUrls[] },
            onOpenCard: shown.openCard,
            openId: phone || revisit.open ? null : cardId,
            pinned: body.pinned as CardWithUrls[],
          },
        }),
        revisit.open &&
          Revisit(h, {
            key: "revisit",
            onEmit: (event) => Message.Deck({ event }),
            props: {
              query: revisit.queryArgs,
            },
          }),
        CardEscape(h, {
          key: "escape",
          onEmit: () => Message.Card({ event: CLOSE }),
          props: { open: shown.showsCards && open },
        }),
        shown.showsCards &&
          CardDialog(h, {
            key: "card",
            fallback: () =>
              OpeningCardDialog(h, {
                key: "opening",
                onEmit: {
                  RequestedClose: () => Message.Card({ event: CLOSE }),
                },
                props: {
                  class: cardModalFrameClass(layout),
                  id: h.id("card"),
                  layout,
                  open,
                  overDeck: revisit.open,
                },
              }),
            onEmit: (event) => Message.Card({ event }),
            props: {
              canFindSimilar: true,
              canPickType: true,
              card: selectedCard,
              cardId,
              id: h.id("card"),
              onOpenCard: shown.switchCard,
              open,
              overDeck: revisit.open,
              signedIn,
              steps: {
                next: shown.steps.next,
                previous: shown.steps.previous,
              },
            },
          }),
        form &&
          FolderDialog(h, {
            key: "folder",
            onEmit: {
              Close: () => Message.ClosedFolder(),
              Saved: ({ id, name }) => Message.SavedFolder({ id, name }),
            },
            props: { ...form, open: formOpen },
          }),
        tagCard !== null &&
          TagDialog(h, {
            key: "tags",
            onEmit: () => Message.ClosedTags(),
            props: {
              card: tagged
                ? {
                    aiTags: tagged.aiTags ?? [],
                    id: tagged.id,
                    isHidden: Boolean(tagged.isHidden),
                    tags: tagged.tags ?? [],
                  }
                : null,
              open: tagsOpen,
            },
          })
      );
    },
  })
  .pipe(Component.provide(Act.layer));
