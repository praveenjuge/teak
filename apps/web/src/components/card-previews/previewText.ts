import type {
  PreparedText,
  PreparedView,
} from "@teak/shared/text/preparedText";
import { Effect, Schema } from "effect";
import * as Command from "effect/ui/Command";
import { rememberedText, requestPreparedText } from "./preparedTextCache";

/** An article's or a file's text, on its way from the server or ready to draw. */
export const PreviewText = Schema.Union([
  Schema.TaggedStruct("Loading", {}),
  Schema.TaggedStruct("Failed", {}),
  Schema.TaggedStruct("Ready", {
    text: Schema.declare<PreparedText>(
      (value): value is PreparedText =>
        typeof value === "object" && value !== null && "kind" in value
    ),
  }),
]);
export type PreviewText = typeof PreviewText.Type;

const previewOf = (text: PreparedText | null): PreviewText =>
  text ? { _tag: "Ready", text } : { _tag: "Failed" };

/** The text already in memory, or `Loading`: then run `LoadPreviewText`. */
export const previewTextNow = (cacheKey: string): PreviewText => {
  const text = rememberedText(cacheKey);
  return text ? previewOf(text) : { _tag: "Loading" };
};

/** What `LoadPreviewText` found. The key says which text it answers for. */
export const LoadedText = Schema.TaggedStruct("LoadedText", {
  cacheKey: Schema.String,
  text: PreviewText,
});

export const PreparedViewSchema = Schema.declare<PreparedView>(
  (value): value is PreparedView =>
    typeof value === "object" && value !== null && "kind" in value
);

export const LoadPreviewText = Command.make(
  "LoadPreviewText",
  {
    args: {
      cacheKey: Schema.String,
      fileUrl: Schema.String,
      view: PreparedViewSchema,
    },
  },
  (request) =>
    requestPreparedText(request).pipe(
      Effect.orElseSucceed(() => null),
      Effect.map((text) =>
        LoadedText.make({ cacheKey: request.cacheKey, text: previewOf(text) })
      )
    )
);
