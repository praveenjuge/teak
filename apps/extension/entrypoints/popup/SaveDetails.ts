import { MAX_TAG_NAME_LENGTH } from "@teak/shared/tags";
import { Context, Effect, Layer, Schema, Stream } from "effect";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Check, X } from "vadivam";
import { MAX_PATCH_TAGS } from "../../lib/cardPatch";
import {
  type CardFields,
  changeBetween,
  confirmChange,
  EMPTY_FIELDS,
  unsendFailedChange,
} from "../../lib/draftSync";
import { suggestTags } from "../../lib/recentTags";
import { MESSAGE_TYPES, type PatchCardPayload } from "../../types/messages";
import { type DraftPort, Extension } from "./Extension";
import { Button, I18n, Icon, translate } from "./view";

const NOTE_SAVED_MS = 1000;

const Fields = Schema.Struct({
  notes: Schema.String,
  tags: Schema.Array(Schema.String),
});

/** A change the popup sent, as `changeBetween` makes it. */
const Change = Schema.Struct({
  addedTags: Schema.optionalKey(Schema.Array(Schema.String)),
  cardId: Schema.String,
  notes: Schema.optionalKey(Schema.NullOr(Schema.String)),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
});
type Change = typeof Change.Type;

/** How a patch ended, as the popup words it. */
const PatchOutcome = Schema.Literals([
  "updated",
  "unauthenticated",
  "rateLimited",
  "unreachable",
  "failed",
]);

export const SaveDetailsMessage = UiSchema.TaggedEnum({
  BlurredNotes: {},
  BlurredTags: {},
  ChangedElsewhere: {},
  ChangedNotes: { notes: Schema.String },
  ChangedTagInput: { value: Schema.String },
  ClickedRemoveTag: { tag: Schema.String },
  ClickedRetryLoad: {},
  ClickedRetrySave: {},
  FailedLoadDetails: {},
  FinishedPatch: { change: Change, outcome: PatchOutcome },
  FocusedNotes: {},
  FocusedTags: {},
  HidNoteSaved: {},
  LoadedDetails: {
    card: Schema.NullOr(Fields),
    libraryTags: Schema.Array(Schema.String),
  },
  LoadedRecentTags: { tags: Schema.Array(Schema.String) },
  MovedHighlight: { down: Schema.Boolean },
  PickedSuggestion: { tag: Schema.String },
  PressedBackspace: {},
  PressedComma: {},
  PressedEnter: {},
});

export const SaveDetailsEvents = UiSchema.TaggedEnum({ KeptOpen: {} });

/** Failures the popup words itself, in its own language. */
const OUTCOME_BY_CODE: Record<string, "rateLimited" | "unreachable"> = {
  NETWORK: "unreachable",
  RATE_LIMITED: "rateLimited",
};

/** Loads the card's tags and note, and the library's tags to suggest. */
export class LoadDetails extends Command.Service<LoadDetails>()(
  "teak/extension/popup/LoadDetails",
  {
    args: { alreadySaved: Schema.Boolean, cardId: Schema.String },
    mode: "switch",
    success: SaveDetailsMessage,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const extension = yield* Extension;
      return ({ alreadySaved, cardId }) =>
        extension
          .send({
            payload: { alreadySaved, cardId },
            type: MESSAGE_TYPES.LOAD_SAVE_DETAILS,
          })
          .pipe(
            Effect.map((answer) => {
              const result = Schema.decodeUnknownOption(DetailsAnswer)(answer);
              return result._tag === "Some"
                ? SaveDetailsMessage.LoadedDetails({
                    card: result.value.card ?? null,
                    libraryTags: result.value.libraryTags,
                  })
                : SaveDetailsMessage.FailedLoadDetails();
            }),
            Effect.orElseSucceed(() => SaveDetailsMessage.FailedLoadDetails())
          );
    })
  );
}

const DetailsAnswer = Schema.Struct({
  card: Schema.optional(Fields),
  libraryTags: Schema.Array(Schema.String),
  status: Schema.Literal("ok"),
});

