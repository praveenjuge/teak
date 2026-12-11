/**
 * `teak-sdk/effect`: the Teak API for Effect programs. Every call is an
 * Effect that fails with a `TeakApiError` (`catchTag("TeakApiError")`),
 * interrupting one cancels its request, and listings are Streams.
 *
 * ```ts
 * import { Effect } from "effect";
 * import { staticTokenProvider } from "teak-sdk";
 * import { TeakClient } from "teak-sdk/effect";
 *
 * const program = Effect.gen(function* () {
 *   const teak = yield* TeakClient;
 *   return yield* teak.cards.create({ content: "A note from my script" });
 * });
 *
 * program.pipe(
 *   Effect.provide(
 *     TeakClient.layer({ tokenProvider: staticTokenProvider(key) })
 *   ),
 *   Effect.runPromise
 * );
 * ```
 *
 * `effect` is a peer dependency of this entry; the default `teak-sdk`
 * entry bundles its own copy and needs nothing installed.
 */
import { Context, Layer } from "effect";
import { makeTeakClient, type TeakEffectClient } from "./client";
import type { TeakClientOptions } from "./model";

export {
  type CreateCardFromFileEffectInput,
  makeTeakClient,
  type TeakEffectClient,
} from "./client";
export {
  AUTH_ERROR_CODES,
  ERROR_CODES,
  errorKindFor,
  TeakApiError,
  type TeakApiErrorCode,
  type TeakErrorKind,
  teakErrorKind,
} from "./errors";
export * from "./model";
export { buildCardsSearchParams } from "./parse";
export {
  DEFAULT_WAIT_TIMEOUT_MS,
  type WaitEffectOptions,
  waitForEffect,
} from "./waitEffect";

/** The Teak API client as a service; build it with `TeakClient.layer`. */
export class TeakClient extends Context.Service<TeakClient, TeakEffectClient>()(
  "teak-sdk/TeakClient"
) {
  /** A client for these options: base URL, token provider, retries. */
  static readonly layer = (options: TeakClientOptions) =>
    Layer.sync(TeakClient)(() => makeTeakClient(options));
}
