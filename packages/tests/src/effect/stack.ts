import { Context, Layer } from "effect";
import { FetchHttpClient, type HttpClient } from "effect/http";
import { env } from "../helpers/env";

/** Where this checkout's running E2E stack answers. */
export interface StackUrls {
  /** The Core Worker's API origin, `/api` included. */
  readonly apiUrl: string;
  readonly appUrl: string;
  readonly emulatorUrl: string;
  readonly mcpUrl: string;
}

/** The running local stack the specs drive (`bun run e2e:stack`). */
export class TeakStack extends Context.Service<TeakStack, StackUrls>()(
  "@teak/tests/effect/TeakStack"
) {
  /** The stack this checkout runs, read from its stack state. */
  static readonly layer = Layer.sync(TeakStack, () =>
    TeakStack.of({
      apiUrl: env.apiUrl,
      appUrl: env.appUrl,
      emulatorUrl: env.emulatorUrl,
      mcpUrl: env.mcpUrl,
    })
  );
}

/** The stack and an `HttpClient` that calls it with the runtime's `fetch`. */
export const StackLayer: Layer.Layer<TeakStack | HttpClient.HttpClient> =
  Layer.mergeAll(TeakStack.layer, FetchHttpClient.layer);