export class LoadRecentTags extends Command.Service<LoadRecentTags>()(
  "teak/extension/popup/LoadRecentTags",
  { args: { userId: Schema.String }, success: SaveDetailsMessage }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const extension = yield* Extension;
      return ({ userId }) =>
        extension
          .recentTags(userId)
          .pipe(
            Effect.map((tags) => SaveDetailsMessage.LoadedRecentTags({ tags }))
          );
    })
  );
}

const outcomeOf = (answer: unknown): typeof PatchOutcome.Type => {
  if (typeof answer !== "object" || answer === null || !("status" in answer)) {
    return "failed";
  }
  if (answer.status === "updated" || answer.status === "unauthenticated") {
    return answer.status;
  }
  const code =
    "code" in answer && typeof answer.code === "string" ? answer.code : "";
  return OUTCOME_BY_CODE[code] ?? "failed";
};

/** Saves a change to the card's tags or note. Saves go one at a time, in order. */
export class PatchCard extends Command.Service<PatchCard>()(
  "teak/extension/popup/PatchCard",
  { args: { change: Change }, mode: "queue", success: SaveDetailsMessage }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const extension = yield* Extension;
      return ({ change }) =>
        extension
          .send({
            payload: toPayload(change),
            type: MESSAGE_TYPES.PATCH_CARD,
          })
          .pipe(
            Effect.map(outcomeOf),
            Effect.orElseSucceed(() => "failed" as const),
            Effect.map((outcome) =>
              SaveDetailsMessage.FinishedPatch({ change, outcome })
            )
          );
    })
  );
}

const toPayload = (change: Change): PatchCardPayload => ({
  cardId: change.cardId,
  ...(change.addedTags ? { addedTags: [...change.addedTags] } : {}),
  ...(change.notes === undefined ? {} : { notes: change.notes }),
  ...(change.tags ? { tags: [...change.tags] } : {}),
});

/** This card's open draft port, one per details panel. */
class SaveDetailsPort extends Context.Service<SaveDetailsPort, DraftPort>()(
  "teak/extension/popup/SaveDetailsPort"
) {
  static readonly layer = Layer.effect(
    SaveDetailsPort,
    Effect.gen(function* () {
      const extension = yield* Extension;
      return yield* extension.openDraftPort;
    })
  );
}

/**
 * Hands the background the unsaved draft, so it can save the draft if the
 * popup closes first.
 */
export class PostDraft extends Command.Service<PostDraft>()(
  "teak/extension/popup/PostDraft",
  { args: { draft: Schema.NullOr(Change) } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const port = yield* SaveDetailsPort;
      return ({ draft }) => port.post(draft ? toPayload(draft) : null);
    })
  );
}

const SaveDetailsDef = Html.component({
  events: SaveDetailsEvents,
  message: SaveDetailsMessage,
  model: Schema.Struct({
    /** What Teak holds, what went out last, and what the fields show. */
    confirmed: Fields,
    current: Fields,
    highlighted: Schema.Number,
    libraryTags: Schema.Array(Schema.String),
    load: Schema.Literals(["loading", "error", "ready"]),
    /** Counts the note's saves, so each one shows "Saved" for a second. */
    noteSaves: Schema.Number,
    noteSaved: Schema.Boolean,
    recentTags: Schema.Array(Schema.String),
    saveError: Schema.NullOr(Schema.String),
    sent: Fields,
    /** Teak changed the card while the popup had edits; read it once they save. */
    staleElsewhere: Schema.Boolean,
    tagError: Schema.NullOr(Schema.String),
    tagFocused: Schema.Boolean,
    tagInput: Schema.String,
  }),
  name: "SaveDetails",
  props: Schema.Struct({
    alreadySaved: Schema.Boolean,
    cardId: Schema.String,
    i18n: I18n,
    userId: Schema.String,
  }),
});

type Model = typeof SaveDetailsDef.model.Type;
type Props = typeof SaveDetailsDef.props.Type;

const draftOf = (model: Model, props: Props): Change | null =>
  model.load === "ready"
    ? changeBetween(props.cardId, model.current, model.confirmed)
    : null;

const suggestionsOf = (model: Model) =>
  model.tagFocused
    ? suggestTags({
        library: model.libraryTags,
        query: model.tagInput,
        recent: model.recentTags,
        selected: model.current.tags,
      })
    : [];

