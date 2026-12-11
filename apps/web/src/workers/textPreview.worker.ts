// Must load first: see workerDocument.ts.
import "./workerDocument";
import { BrowserRuntime, BrowserWorkerRunner } from "@effect/platform-browser";
import { lexMarkdown } from "@teak/shared/markdownTokens";
import { Effect, Layer } from "effect";
import { RpcServer } from "effect/rpc";
import { highlightCode } from "@/components/card-previews/highlightCode";
import { TextPreviewRpcs } from "./textPreviewRpcs";

// The text preview worker: lexes long Markdown and highlights long code so
// a large document never stalls the page (`lib/textPreviewWorker.ts`).

const handlers = TextPreviewRpcs.toLayer({
  HighlightCode: ({ code, grammar }) =>
    Effect.sync(() => highlightCode(grammar, code)),
  LexMarkdown: ({ source }) => Effect.sync(() => lexMarkdown(source)),
});

const server = RpcServer.layer(TextPreviewRpcs).pipe(
  Layer.provide(handlers),
  Layer.provide(RpcServer.layerProtocolWorkerRunner),
  Layer.provide(BrowserWorkerRunner.layer)
);

BrowserRuntime.runMain(Layer.launch(server));
