import { traceExport } from "@teak/api/tracing";
import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { type CreateCardFromFileEffectInput, makeTeakClient } from "./client";
import type { TeakApiError } from "./errors";
import type {
  CardListInput,
  CardsPage,
  CreateCardFromFileInput,
  CreateCardResponse,
  FolderRuleRun,
  LatestExport,
  RequestOptions,
  TagOperation,
  TeakClientOptions,
} from "./model";
import { aborted, runRejecting, runTeak } from "./run";
import type { WaitEffectOptions } from "./waitEffect";
import type { WaitOptions } from "./waitFor";

export {
  CARD_LIST_PARAMS,
  type CardListParam,
  type CardListParamSpec,
  SEARCH_QUERY_HELP,
} from "@teak/api/contract";
export {
  cardLinkTokensToText,
  formatCardLinkToken,
  parseCardLinkIds,
  /** Rewrites each `[[Title|teak:id]]` outside code; tokens in code stay. */
  replaceCardLinkTokens,
} from "@teak/shared/cardLinks";
export type { CardType } from "@teak/shared/constants";
export {
  /** What a link's done state is called by its category: read, watched, done. */
  doneActionLabel,
  type LinkDoneVerb,
} from "@teak/shared/linkCategories";
export {
  /** Tags that keep a card out of lists until a search names one. */
  HIDDEN_TAG_KEYS,
  /** How long a tag change may go without progress before Teak gives up on it. */
  TAG_OPERATION_STALL_MS,
} from "@teak/shared/tags";
export { formatBytes } from "@teak/shared/utils/formatBytes";
export {
  type AuthDiscovery,
  discoverAuthServer,
  type OAuthSurface,
  validateOAuthUrl,
} from "./authDiscovery";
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
export {
  ACCESS_TOKEN_REFRESH_MARGIN_MS,
  type CredentialBinding,
  createOAuthSession,
  isRefreshTokenDead,
  matchesBinding,
  type OAuthAuthorize,
  type OAuthCredentialStore,
  type OAuthCredentials,
  type OAuthFailure,
  type OAuthSession,
  OAuthSessionError,
  type OAuthSessionOptions,
  type OAuthSignOutResult,
  refreshAndSave,
} from "./oauthSession";
export { buildCardsSearchParams } from "./parse";
export {
  DEFAULT_WAIT_TIMEOUT_MS,
  type WaitOptions,
  waitFor,
} from "./waitFor";
export {
  type ConnectTokenResult,
  type ConnectTokens,
  createConnectAuthorizeUrl,
  createPkceChallenge,
  disconnectConnectGrant,
  fetchConnectOwnerId,
  randomBase64Url,
  requestConnectTokens,
  WORKOS_CONNECT_SCOPE,
} from "./workosConnect";

const isSignal = (value: unknown): value is AbortSignal =>
  typeof AbortSignal !== "undefined" && value instanceof AbortSignal;

/** The `signal` among a call's options, if one was passed. */
const signalIn = (args: readonly unknown[]) => {
  for (const arg of args) {
    const signal = (arg as { signal?: unknown } | null)?.signal;
    if (arg && typeof arg === "object" && isSignal(signal)) {
      return signal;
    }
  }
};

/**
 * Where the Promise client exports its spans: `traceUrl`, else the
 * `TEAK_OTLP_URL` environment variable where there is one. Off by default.
 */
const traceUrlFor = (options: TeakClientOptions): string | undefined =>
  options.traceUrl ??
  (globalThis as { process?: { env?: Record<string, string | undefined> } })
    .process?.env?.TEAK_OTLP_URL;

/**
 * Runs each call with its spans exported (`traceExport`: exportable
 * attributes only, and `/v1` calls carry `traceparent`), flushed when the
 * call ends; without a URL, calls run as they are.
 */
const tracingFor = (options: TeakClientOptions) => {
  const url = traceUrlFor(options);
  if (!url) {
    return <A, E>(effect: Effect.Effect<A, E>) => effect;
  }
  const layer = traceExport({
    sampleRate: 1,
    serviceName: "teak-sdk",
    url,
  }).pipe(Layer.provide(FetchHttpClient.layer));
  return <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.provide(layer));
};

/**
 * One Effect method as a Promise one: same arguments, and a `signal` in
 * its options cancels it. Its type names no Effect, so the Promise client's
 * declarations need no `effect` installed.
 */
const promiseWith =
  (traced: ReturnType<typeof tracingFor>) =>
  <Args extends unknown[], A>(
    method: (...args: Args) => Effect.Effect<A, TeakApiError>
  ) =>
  (...args: Args): Promise<A> =>
    runTeak(traced(method(...args)), signalIn(args));