const sameFields = (a: CardFields, b: CardFields) =>
  a.notes === b.notes &&
  a.tags.length === b.tags.length &&
  a.tags.every((tag, index) => tag === b.tags[index]);

/** Nothing typed that isn't saved, and no save on its way. */
const settled = (model: Model) =>
  sameFields(model.current, model.confirmed) &&
  sameFields(model.sent, model.confirmed);

const withTags = (model: Model, tags: readonly string[]): Model => ({
  ...model,
  current: { ...model.current, tags },
});

/** Adds a typed or picked tag; null when it can't be added and the error shows. */
const addTag = (model: Model, raw: string): Model | null => {
  const name = raw.trim();
  if (!name) {
    return model;
  }
  if (name.length > MAX_TAG_NAME_LENGTH) {
    return null;
  }
  const key = name.toLowerCase();
  const tags = model.current.tags;
  const known = tags.some((tag) => tag.toLowerCase() === key);
  if (!known && tags.length >= MAX_PATCH_TAGS) {
    return null;
  }
  const next = known ? model : withTags(model, [...tags, name]);
  return { ...next, highlighted: -1, tagError: null, tagInput: "" };
};

const tagErrorFor = (props: Props, raw: string) => {
  const t = translate(props.i18n, "extension.popup.details");
  return raw.trim().length > MAX_TAG_NAME_LENGTH
    ? t("tagTooLong", { max: MAX_TAG_NAME_LENGTH })
    : t("tooManyTags", { max: MAX_PATCH_TAGS });
};

const failureMessage = (
  props: Props,
  outcome: typeof PatchOutcome.Type,
  tags: boolean
) => {
  const t = translate(props.i18n, "extension.popup.details");
  if (outcome === "unauthenticated") {
    return t("signInAgain");
  }
  if (outcome === "rateLimited" || outcome === "unreachable") {
    return translate(props.i18n, "extension.popup.status")(outcome);
  }
  return tags ? t("tagsFailed") : t("noteFailed");
};

