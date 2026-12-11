import { Schema } from "effect";
import { DocumentId } from "../reads/appApi";
import { type AppWrites, appWrite } from "../writes/appWrite";
import {
  createHighlight,
  removeHighlight,
  updateHighlightNote,
} from "./highlights";

// The app API's highlights mutations in the backend (`highlight/highlights.ts`),
// made in the reader.
export const HIGHLIGHT_APP_WRITES: AppWrites = {
  "highlight/highlights:create": appWrite(
    Schema.Struct({
      cardId: DocumentId,
      articleKey: Schema.String,
      quote: Schema.String,
      prefix: Schema.optional(Schema.String),
      suffix: Schema.optional(Schema.String),
      start: Schema.Finite,
      end: Schema.Finite,
      note: Schema.optional(Schema.String),
    }),
    (ctx, args) => createHighlight(ctx, args, "reader")
  ),
  "highlight/highlights:updateNote": appWrite(
    Schema.Struct({
      highlightId: Schema.String,
      note: Schema.NullOr(Schema.String),
    }),
    (ctx, { highlightId, note }) =>
      updateHighlightNote(ctx, highlightId, note, "reader")
  ),
  "highlight/highlights:remove": appWrite(
    Schema.Struct({ highlightId: Schema.String }),
    (ctx, { highlightId }) => removeHighlight(ctx, highlightId, "reader")
  ),
};
