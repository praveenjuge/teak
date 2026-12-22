import { Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiAtom from "effect/ui/UiAtom";
import * as UiSchema from "effect/ui/UiSchema";
import { X } from "vadivam";
import {
  type OpenCard,
  saveSearchAsNote,
  savingSearchAtom,
} from "@/components/forms/saveNote";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { detached, withApp } from "@/lib/appStore/ui";
import { I18n } from "@/lib/i18n";

export const NoResults = Schema.Struct({
  /** The whole library can be searched instead of this page. */
  canSearchEverything: Schema.Boolean,
  chips: Schema.Array(
    Schema.Struct({ key: Schema.String, label: Schema.String })
  ),
  /** Something other than the words narrows the search, so clearing it clears filters. */
  hasFilters: Schema.Boolean,
  /** What the search would save as a note, when it is only words. */
  noteText: Schema.NullOr(Schema.String),
  query: Schema.String,
  suggestion: Schema.NullOr(Schema.String),
  todo: Schema.Boolean,
});

export const NoResultsEvent = UiSchema.TaggedEnum({
  ClearedSearch: {},
  RemovedChip: { key: Schema.String },
  SearchedEverything: {},
  UsedSuggestion: { search: Schema.String },
});
const Message = Schema.Union([
  NoResultsEvent,
  UiSchema.TaggedEnum({ Saved: {} }),
]);
type H = Html.H<typeof Message.Type>;

const OpenCardSchema = Schema.declare(
  (value: unknown): value is OpenCard => typeof value === "function"
);
const Saving = UiAtom.share(savingSearchAtom, { name: "SavingSearch" });

class SaveSearch extends Command.Service<SaveSearch>()("search/SaveSearch", {
  args: { onOpenCard: Schema.optional(OpenCardSchema), text: Schema.String },
}) {
  // Saving carries on when the search changes and this goes.
  static readonly layer = this.toLayer(
    withApp(({ onOpenCard, text }: { onOpenCard?: OpenCard; text: string }) =>
      detached(saveSearchAsNote(text, onOpenCard))
    )
  );
}

const button = (h: H) =>
  h.button.attrs({ "data-slot": "button", type: "button" });

/** What a search that found nothing says, and the ways on from it. */
export const NoSearchResults = Html.component({
  name: "NoSearchResults",
  props: Schema.Struct({
    onOpenCard: Schema.optional(OpenCardSchema),
    results: NoResults,
  }),
  model: Schema.Null,
  message: Message,
  events: NoResultsEvent,
  reads: { i18n: I18n, saving: Saving },
})
  .make({
    init: () => null,
    update: ($, message) => {
      if (message._tag !== "Saved") {
        return $.emit(message);
      }
      const { noteText } = $.props.results;
      return noteText === null || $.reads.saving
        ? $.model
        : $.run(
            SaveSearch.make({ onOpenCard: $.props.onOpenCard, text: noteText })
          );
    },
    view: (h) => {
      const {
        canSearchEverything,
        chips,
        hasFilters,
        noteText,
        query,
        suggestion,
        todo,
      } = h.props.results;
      const t = h.reads.i18n.t("search.results");
      const tCards = h.reads.i18n.t("screens.cards");
      let message = tCards("noFilterMatches");
      if (todo) {
        message = tCards("nothingLeftToDo");
      } else if (query) {
        message = t("noMatchesFor", { query });
      }
      // Split the translated template before inserting the user's text so a
      // suggestion containing markup or the placeholder stays plain text.
      const [before, after = ""] = t
        .markup("didYouMean", {
          suggestion: "{suggestion}",
          link: (text) => text,
        })
        .split("{suggestion}");

      return h.div.class("space-y-4 py-12 text-center").children(
        h.p
          .attr("dir", "auto")
          .class("text-muted-foreground break-words")
          .children(message),
        suggestion &&
          h.p.class("text-sm").children(
            before,
            button(h)
              .attr("dir", "auto")
              .class(
                buttonVariants({ variant: "link" }),
                "h-auto p-0 font-medium"
              )
              .on(
                "click",
                NoResultsEvent.UsedSuggestion({ search: suggestion })
              )
              .children(suggestion),
            after
          ),
        chips.length > 1 &&
          h.div.class("space-y-2").children(
            h.p
              .class("text-muted-foreground text-xs")
              .children(t("tryRemoving")),
            h.ul
              .attr("aria-label", t("filtersLabel"))
              .class("flex flex-wrap justify-center gap-1.5")
              .children(
                chips.map(({ key, label }) =>
                  h.li.key(key).children(
                    button(h)
                      .attrs({
                        "aria-label": t("removeFilter", { label }),
                        title: label,
                      })
                      .class(
                        buttonVariants({ variant: "outline" }),
                        "h-7 max-w-72 gap-1 px-2 text-xs"
                      )
                      .on("click", NoResultsEvent.RemovedChip({ key }))
                      .children(
                        h.span
                          .attr("dir", "auto")
                          .class("truncate")
                          .children(label),
                        Icon(h, X, { class: "size-3 opacity-60" })
                      )
                  )
                )
              )
          ),
        h.div.class("flex flex-wrap justify-center gap-2").children(
          noteText !== null &&
            button(h)
              .class(buttonVariants())
              .disabled(h.reads.saving)
              .on("click", { _tag: "Saved" })
              .children(t("saveAsNote")),
          canSearchEverything &&
            button(h)
              .class(buttonVariants())
              .on("click", NoResultsEvent.SearchedEverything())
              .children(t("searchEverything")),
          button(h)
            .class(buttonVariants({ variant: "outline" }))
            .on("click", NoResultsEvent.ClearedSearch())
            .children(
              tCards(query && !hasFilters ? "clearSearch" : "clearFilters")
            )
        )
      );
    },
  })
  .pipe(Component.provide(SaveSearch.layer));
