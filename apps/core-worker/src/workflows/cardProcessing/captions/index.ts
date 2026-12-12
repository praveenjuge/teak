import { Effect } from "effect";
import { errorMessage } from "../../../errors";

import type { RemoteFetchDeps } from "../remote/common";
import type { VideoCaptions } from "./types";
import { parseVimeoUrl, vimeoCaptions } from "./vimeo";

// Captions for a video link, as its transcript. Only Vimeo: YouTube's
// caption files need a proof-of-origin token servers don't have, so its
// videos get facts but no transcript (owner decision). Two requests at most,
// each with the lookups' 10 s timeout. Never throws: a miss logs its reason
// and the card goes on without a transcript.

export type { VideoCaptions } from "./types";

export const hasCaptionSource = (url: string | undefined): boolean =>
  Boolean(url && parseVimeoUrl(url));

export const lookupVideoCaptions = (
  url: string,
  deps: RemoteFetchDeps
): Effect.Effect<VideoCaptions | null> =>
  Effect.gen(function* () {
    const ref = parseVimeoUrl(url);
    if (!ref) {
      return null;
    }
    const outcome = yield* vimeoCaptions(ref, deps);
    if ("captions" in outcome) {
      yield* Effect.logInfo("[captions] transcript found", {
        auto: outcome.captions.auto,
        language: outcome.captions.language,
        length: outcome.captions.text.length,
        site: "vimeo",
      });
      return outcome.captions;
    }
    yield* Effect.logInfo("[captions] no transcript", {
      reason: outcome.reason,
      site: "vimeo",
    });
    return null;
  }).pipe(
    Effect.catchDefect((error) =>
      Effect.logWarning("[captions] no transcript", {
        message: errorMessage(error),
        reason: "unreachable",
        site: "vimeo",
      }).pipe(Effect.as(null))
    )
  );

export const fetchVideoCaptions = (url: string, deps: RemoteFetchDeps) =>
  Effect.runPromise(lookupVideoCaptions(url, deps));
