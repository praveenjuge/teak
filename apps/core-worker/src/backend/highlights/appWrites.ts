import { z } from "zod";
import { documentId } from "../reads/appApi";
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
    z.strictObject({
      cardId: documentId(),
      articleKey: z.string(),
      quote: z.string(),
      prefix: z.string().optional(),
      suffix: z.string().optional(),
      start: z.number(),
      end: z.number(),
      note: z.string().optional(),
    }),
    (ctx, args) => createHighlight(ctx, args, "reader")
  ),
  "highlight/highlights:updateNote": appWrite(
    z.strictObject({ highlightId: z.string(), note: z.string().nullable() }),
    (ctx, { highlightId, note }) =>
      updateHighlightNote(ctx, highlightId, note, "reader")
  ),
  "highlight/highlights:remove": appWrite(
    z.strictObject({ highlightId: z.string() }),
    (ctx, { highlightId }) => removeHighlight(ctx, highlightId, "reader")
  ),
};
