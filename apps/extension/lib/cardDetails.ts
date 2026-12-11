import { Cause, Effect, Semaphore } from "effect";
import { TeakApiError } from "teak-sdk";
import type { TeakEffectClient } from "teak-sdk/effect";
import type {
  CardPatchResponse,
  PatchCardPayload,
  SaveDetailsResponse,
  SaveErrorResponse,
} from "../types/messages";
import { isPatchCardPayload } from "./cardPatch";
import { isSignedOut, teakEffectClient } from "./oauthAuth";

const LIBRARY_TAG_LIMIT = 50;

interface Dependencies {
  client?: TeakEffectClient;
}

const RATE_LIMITED_MESSAGE = "Too many requests. Try again in a moment";

/** A failed request as the save details panel shows it. */
const failure = (
  error: unknown,
  offline: string,
  fallback: string
): SaveErrorResponse | { status: "unauthenticated" } => {
  if (isSignedOut(error)) {
    return { status: "unauthenticated" };
  }
  if (!(error instanceof TeakApiError) || error.kind === "network") {
    return { status: "error", code: "NETWORK", message: offline };
  }
  if (error.kind === "rate_limited") {
    return {
      status: "error",
      code: "RATE_LIMITED",
      message: RATE_LIMITED_MESSAGE,
    };
  }
  return {
    status: "error",
    code: error.code,
    message: error.message || fallback,
  };
};

/** Saves the notes and tags edited in the popup. */
export const patchCard = (
  { cardId, notes, tags }: PatchCardPayload,
  { client = teakEffectClient() }: Dependencies = {}
): Effect.Effect<CardPatchResponse> =>
  client.cards
    .update(cardId, {
      ...(tags === undefined ? {} : { tags }),
      ...(notes === undefined ? {} : { notes }),
    })
    .pipe(
      Effect.as<CardPatchResponse>({ status: "updated" }),
      Effect.catchCause((cause) =>
        Effect.succeed(
          failure(
            Cause.squash(cause),
            "You're offline. Your changes weren't saved.",
            "Couldn't save your changes."
          )
        )
      ),
      Effect.withSpan("cardDetails.patch")
    );

/** The library's tags, and the card's own when it was saved before. */
export const loadSaveDetails = (
  { alreadySaved, cardId }: { alreadySaved: boolean; cardId: string },
  { client = teakEffectClient() }: Dependencies = {}
): Effect.Effect<SaveDetailsResponse> =>
  Effect.all(
    [
      client.tags.list().pipe(
        // The library's tags are a convenience; the card's own are not.
        Effect.catchIf(
          (error) => !isSignedOut(error),
          () =>
            Effect.succeed({ items: [] as { count: number; name: string }[] })
        )
      ),
      alreadySaved ? client.cards.get(cardId) : Effect.succeed(null),
    ],
    { concurrency: "unbounded" }
  ).pipe(
    Effect.map(([tags, card]): SaveDetailsResponse => {
      const libraryTags = [...tags.items]
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
        .slice(0, LIBRARY_TAG_LIMIT)
        .map((item) => item.name);
      return card
        ? {
            status: "ok",
            libraryTags,
            card: { notes: card.notes ?? "", tags: card.tags },
          }
        : { status: "ok", libraryTags };
    }),
    Effect.catchCause((cause) =>
      Effect.succeed(
        failure(
          Cause.squash(cause),
          "Couldn't load this card's tags.",
          "Couldn't load this card's tags."
        )
      )
    ),
    Effect.withSpan("cardDetails.load")
  );

/**
 * Sends edits one card at a time, in order: a later edit to a card waits
 * for the one before it, while edits to other cards go at once.
 */
export const makePatchQueue = (send: typeof patchCard = patchCard) =>
  Effect.gen(function* () {
    const locks = new Map<
      string,
      { semaphore: Semaphore.Semaphore; users: number }
    >();
    return (payload: PatchCardPayload): Effect.Effect<CardPatchResponse> =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          const lock = locks.get(payload.cardId) ?? {
            semaphore: Semaphore.makeUnsafe(1),
            users: 0,
          };
          lock.users += 1;
          locks.set(payload.cardId, lock);
          return lock;
        }),
        (lock) =>
          lock.semaphore.withPermits(1)(Effect.suspend(() => send(payload))),
        (lock) =>
          Effect.sync(() => {
            lock.users -= 1;
            if (lock.users === 0) {
              locks.delete(payload.cardId);
            }
          })
      );
  });

/** Keeps the popup's unsaved edits, so closing it still saves them. */
export function createDraftKeeper(
  send: (payload: PatchCardPayload) => Effect.Effect<CardPatchResponse>
) {
  let draft: PatchCardPayload | null = null;
  return {
    update(message: unknown) {
      const value = (message as { draft?: unknown } | null)?.draft;
      draft = isPatchCardPayload(value) ? value : null;
    },
    flush: Effect.suspend(() => {
      const pending = draft;
      draft = null;
      return pending ? send(pending) : Effect.succeed(null);
    }),
  };
}
