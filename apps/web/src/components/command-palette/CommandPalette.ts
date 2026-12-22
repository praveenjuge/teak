import { Effect, Equal, Layer, Schema } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiAtom from "effect/ui/UiAtom";
import * as UiSchema from "effect/ui/UiSchema";
import { dataOf, skipToken } from "@/lib/appStore/store";
import { pagesAtom, queryAtom } from "@/lib/appStore/ui";
import { REMOTE_SEARCH_DEBOUNCE_MS } from "@/lib/cardsSearchState";
import {
  PALETTE_CARD_LIMIT,
  PALETTE_MIN_CARD_QUERY_LENGTH,
  type PaletteCard,
  paletteCardSearchArgs,
} from "@/lib/commandPalette";
import type { FolderSummary } from "@/lib/folders";
import { I18n, type Translations } from "@/lib/i18n";
import { inRegistry } from "@/lib/inRegistry";
import { Pathname } from "@/lib/navigation";
import { onlineAtom } from "@/lib/network";
import { isApplePlatform } from "@/lib/platform";
import { accountQueries } from "@/lib/queries/account";
import { cardQueries } from "@/lib/queries/cards";
import { folderQueries } from "@/lib/queries/folders";
import {
  type SettingsSection,
  visibleSettingsSections,
} from "@/lib/settingsSections";
import {
  type AppCommand,
  closeOverlay,
  shortcutOverlaysAtom,
} from "@/lib/shortcutOverlays";
import {
  finishShortcuts,
  Overlays,
  shortcutsListCommands,
} from "@/lib/shortcutsList";
import { PaletteView } from "./PaletteView";
import { type PaletteCardsState, paletteResults } from "./paletteResults";

const foldersAtom = queryAtom(folderQueries.list());
const billingAtom = queryAtom(accountQueries.billing());

interface Places {
  readonly folders: readonly FolderSummary[] | undefined;
  readonly settingsSections: readonly SettingsSection[];
}

/** The rows that don't depend on a search: folders and Settings pages. */
const PalettePlaces = UiAtom.share(
  Atom.make(
    (get): Places => ({
      folders: dataOf(get(foldersAtom)),
      // Plan stays listed while loading, as in Settings itself.
      settingsSections: visibleSettingsSections(
        dataOf(get(billingAtom))?.enabled ?? true
      ),
    })
  ),
  { name: "PalettePlaces" }
);

/** What the cards are searched for, and from which page. */
const CardSearch = Schema.Struct({
  pathname: Schema.String,
  words: Schema.String,
});
type CardSearch = typeof CardSearch.Type;

/** The cards a search finds; null searches nothing. */
const PaletteCards = UiAtom.family(
  Atom.family((search: CardSearch | null) => {
    const answerAtom = pagesAtom({
      ...cardQueries.search(
        search
          ? paletteCardSearchArgs(search.words, search.pathname)
          : skipToken,
        PALETTE_CARD_LIMIT
      ),
      select: (data) => data.pages[0]?.items as PaletteCard[] | undefined,
    });
    return Atom.make((get): PaletteCardsState => {
      if (!get(onlineAtom)) {
        return { status: "error" };
      }
      const { result } = get(answerAtom);
      const cards = dataOf(result);
      if (cards) {
        return { status: "ready", cards: cards.slice(0, PALETTE_CARD_LIMIT) };
      }
      return { status: AsyncResult.isFailure(result) ? "error" : "loading" };
    });
  }),
  { name: "PaletteCards" }
);

/** Closes the palette, for `next` to run once it has closed. */
class ClosePalette extends Command.Service<ClosePalette>()(
  "@teak/web/ClosePalette",
  {
    args: {
      next: Schema.NullOr(
        Schema.declare(
          (value: unknown): value is AppCommand =>
            typeof value === "object" && value !== null && "kind" in value
        )
      ),
    },
  }
) {
  static readonly layer = this.toLayer(
    inRegistry(({ next }: { next: AppCommand | null }) =>
      Effect.flatMap(Atom.get(shortcutOverlaysAtom), ({ open }) =>
        // A second Enter while it closes picks nothing more.
        open === "palette" ? closeOverlay(next) : Effect.void
      )
    )
  );
}

