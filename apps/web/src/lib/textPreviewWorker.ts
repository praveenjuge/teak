import { BrowserWorker } from "@effect/platform-browser";
import { Context, Effect, Layer, ManagedRuntime } from "effect";
import { RpcClient, type RpcClientError } from "effect/rpc";
import type { Token } from "marked";
import type { HighlightNode } from "@/components/card-previews/highlightCode";
import { TextPreviewRpcs } from "@/workers/textPreviewRpcs";

export class TextPreviewWorker extends Context.Service<
  TextPreviewWorker,
  RpcClient.FromGroup<typeof TextPreviewRpcs, RpcClientError.RpcClientError>
>()("@teak/web/TextPreviewWorker") {
  static readonly layer = Layer.effect(
    TextPreviewWorker,
    RpcClient.make(TextPreviewRpcs)
  ).pipe(
    Layer.provide(RpcClient.layerProtocolWorker({ size: 1 })),
    Layer.provide(
      BrowserWorker.layer(
        () =>
          new Worker(
            new URL("../workers/textPreview.worker.ts", import.meta.url),
            { name: "teak-text-preview", type: "module" }
          )
      )
    )
  );
}

const runtime = ManagedRuntime.make(TextPreviewWorker.layer);

export const lexMarkdownInWorker = (source: string): Promise<Token[]> =>
  runtime.runPromise(
    TextPreviewWorker.use((worker) => worker.LexMarkdown({ source })).pipe(
      Effect.map((tokens) => tokens as Token[]),
      Effect.withSpan("textPreview.lexMarkdown")
    )
  );

export const highlightCodeInWorker = (
  grammar: string,
  code: string
): Promise<HighlightNode[]> =>
  runtime.runPromise(
    TextPreviewWorker.use((worker) =>
      worker.HighlightCode({ code, grammar })
    ).pipe(
      Effect.map((nodes) => nodes as HighlightNode[]),
      Effect.withSpan("textPreview.highlightCode")
    )
  );
