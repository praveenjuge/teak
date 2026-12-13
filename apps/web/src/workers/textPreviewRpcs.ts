import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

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