const paletteCommands = Layer.mergeAll(
  ClosePalette.layer,
  shortcutsListCommands
);

const Message = UiSchema.TaggedEnum({
  Closed: {},
  Hid: {},
  Picked: { value: Schema.String },
  RequestedClose: {},
  /** Typing has paused, so the cards can be searched. */
  Settled: {},
  Typed: { value: Schema.String },
});

const Settle = Command.make("SettlePaletteSearch", { mode: "switch" }, () =>
  Effect.as(Effect.sleep(REMOTE_SEARCH_DEBOUNCE_MS), Message.Settled())
);

const Model = Schema.Struct({
  query: Schema.String,
  search: Schema.NullOr(CardSearch),
});
type Model = typeof Model.Type;

const CLEARED: Model = { query: "", search: null };

const searchFor = (query: string, pathname: string): CardSearch | null => {
  const words = query.trim();
  return words.length >= PALETTE_MIN_CARD_QUERY_LENGTH
    ? { pathname, words }
    : null;
};

const resultsOf = (
  { query, search }: Model,
  {
    cards: found,
    i18n,
    pathname,
    places,
  }: {
    readonly cards: PaletteCardsState;
    readonly i18n: Translations;
    readonly pathname: string;
    readonly places: Places;
  }
) => {
  const wanted = searchFor(query, pathname);
  let cards: PaletteCardsState = { status: "idle" };
  if (wanted) {
    cards =
      Equal.equals(wanted, search) || found.status === "error"
        ? found
        : { status: "loading" };
  }
  const { commands, results } = paletteResults({
    ...places,
    apple: isApplePlatform(),
    cards,
    i18n,
    pathname,
    query,
  });
  return { commands, results, status: cards.status };
};

/** The command palette: pages, actions, Settings, folders and cards. */
export const CommandPalette = Html.component({
  name: "ConnectedCommandPalette",
  model: Model,
  message: Message,
  reads: {
    cards: {
      provider: PaletteCards,
      select: ({ search }: Model) => search,
    },
    i18n: I18n,
    overlays: {
      onChange: ({ open }) => (open === "palette" ? undefined : Message.Hid()),
      provider: Overlays,
    },
    pathname: Pathname,
    places: PalettePlaces,
  },
})
  .make({
    init: () => CLEARED,
    update: {
      Closed: ($) => $.run(finishShortcuts()),
      Hid: ($) => $.evolve(CLEARED),
      Picked: ($, { value }) => {
        const command = resultsOf($.model, $.reads).commands.get(value);
        return command ? $.run(ClosePalette.make({ next: command })) : $.model;
      },
      RequestedClose: ($) => $.run(ClosePalette.make({ next: null })),
      Settled: ($) =>
        $.evolve({ search: searchFor($.model.query, $.reads.pathname) }),
      Typed: ($, { value }) => $.evolve({ query: value }).run(Settle.make()),
    },
    view: (h, model) => {
      const { i18n, overlays } = h.reads;
      const t = i18n.t("commandPalette");
      const { results, status } = resultsOf(model, h.reads);
      return h.div.class("contents").children(
        PaletteView(h, {
          key: "palette",
          onEmit: {
            Close: () => Message.RequestedClose(),
            Closed: () => Message.Closed(),
            Pick: ({ value }) => Message.Picked({ value }),
            Query: ({ value }) => Message.Typed({ value }),
          },
          props: {
            description: t("description"),
            error: t("cards.searchFailed"),
            groups: results,
            inputLabel: t("inputLabel"),
            loading: t("cards.searching"),
            noResults: t("noResults"),
            open: overlays.open === "palette",
            placeholder: t("placeholder"),
            query: model.query,
            resultsLabel: t("resultsLabel"),
            smart: t("smartFolder"),
            status,
            thenLabel: i18n.t("modals.shortcuts")("then"),
            title: t("title"),
          },
        })
      );
    },
  })
  .pipe(Component.provide(paletteCommands));
