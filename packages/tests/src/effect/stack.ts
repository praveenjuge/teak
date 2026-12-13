import { Context, Layer } from "effect";
import { FetchHttpClient, type HttpClient } from "effect/http";
import { env } from "../helpers/env";

export interface StackUrls {
  readonly apiUrl: string;
  readonly appUrl: string;
  readonly emulatorUrl: string;
  readonly mcpUrl: string;
}

export class TeakStack extends Context.Service<TeakStack, StackUrls>()(
  "@teak/tests/effect/TeakStack"
) {
  static readonly layer = Layer.sync(TeakStack, () =>
    TeakStack.of({
      apiUrl: env.apiUrl,
      appUrl: env.appUrl,
      emulatorUrl: env.emulatorUrl,
      mcpUrl: env.mcpUrl,
    })
  );
}

export const StackLayer: Layer.Layer<TeakStack | HttpClient.HttpClient> =
  Layer.mergeAll(TeakStack.layer, FetchHttpClient.layer);
