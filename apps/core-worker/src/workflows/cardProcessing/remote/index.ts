import type { RemoteLookupInput } from "@teak/shared/linkCategory/remoteDetails";
import { Cause, Effect } from "effect";
import { errorMessage } from "../../../errors";
import { runObserved } from "../../../services/observability";
import { readAppleMusicDetails } from "./appleMusic";
import { arxivDetails } from "./arxiv";
import type { RemoteDetails, RemoteFetchDeps, RemoteSource } from "./common";
import { findIsbn, openLibraryDetails } from "./openLibrary";
import { spotifyDetails } from "./spotify";
import { wikipediaDetails } from "./wikipedia";

export type { RemoteLookupInput } from "@teak/shared/linkCategory/remoteDetails";
export type { RemoteDetails, RemoteFetchDeps, RemoteSource } from "./common";

export const remoteSourceFor = (
  input: RemoteLookupInput
): RemoteSource | null => {
  switch (input.provider) {
    case "wikipedia":
      return "wikipedia";
    case "arxiv":
      return "arxiv";
    case "spotify":
      return "spotify";
    case "apple":
      if (input.category === "music") {
        return "apple_music";
      }
      break;
    // Amazon files books under products; an ISBN in the link marks a book.
    case "amazon":
      return findIsbn(input) ? "open_library" : null;
    default:
      break;
  }
  return input.category === "book" && findIsbn(input) ? "open_library" : null;
};

/** The details a link's own site gives; null when it has none or failed. */
export const remoteDetails = (
  input: RemoteLookupInput,
  deps: RemoteFetchDeps
): Effect.Effect<RemoteDetails | null> =>
  Effect.suspend((): Effect.Effect<RemoteDetails | null> => {
    switch (remoteSourceFor(input)) {
      case "wikipedia":
        return wikipediaDetails(input.sourceUrl, deps);
      case "arxiv":
        return arxivDetails(input.sourceUrl, deps);
      case "spotify":
        return spotifyDetails(input.sourceUrl, input.rawMap, deps);
      case "apple_music":
        return Effect.sync(() =>
          readAppleMusicDetails(input.sourceUrl, input.rawMap, input.entities)
        );
      case "open_library": {
        const isbn = findIsbn(input);
        return isbn ? openLibraryDetails(isbn, deps) : Effect.succeed(null);
      }
      default:
        return Effect.succeed(null);
    }
  }).pipe(
    // A bug in a reader must not fail the card: log it and go without.
    Effect.catchCause((cause) =>
      Effect.logWarning("[categorization] Site details unavailable", {
        message: errorMessage(Cause.squash(cause)),
      }).pipe(Effect.as(null))
    )
  );

export const fetchRemoteDetails = (
  input: RemoteLookupInput,
  deps: RemoteFetchDeps
): Promise<RemoteDetails | null> => runObserved(remoteDetails(input, deps));
