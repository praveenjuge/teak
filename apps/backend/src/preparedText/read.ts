import { FILES_PRIVATE_CACHE_CONTROL } from "@teak/shared/files/storage";
import {
  PREPARED_MAX_BYTES,
  type PreparedView,
  parsePreparedTextPath,
} from "@teak/shared/text/preparedText";
import { Effect, Result } from "effect";
import { fromPromise } from "../boundary/entry";
import {
  type DeletionGateEnv,
  objectIsFrozen,
} from "../deletionGate/deletionGate";
import { prepareText } from "./prepare";

export interface PreparedTextRead {
  key: string;
  view: PreparedView;
}

/** The stored text a prepared link names, or null for a link that names none. */
export const preparedTextOf = (url: URL): PreparedTextRead | null => {
  const parsed = parsePreparedTextPath(url.pathname);
  if (!parsed) {
    return null;
  }
  const key = Result.getOrNull(
    Result.try(() => decodeURIComponent(parsed.path.replace(/^\/+/u, "")))
  );
  return key && !key.includes("\0") ? { key, view: parsed.view } : null;
};

const refused = (status: 404 | 413) =>
  new Response(null, { headers: { "Cache-Control": "no-store" }, status });

/**
 * A stored article, Markdown file or code file, parsed and coloured
 * (`@teak/shared/text/preparedText`). A stored text never changes under its key,
 * so the answer is cached, and purged, as the file is.
 */
export const readPreparedText = Effect.fnUntraced(function* (
  env: DeletionGateEnv,
  { key, view }: PreparedTextRead
) {
  const [frozen, object] = yield* Effect.all(
    [
      fromPromise(() => objectIsFrozen(env, key)),
      fromPromise(() => env.BUCKET.get(key)),
    ],
    { concurrency: 2 }
  );
  if (!object) {
    return refused(404);
  }
  if (frozen || object.size > PREPARED_MAX_BYTES[view.kind]) {
    yield* fromPromise(() => object.body.cancel());
    return refused(frozen ? 404 : 413);
  }
  const text = yield* fromPromise(() => object.text());
  return new Response(JSON.stringify(yield* prepareText(text, view)), {
    headers: {
      "Cache-Control": FILES_PRIVATE_CACHE_CONTROL,
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
