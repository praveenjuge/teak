import type { FileFormat } from "@teak/shared/files/fileFormats";
import {
  type PreparedText,
  type PreparedView,
  preparedFileView,
  preparedTextUrl,
} from "@teak/shared/text/preparedText";
import { type Cause, Effect, Fiber } from "effect";

/**
 * Articles and text files as the server prepares them, the last few kept in
 * memory: a stored text never changes under its key.
 */

const MAX_REMEMBERED = 8;

export interface PreparedTextRequest {
  cacheKey: string;
  fetchImpl?: typeof fetch;
  /** The signed link to the text as it is stored. */
  fileUrl: string;
  view: PreparedView;
}

/**
 * What to ask for to show a file as text, or null for one that isn't text.
 * It is remembered under its card (a file never changes), or its URL.
 */
export const fileTextProps = ({
  cardId,
  fileUrl,
  format,
}: {
  cardId?: string;
  fileUrl: string | null | undefined;
  format: Pick<FileFormat, "language" | "preview"> | null;
}) => {
  const view = preparedFileView(format);
  return fileUrl && view
    ? { cacheKey: cardId ?? fileUrl, fileUrl, view }
    : null;
};

const remembered = new Map<string, PreparedText>();
const requests = new Map<
  string,
  Fiber.Fiber<PreparedText | null, Cause.UnknownError>
>();

const remember = (cacheKey: string, text: PreparedText) => {
  remembered.delete(cacheKey);
  remembered.set(cacheKey, text);
  const oldest = remembered.keys().next().value;
  if (remembered.size > MAX_REMEMBERED && oldest !== undefined) {
    remembered.delete(oldest);
  }
};

export const rememberedText = (cacheKey: string): PreparedText | undefined => {
  const text = remembered.get(cacheKey);
  if (text) {
    remember(cacheKey, text);
  }
  return text;
};

const load = Effect.fnUntraced(function* ({
  fetchImpl,
  fileUrl,
  view,
}: PreparedTextRequest) {
  const url = yield* Effect.try(() => preparedTextUrl(fileUrl, view));
  const response = yield* Effect.tryPromise((signal) =>
    (fetchImpl ?? fetch)(url, { credentials: "omit", signal })
  );
  if (!response.ok) {
    const { body } = response;
    if (body) {
      yield* Effect.tryPromise(() => body.cancel());
    }
    return null;
  }
  return (yield* Effect.tryPromise(() => response.json())) as PreparedText;
});

/** The prepared text, or null when it can't be shown (gone, or too long). */
export const requestPreparedText = Effect.fnUntraced(function* (
  request: PreparedTextRequest
) {
  const { cacheKey } = request;
  const known = rememberedText(cacheKey);
  if (known) {
    return known;
  }
  const pending = requests.get(cacheKey);
  if (pending) {
    return yield* Fiber.join(pending);
  }
  // Detached: whoever else asks meanwhile waits for the same answer.
  const fiber = yield* load(request).pipe(
    Effect.tap((text) =>
      Effect.sync(() => {
        if (text) {
          remember(cacheKey, text);
        }
      })
    ),
    Effect.forkDetach
  );
  requests.set(cacheKey, fiber);
  fiber.addObserver(() => requests.delete(cacheKey));
  return yield* Fiber.join(fiber);
});