/** A wait run for a Promise caller: its signal rejects with the signal's reason. */
const waiting = <T>(
  wait: Effect.Effect<T, unknown>,
  signal: AbortSignal | undefined
): Promise<T> => {
  if (signal?.aborted) {
    return Promise.reject(signal.reason);
  }
  return runRejecting(
    signal
      ? Effect.raceFirst(
          wait,
          aborted(signal, () => signal.reason)
        )
      : wait
  );
};

// A Promise caller's own timedOut error stands in for the TIMEOUT one.
const waitOptions = <T>({
  signal: _signal,
  ...rest
}: WaitOptions<T>): WaitEffectOptions<T> => rest as WaitEffectOptions<T>;

/**
 * The Teak API client: every call returns a Promise that rejects with a
 * `TeakApiError`. It runs the Effect client of `teak-sdk/effect`.
 */
export const createTeakClient = (options: TeakClientOptions) => {
  const {
    cards,
    exports,
    folders,
    highlights,
    me,
    pageSnapshots,
    tags,
    uploads,
  } = makeTeakClient(options);
  const traced = tracingFor(options);
  const promise = promiseWith(traced);
  const listCards = promise(cards.list);
  /**
   * Every page of a listing, first to last, following `nextCursor`. Stop
   * iterating to stop fetching. `list` picks the listing (`cards.search`,
   * `cards.favorites`...); `cards.list` by default.
   */
  async function* pages(
    input: CardListInput = {},
    list: (page: CardListInput) => Promise<CardsPage> = listCards
  ): AsyncGenerator<CardsPage> {
    let cursor = input.cursor;
    while (true) {
      const page = await list(cursor ? { ...input, cursor } : input);
      yield page;
      if (!page.pageInfo.nextCursor) {
        return;
      }
      cursor = page.pageInfo.nextCursor;
    }
  }
  return {
    cards: {
      bulk: promise(cards.bulk),
      changes: promise(cards.changes),
      create: promise(cards.create),
      /**
       * Saves a file as a card: checks it is a type and size Teak takes,
       * uploads it, then creates the card. Pass `uploaded` (from
       * `onUploaded`) to retry only the create.
       */
      createFromFile: (
        input: CreateCardFromFileInput,
        requestOptions?: RequestOptions
      ): Promise<CreateCardResponse> => {
        const { onUploaded, ...rest } = input;
        const effectInput: CreateCardFromFileEffectInput = onUploaded
          ? {
              ...rest,
              onUploaded: (uploaded) =>
                Effect.promise(async () => await onUploaded(uploaded)),
            }
          : rest;
        return runTeak(
          traced(cards.createFromFile(effectInput, requestOptions)),
          requestOptions?.signal
        );
      },
      /**
       * The card's full stored text: document text, transcript, or a text
       * card's content. `{ kind: "article" }` reads a link's article as
       * Markdown; `kind` picks one kind when a card has several. Throws
       * NO_CONTENT when the card has none (of that kind).
       */
      content: promise(cards.content),
      /** Moves the card to Trash, or deletes it for good with `permanent`. */
      delete: promise(cards.delete),
      /** The ID of a saved card with exactly this URL, or null. */
      duplicate: promise(cards.duplicate),
      favorites: promise(cards.favorites),
      get: promise(cards.get),
      /**
       * The cards pinned to the top of the library, first to last (at most
       * 12). Takes the `list` filters.
       */
      pinned: promise(cards.pinned),
      /**
       * Sets the pinned cards' order. List every pinned card's id exactly
       * once, first to last; returns the pinned cards in that order.
       */
      reorderPinned: promise(cards.reorderPinned),
      /** Cards this card links to with `[[…]]`, and cards linking to it. */
      links: promise(cards.links),
      list: listCards,
      pages,
      /**
       * A signed URL for a link card's new image; `setThumbnail` with bytes
       * does this for you.
       */
      createThumbnailUpload: promise(cards.createThumbnailUpload),
      /** Refreshes summary, tags and link preview; it finishes in the background. */
      refresh: promise(cards.refresh),
      /**
       * Goes back to the image Teak found for a link card and deletes the one
       * that replaced it. Changes nothing when the card has its own image.
       */
      resetThumbnail: promise(cards.resetThumbnail),
      restore: promise(cards.restore),
      /** The cards closest in meaning to one card; never the card itself. */
      similar: promise(cards.similar),
      search: promise(cards.search),
      /** Archives the card (hidden from the library, not deleted) or returns it. */
      setArchived: promise(cards.setArchived),
      /**
       * Replaces a link card's image: uploads `bytes` (JPEG, PNG, WebP, GIF or
       * AVIF, under 20 MB) and applies them. Pass `{ fileKey }` instead to
       * apply an upload made with `createThumbnailUpload`.
       */
      setThumbnail: promise(cards.setThumbnail),
      /**
       * Saves an arXiv link's paper as its own document card. Saving the same
       * link again returns that card with `created: false`.
       */
      savePdf: promise(cards.savePdf),
      /**
       * Marks a link card read, watched, bought or done (`done: true`), or
       * not; repeating a call changes nothing. Only link cards can be marked.
       */
      setDone: promise(cards.setDone),
      /**
       * Pins a card to the top of the library (a new pin goes first), or
       * unpins it. Pinning past 12 cards fails with `PIN_LIMIT_REACHED`.
       */
      setPinned: promise(cards.setPinned),
      setFavorite: promise(cards.setFavorite),
      update: promise(cards.update),
    },
    exports: {
      latest: promise(exports.latest),
      /** Waits for a running export to finish; returns the latest export. */
      waitFor: (options: WaitOptions<LatestExport> = {}) =>
        waiting(traced(exports.waitFor(waitOptions(options))), options.signal),
      start: promise(exports.start),
    },
    folders: {
      /**
       * Adds up to 100 cards; cards already in the folder are left as they
       * are. A smart folder refuses cards (409 SMART_FOLDER).
       */
      addCards: promise(folders.addCards),
      /**
       * Creates a folder; `{ kind: "smart", query }` saves a search, whose
       * cards are whatever matches it when listed.
       */
      create: promise(folders.create),
      /** Deletes the folder; its cards are kept. */
      delete: promise(folders.delete),
      get: promise(folders.get),
      /** How far a rule run has got, and whether it can still be undone. */
      getRuleRun: promise(folders.getRuleRun),
      /** Waits for a rule run (or its undo) to finish; returns it. */
      waitForRuleRun: (
        id: string,
        run: FolderRuleRun,
        waitFor: WaitOptions<FolderRuleRun> = {}
      ) =>
        waiting(
          traced(folders.waitForRuleRun(id, run, waitOptions(waitFor))),
          waitFor.signal
        ),
      /** Every folder, sorted by name. */
      list: promise(folders.list),
      removeCards: promise(folders.removeCards),
      /**
       * Takes back what a rule run did, where it is still there, within a
       * day of the run. The rules stay and won't redo it.
       */
      undoRuleRun: promise(folders.undoRuleRun),
      /**
       * Renames or recolors; `color: null` clears the color. `query` changes
       * a smart folder's search. Rule fields change a manual folder's rules;
       * new tags or a new or resumed search start a rule run (`ruleRunId`).
       * 409 RULE_LIMIT past 50 folders with rules.
       */
      update: promise(folders.update),
    },
    highlights: {
      /**
       * Highlights a passage of a link's saved article, found by its text:
       * the first match unless `prefix` or `suffix` points at another. An
       * overlapping highlight merges with it. `articleKey`, `start` and
       * `end` highlight an exact span instead. 409 NO_ARTICLE without a saved
       * article, 422 QUOTE_NOT_FOUND, 409 HIGHLIGHT_LIMIT past 200.
       */
      create: promise(highlights.create),
      /** Removes a highlight and its note. */
      delete: promise(highlights.delete),
      /** A card's highlights, in the order they appear in its article. */
      list: promise(highlights.list),
      /** Writes or changes a highlight's note; `note: null` clears it. */
      update: promise(highlights.update),
    },
    me: promise(me),
    tags: {
      /**
       * Deletes a tag from every card, including cards in Trash and Archive.
       * It finishes in the background; poll with `operation`.
       */
      delete: promise(tags.delete),
      list: promise(tags.list),
      /** Replaces `from` with `into` on every card; it finishes in the background. */
      merge: promise(tags.merge),
      /** A tag change's progress. */
      operation: promise(tags.operation),
      /**
       * Waits for a tag change to finish. One that made no progress for
       * as long as Teak allows comes back `failed`, as Teak gives up on it.
       */
      waitFor: (
        operation: TagOperation,
        options: WaitOptions<TagOperation> = {}
      ) =>
        waiting(
          traced(tags.waitFor(operation, waitOptions(options))),
          options.signal
        ),
      /** Renames a tag on every card; it finishes in the background. */
      rename: promise(tags.rename),
    },
    pageSnapshots: {
      /**
       * A signed URL for the page a browser extension saw, gzipped: `PUT`
       * it with `Content-Type: application/gzip`, then pass the `fileKey`
       * to `cards.create` as `pageSnapshotKey`.
       */
      createUpload: promise(pageSnapshots.createUpload),
    },
    uploads: {
      create: promise(uploads.create),
      /** Sends bytes to a signed upload URL; `signal` cancels the upload. */
      putFile: promise(uploads.putFile),
    },
  };
};

export type TeakClient = ReturnType<typeof createTeakClient>;
