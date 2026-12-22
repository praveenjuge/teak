import { Effect, Layer, Schema, Stream } from "effect";
import * as Command from "effect/ui/Command";
import * as Mount from "effect/ui/Mount";
import type { CardHighlight, NewHighlight } from "@/lib/cardHighlights";
import { HighlightWriter } from "@/lib/highlightWriter";

const isObject = (value: unknown) =>
  typeof value === "object" && value !== null;
const Highlight = Schema.declare<CardHighlight>(
  (value): value is CardHighlight => isObject(value)
);
const Passage = Schema.declare<NewHighlight>((value): value is NewHighlight =>
  isObject(value)
);

const TypedNote = Schema.Struct({ highlight: Highlight, note: Schema.String });

export class CreateHighlight extends Command.Service<CreateHighlight>()(
  "highlights/Create",
  { args: { cardId: Schema.String, input: Passage } }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      HighlightWriter,
      (writer) =>
        ({ cardId, input }) =>
          writer.create(cardId, input)
    )
  );
}

export class SaveHighlightNote extends Command.Service<SaveHighlightNote>()(
  "highlights/SaveNote",
  { args: { highlight: Highlight, note: Schema.String } }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      HighlightWriter,
      (writer) =>
        ({ highlight, note }) =>
          writer.updateNote(highlight, note)
    )
  );
}

export class RemoveHighlight extends Command.Service<RemoveHighlight>()(
  "highlights/Remove",
  { args: { highlight: Highlight } }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      HighlightWriter,
      (writer) =>
        ({ highlight }) =>
          writer.remove(highlight)
    )
  );
}

export const highlightCommands = Layer.mergeAll(
  CreateHighlight.layer,
  RemoveHighlight.layer,
  SaveHighlightNote.layer
);

/** What the reader and the panel's list of highlights write with. */
export const highlightLayer = Layer.provideMerge(
  highlightCommands,
  HighlightWriter.layer
);

/** Saves a note still being typed when the reader closes. */
export const SaveTypedNote = Mount.make(
  "SaveTypedNote",
  { args: { typed: Schema.NullOr(TypedNote) } },
  (_reader: HTMLElement, first, changes) =>
    Effect.gen(function* () {
      const writer = yield* HighlightWriter;
      let { typed } = first;
      yield* Effect.addFinalizer(() =>
        typed ? writer.updateNote(typed.highlight, typed.note) : Effect.void
      );
      yield* Stream.runForEach(changes, (next) =>
        Effect.sync(() => {
          typed = next.typed;
        })
      );
      return yield* Effect.never;
    })
);
