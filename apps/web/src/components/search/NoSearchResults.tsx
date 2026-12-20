import { useTranslations } from "@teak/i18n/react";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { X } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";

export interface RemovableSearchChip {
  key: string;
  label: string;
  onRemove: () => void;
}

export interface NoSearchResultsProps {
  chips: readonly RemovableSearchChip[];
  /** Something other than the words narrows the search, so clearing it clears filters. */
  hasFilters: boolean;
  onClearAll: () => void;
  onSaveAsNote?: () => void;
  onSearchEverything?: () => void;
  onUseSuggestion?: (search: string) => void;
  query: string;
  /** A save from "Save as a note" is in flight, so it can't start twice. */
  savingNote?: boolean;
  suggestion?: string | null;
  todo?: boolean;
}

const Action = UiSchema.TaggedEnum({
  Clear: {},
  Save: {},
  SearchEverything: {},
  Remove: { key: Schema.String },
  Suggest: {},
});
const Props = Schema.Struct({
  message: Schema.String,
  savingNote: Schema.Boolean,
  save: Schema.NullOr(Schema.String),
  everything: Schema.NullOr(Schema.String),
  clear: Schema.String,
  suggestion: Schema.NullOr(
    Schema.Struct({
      before: Schema.String,
      after: Schema.String,
      value: Schema.String,
    })
  ),
  filtersLabel: Schema.String,
  tryRemoving: Schema.String,
  chips: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      label: Schema.String,
      remove: Schema.String,
    })
  ),
});
type H = Html.H<typeof Action.Type>;
type Data = typeof Props.Type;
function button(h: H) {
  return h.button.attrs({ "data-slot": "button", type: "button" });
}

function filters(h: H, p: Data) {
  if (p.chips.length <= 1) {
    return;
  }
  const chips = p.chips.map((chip) =>
    h.li.key(chip.key).children(
      button(h)
        .attrs({ "aria-label": chip.remove, title: chip.label })
        .class(
          buttonVariants({ variant: "outline" }),
          "h-7 max-w-72 gap-1 px-2 text-xs"
        )
        .on("click", Action.Remove({ key: chip.key }))
        .children(
          h.span.attr("dir", "auto").class("truncate").children(chip.label),
          Icon(h, X, { class: "size-3 opacity-60" })
        )
    )
  );
  return h.div
    .class("space-y-2")
    .children(
      h.p.class("text-muted-foreground text-xs").children(p.tryRemoving),
      h.ul
        .attr("aria-label", p.filtersLabel)
        .class("flex flex-wrap justify-center gap-1.5")
        .children(chips)
    );
}

const Results = Html.component({
  name: "NoSearchResults",
  props: Props,
  model: Schema.Struct({}),
  message: Action,
  events: Action,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) => {
    const p = h.props;
    const suggestion =
      p.suggestion &&
      h.p.class("text-sm").children(
        p.suggestion.before,
        button(h)
          .attr("dir", "auto")
          .class(buttonVariants({ variant: "link" }), "h-auto p-0 font-medium")
          .on("click", Action.Suggest())
          .children(p.suggestion.value),
        p.suggestion.after
      );
    const actions = h.div.class("flex flex-wrap justify-center gap-2").children(
      p.save &&
        button(h)
          .class(buttonVariants())
          .disabled(p.savingNote)
          .on("click", Action.Save())
          .children(p.save),
      p.everything &&
        button(h)
          .class(buttonVariants())
          .on("click", Action.SearchEverything())
          .children(p.everything),
      button(h)
        .class(buttonVariants({ variant: "outline" }))
        .on("click", Action.Clear())
        .children(p.clear)
    );
    return h.div
      .class("space-y-4 py-12 text-center")
      .children(
        h.p
          .attr("dir", "auto")
          .class("text-muted-foreground break-words")
          .children(p.message),
        suggestion,
        filters(h, p),
        actions
      );
  },
});

export function NoSearchResults({
  chips,
  hasFilters,
  onClearAll,
  onSaveAsNote,
  onSearchEverything,
  onUseSuggestion,
  query,
  savingNote = false,
  suggestion,
  todo = false,
}: NoSearchResultsProps) {
  const t = useTranslations("search.results");
  const tCards = useTranslations("screens.cards");
  let message = tCards("noFilterMatches");
  if (todo) {
    message = tCards("nothingLeftToDo");
  } else if (query) {
    message = t("noMatchesFor", { query });
  }
  // Split the translated template before inserting the user's text so a
  // suggestion containing markup or the placeholder stays plain text.
  const [before, after = ""] = t
    .markup("didYouMean", { suggestion: "{suggestion}", link: (text) => text })
    .split("{suggestion}");
  function onEmit(action: typeof Action.Type) {
    switch (action._tag) {
      case "Clear":
        onClearAll();
        break;
      case "SearchEverything":
        onSearchEverything?.();
        break;
      case "Remove":
        chips.find((chip) => chip.key === action.key)?.onRemove();
        break;
      case "Save":
        if (!savingNote) {
          onSaveAsNote?.();
        }
        break;
      case "Suggest":
        if (suggestion) {
          onUseSuggestion?.(suggestion);
        }
        break;
      default:
        break;
    }
  }
  return (
    <EffectView
      component={Results}
      onEmit={onEmit}
      props={{
        message,
        savingNote,
        save: onSaveAsNote ? t("saveAsNote") : null,
        everything: onSearchEverything ? t("searchEverything") : null,
        clear:
          query && !hasFilters ? tCards("clearSearch") : tCards("clearFilters"),
        suggestion:
          suggestion && onUseSuggestion
            ? { before, after, value: suggestion }
            : null,
        filtersLabel: t("filtersLabel"),
        tryRemoving: t("tryRemoving"),
        chips: chips.map(({ key, label }) => ({
          key,
          label,
          remove: t("removeFilter", { label }),
        })),
      }}
    />
  );
}