export const SaveDetailsNoDeps = SaveDetailsDef.make({
  init: ($) =>
    $.set({
      confirmed: EMPTY_FIELDS,
      current: EMPTY_FIELDS,
      highlighted: -1,
      libraryTags: [],
      load: $.props.alreadySaved ? "loading" : "ready",
      noteSaved: false,
      noteSaves: 0,
      recentTags: [],
      saveError: null,
      sent: EMPTY_FIELDS,
      staleElsewhere: false,
      tagError: null,
      tagFocused: false,
      tagInput: "",
    })
      .run(LoadRecentTags.make({ userId: $.props.userId }))
      .run(
        LoadDetails.make({
          alreadySaved: $.props.alreadySaved,
          cardId: $.props.cardId,
        })
      ),
  update: ($, message) => {
    const props = $.props;
    // Every edit hands the background the new draft. Once the edits have
    // saved, a change from elsewhere that waited for them is read in.
    const edited = (model: Model) => {
      const reread =
        model.staleElsewhere && model.load === "ready" && settled(model);
      const next: Model = reread ? { ...model, staleElsewhere: false } : model;
      const set = $.set(next).run(
        PostDraft.make({ draft: draftOf(next, props) })
      );
      return reread
        ? set.run(
            LoadDetails.make({ alreadySaved: true, cardId: props.cardId })
          )
        : set;
    };
    // Sends what changed since the last send.
    const saved = (model: Model) => {
      const change =
        model.load === "ready"
          ? changeBetween(props.cardId, model.current, model.sent)
          : null;
      if (!change) {
        return edited(model);
      }
      const next: Model = { ...model, sent: model.current };
      return $.set(next)
        .run(PostDraft.make({ draft: draftOf(next, props) }))
        .run(PatchCard.make({ change }));
    };
    const tagFailed = (raw: string) =>
      $.set({ ...$.model, tagError: tagErrorFor(props, raw) });

    return SaveDetailsMessage.match(message, {
      BlurredNotes: () => saved($.model),
      BlurredTags: () => {
        const blurred: Model = {
          ...$.model,
          highlighted: -1,
          tagFocused: false,
        };
        return saved(addTag(blurred, blurred.tagInput) ?? blurred);
      },
      // Teak changed this card (processing, another app): read it again now,
      // or once the popup's own edits have saved.
      ChangedElsewhere: () => {
        if ($.model.load !== "ready") {
          return $.model;
        }
        return settled($.model)
          ? $.set($.model).run(
              LoadDetails.make({ alreadySaved: true, cardId: props.cardId })
            )
          : $.set({ ...$.model, staleElsewhere: true });
      },
      ChangedNotes: ({ notes }) =>
        edited({ ...$.model, current: { ...$.model.current, notes } }),
      ChangedTagInput: ({ value }) =>
        $.set({ ...$.model, highlighted: -1, tagError: null, tagInput: value }),
      ClickedRemoveTag: ({ tag }) =>
        saved(
          withTags(
            $.model,
            $.model.current.tags.filter((name) => name !== tag)
          )
        ),
      ClickedRetryLoad: () =>
        $.set({ ...$.model, load: props.alreadySaved ? "loading" : "ready" })
          .run(LoadRecentTags.make({ userId: props.userId }))
          .run(
            LoadDetails.make({
              alreadySaved: props.alreadySaved,
              cardId: props.cardId,
            })
          ),
      ClickedRetrySave: () => saved($.model),
      FailedLoadDetails: () =>
        $.set({ ...$.model, load: props.alreadySaved ? "error" : "ready" }),
      FinishedPatch: ({ change, outcome }) => {
        const model = $.model;
        if (outcome === "updated") {
          const next: Model = {
            ...model,
            confirmed: confirmChange(model.confirmed, toPayload(change)),
            noteSaved: change.notes === undefined ? model.noteSaved : true,
            noteSaves:
              change.notes === undefined
                ? model.noteSaves
                : model.noteSaves + 1,
            saveError: null,
          };
          return edited(next);
        }
        return edited({
          ...model,
          saveError: failureMessage(props, outcome, change.tags !== undefined),
          sent: unsendFailedChange(
            model.sent,
            toPayload(change),
            model.confirmed
          ),
        });
      },
      FocusedNotes: () => $.emit(SaveDetailsEvents.KeptOpen()),
      FocusedTags: () =>
        $.set({ ...$.model, tagFocused: true }).emit(
          SaveDetailsEvents.KeptOpen()
        ),
      HidNoteSaved: () => $.set({ ...$.model, noteSaved: false }),
      LoadedDetails: ({ card, libraryTags }) => {
        // Edits typed while the card loaded win over what it held; it is
        // read again once they save.
        const fields: CardFields | null =
          card && ($.model.load !== "ready" || settled($.model)) ? card : null;
        return $.set({
          ...$.model,
          staleElsewhere: $.model.staleElsewhere || (card !== null && !fields),
          ...(fields
            ? { confirmed: fields, current: fields, sent: fields }
            : {}),
          libraryTags,
          load: "ready",
        });
      },
      LoadedRecentTags: ({ tags }) => $.set({ ...$.model, recentTags: tags }),
      MovedHighlight: ({ down }) => {
        const last = suggestionsOf($.model).length - 1;
        const index = $.model.highlighted;
        const count = last + 1;
        const highlighted = down
          ? (index + 1) % count
          : (Math.max(index, 0) - 1 + count) % count;
        return $.set({ ...$.model, highlighted });
      },
      PickedSuggestion: ({ tag }) => {
        const next = addTag($.model, tag);
        return next ? saved(next) : tagFailed(tag);
      },
      PressedBackspace: () =>
        edited(withTags($.model, $.model.current.tags.slice(0, -1))),
      PressedComma: () => {
        const next = addTag($.model, $.model.tagInput);
        return next ? edited(next) : tagFailed($.model.tagInput);
      },
      PressedEnter: () => {
        const raw =
          suggestionsOf($.model)[$.model.highlighted] ?? $.model.tagInput;
        const next = addTag($.model, raw);
        return next ? saved(next) : tagFailed(raw);
      },
    });
  },
  subscriptions: ({ model, props }) => [
    model.load === "ready" &&
      Subscription.make("changedElsewhere", props.cardId, (cardId) =>
        Stream.unwrap(
          Effect.map(Extension, (extension) => extension.libraryChanges)
        ).pipe(
          Stream.filter(
            (change) => !change.resync && change.cardIds.includes(cardId)
          ),
          Stream.map(() => SaveDetailsMessage.ChangedElsewhere())
        )
      ),
    model.noteSaved &&
      Subscription.make("noteSaved", model.noteSaves, () =>
        Stream.fromEffect(
          Effect.as(
            Effect.sleep(NOTE_SAVED_MS),
            SaveDetailsMessage.HidNoteSaved()
          )
        )
      ),
  ],
  view: (h, model) => {
    const t = translate(h.props.i18n, "extension.popup.details");
    if (model.load === "loading") {
      return h.div
        .attrs({ "aria-busy": "true", role: "status" })
        .class("w-full space-y-2 p-3")
        .children(
          h.span.class("sr-only").children(t("loadingTags")),
          h.div.class("bg-muted h-6 w-1/2 animate-pulse rounded-md"),
          h.div.class("bg-muted h-12 w-full animate-pulse rounded-md")
        );
    }
    if (model.load === "error") {
      return h.div
        .attr("role", "alert")
        .class(
          "flex w-full items-center justify-between gap-2 py-1.5 pr-1.5 pl-3 text-left text-xs"
        )
        .children(
          h.span.class("text-muted-foreground").children(t("loadFailed")),
          Button(h, {
            class: "h-7 px-2.5 text-xs",
            size: "sm",
            variant: "ghost",
          })
            .on("click", SaveDetailsMessage.ClickedRetryLoad())
            .children(t("retry"))
        );
    }
    const tags = model.current.tags;
    const suggestions = suggestionsOf(model);
    return h.div
      .class(
        "w-full text-left transition-opacity duration-150 starting:opacity-0"
      )
      .children(
        h.div
          .class(
            "focus-within:bg-muted/40 space-y-2 px-2 py-2 transition-colors"
          )
          .children(
            h.div.class("flex min-h-7 flex-wrap items-center gap-1").children(
              ...tags.map((tag) =>
                h.span
                  .key(tag)
                  .class(
                    "bg-secondary text-secondary-foreground inline-flex h-6 max-w-full items-center gap-0.5 rounded-md pr-0.5 pl-2 text-xs"
                  )
                  .children(
                    h.span
                      .attrs({ dir: "auto", title: tag })
                      .class("max-w-40 truncate")
                      .children(tag),
                    h.button
                      .attrs({
                        "aria-label": t("removeTag", { tag }),
                        type: "button",
                      })
                      .class(
                        "text-muted-foreground hover:bg-foreground/10 hover:text-foreground flex size-5 shrink-0 items-center justify-center rounded-sm"
                      )
                      .on("click", SaveDetailsMessage.ClickedRemoveTag({ tag }))
                      .children(Icon(h, X, { class: "size-3" }))
                  )
              ),
              h.input
                .attrs({
                  "aria-activedescendant":
                    model.highlighted >= 0
                      ? `teak-tag-option-${model.highlighted}`
                      : undefined,
                  "aria-autocomplete": "list",
                  "aria-controls": "teak-tag-options",
                  "aria-expanded": suggestions.length > 0 ? "true" : "false",
                  "aria-invalid": model.tagError ? "true" : undefined,
                  "aria-label": t("tags"),
                  enterkeyhint: "done",
                  placeholder: tags.length ? "" : t("addTags"),
                  role: "combobox",
                })
                .class(
                  "placeholder:text-muted-foreground h-6 min-w-24 flex-1 bg-transparent px-1 text-sm outline-none"
                )
                .value(model.tagInput)
                .on("input", ({ value }) =>
                  SaveDetailsMessage.ChangedTagInput({ value })
                )
                .on("focus", SaveDetailsMessage.FocusedTags())
                .on("blur", SaveDetailsMessage.BlurredTags())
                .on(
                  "keydown",
                  ({ composing, key }) => {
                    if (composing) {
                      return;
                    }
                    if (key === "ArrowDown" || key === "ArrowUp") {
                      return suggestions.length > 0
                        ? SaveDetailsMessage.MovedHighlight({
                            down: key === "ArrowDown",
                          })
                        : undefined;
                    }
                    if (key === "Enter") {
                      return SaveDetailsMessage.PressedEnter();
                    }
                    if (key === "," && model.tagInput.trim()) {
                      return SaveDetailsMessage.PressedComma();
                    }
                    if (
                      key === "Backspace" &&
                      !model.tagInput &&
                      tags.length > 0
                    ) {
                      return SaveDetailsMessage.PressedBackspace();
                    }
                  },
                  { preventDefault: true }
                )
            ),
            suggestions.length > 0
              ? h.div
                  .attrs({
                    "aria-label": t("suggestedTags"),
                    id: "teak-tag-options",
                    role: "listbox",
                  })
                  .class("flex flex-wrap gap-1")
                  .children(
                    ...suggestions.map((tag, index) =>
                      h.div
                        .key(tag)
                        .attrs({
                          "aria-selected":
                            index === model.highlighted ? "true" : "false",
                          dir: "auto",
                          id: `teak-tag-option-${index}`,
                          role: "option",
                          tabindex: "-1",
                          title: tag,
                        })
                        .class(
                          "text-muted-foreground hover:bg-accent hover:text-foreground aria-selected:bg-accent aria-selected:text-foreground inline-flex h-6 max-w-40 cursor-default items-center rounded-md border border-dashed px-2 text-xs hover:border-solid aria-selected:border-solid"
                        )
                        // Keeps focus in the input, so it doesn't blur first.
                        .on(
                          "mousedown",
                          SaveDetailsMessage.PickedSuggestion({ tag }),
                          { preventDefault: true }
                        )
                        .children(h.span.class("truncate").children(tag))
                    )
                  )
              : null,
            model.tagError
              ? h.p
                  .attr("role", "alert")
                  .class("text-destructive px-1 text-xs")
                  .children(model.tagError)
              : null
          ),
        h.div
          .class("focus-within:bg-muted/40 relative border-t transition-colors")
          .children(
            h.textarea
              .attrs({
                "aria-label": t("note"),
                dir: "auto",
                placeholder: t("addNote"),
              })
              .class(
                "placeholder:text-muted-foreground block field-sizing-content max-h-[8.5rem] min-h-16 w-full resize-none overflow-y-auto bg-transparent px-3 py-2.5 text-sm outline-none"
              )
              .value(model.current.notes)
              .on("input", ({ value }) =>
                SaveDetailsMessage.ChangedNotes({ notes: value })
              )
              .on("focus", SaveDetailsMessage.FocusedNotes())
              .on("blur", SaveDetailsMessage.BlurredNotes()),
            model.noteSaved
              ? h.span
                  .attr("aria-live", "polite")
                  .class(
                    "pointer-events-none absolute right-2 bottom-1.5 inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400"
                  )
                  .children(Icon(h, Check, { class: "size-3" }), t("saved"))
              : null
          ),
        model.saveError
          ? h.div
              .attr("role", "alert")
              .class(
                "bg-destructive/10 text-destructive flex items-center justify-between gap-2 border-t py-1 pr-1.5 pl-3 text-xs"
              )
              .children(
                h.span(model.saveError),
                Button(h, {
                  class: "h-7 px-2.5 text-xs",
                  size: "sm",
                  variant: "ghost",
                })
                  .on("click", SaveDetailsMessage.ClickedRetrySave())
                  .children(t("retry"))
              )
          : null
      );
  },
});

/** The details panel with its own draft port, opened while it shows. */
export const SaveDetails = SaveDetailsNoDeps.pipe(
  // A function of props builds the Layers once per panel, port included.
  Component.provide((_props: Props) =>
    Layer.mergeAll(
      LoadDetails.layer,
      LoadRecentTags.layer,
      PatchCard.layer,
      PostDraft.layer.pipe(Layer.provide(SaveDetailsPort.layer))
    )
  )
);

/** The tag and note rows, greyed out, while the page saves, so the card doesn't jump when they arrive. */
export const DetailsPlaceholder = <M>(h: Html.H<M>, i18n: typeof I18n.Type) => {
  const t = translate(i18n, "extension.popup.details");
  return h.div
    .attr("aria-hidden", "true")
    .class("text-muted-foreground/60 text-sm")
    .children(
      h.p.class("flex min-h-11 items-center px-3").children(t("addTags")),
      h.p.class("min-h-16 border-t px-3 py-2.5").children(t("addNote"))
    );
};
