import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

/**
 * What the text preview worker (`textPreview.worker.ts`) does off the main
 * thread: Markdown's tokens (`lexMarkdown`) and a code block's highlighted
 * tree (lowlight's hast children). Both answers are plain data, sent as the
 * worker made them (structured clone), so `Schema.Any` passes them through.
 */
export class TextPreviewRpcs extends RpcGroup.make(
  Rpc.make("LexMarkdown", {
    payload: { source: Schema.String },
    success: Schema.Array(Schema.Any),
  }),
  Rpc.make("HighlightCode", {
    payload: { code: Schema.String, grammar: Schema.String },
    success: Schema.Array(Schema.Any),
  })
) {}
