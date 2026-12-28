import { Effect, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { SIGN_OUT_PATH } from "./authUrls";
import { clearLibrarySnapshot } from "./librarySnapshot";
import { clearLocaleCookie } from "./locale";
import { deleteLocalLibraries } from "./localLibrary/reader";
import { resetPostHogUser } from "./posthog-client";
import { endKeptPages } from "./share/forgetPages";

const endSession = Effect.suspend(() =>
  HttpClient.post(SIGN_OUT_PATH).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(
      HttpClientResponse.schemaBodyJson(Schema.Struct({ url: Schema.String }))
    ),
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch)
  )
);

/** Ends the session here and goes to WorkOS's logout URL. */
export const signOut: Effect.Effect<void, unknown> = Effect.gen(function* () {
  resetPostHogUser();
  yield* clearLibrarySnapshot;
  yield* endKeptPages;
  // Cards kept in this browser leave with the person.
  yield* deleteLocalLibraries;
  // The next account on this browser starts from its own language.
  clearLocaleCookie();
  const { url } = yield* endSession;
  window.location.assign(url);
});
