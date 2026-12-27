import {
  checkFileName,
  inferFileFormat,
  MAX_FILE_SIZE,
  mimeTypeForFileName,
  mimeTypeForFormat,
} from "@teak/shared/fileFormats";
import { TAG_OPERATION_STALL_MS } from "@teak/shared/tags";
import { Effect, Option, Stream } from "effect";
import { isObject, TeakApiError } from "./errors";
import type {
  BulkCardsOperation,
  BulkCardsResponse,
  Card,
  CardChangesResponse,
  CardContentKind,
  CardLinks,
  CardListInput,
  CardsPage,
  CreateCardFromFileInput,
  CreateCardInput,
  CreateCardResponse,
  CreateHighlightInput,
  CreatePageSnapshotUploadInput,
  CreateThumbnailUploadInput,
  CreateUploadInput,
  FetchLike,
  FolderColor,
  FolderRuleRun,
  FolderRulesInput,
  LatestExport,
  PutFileResult,
  RequestOptions,
  TagOperation,
  TeakClientOptions,
  UpdateCardInput,
  UploadCardInput,
  UploadedCard,
  UploadedFile,
} from "./model";
import type { ForeignAnswer } from "./oauthHttp";
import {
  asCard,
  asCardContent,
  asCreate,
  asCreatedHighlight,
  asFolder,
  asFolderCards,
  asFolderRuleRun,
  asFolders,
  asHighlight,
  asHighlights,
  asLatestExport,
  asMe,
  asNothing,
  asPage,
  asPinnedCards,
  asRefresh,
  asSavedPdf,
  asSentBack,
  asStartedExport,
  asTagOperation,
  asTags,
  asUpload,
} from "./parse";
import { byteLengthForBody, cardListQuery } from "./requestParts";
import { createTransport } from "./transport";
import { type WaitEffectOptions, waitForEffect } from "./waitEffect";

/** `cards.createFromFile`'s input for Effect callers: `onUploaded` is an Effect. */
export type CreateCardFromFileEffectInput = Omit<
  CreateCardFromFileInput,
  "onUploaded"
> & {
  /** Runs once the file is uploaded, before the card is created. */
  onUploaded?: (uploaded: UploadedFile) => Effect.Effect<unknown, TeakApiError>;
};

const withoutTrailingSlashes = (value: string) => {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(0, end);
};

/** The card an upload's answer names; an answer that can't be read has none. */
const uploadedCardIn = (response: Response): Effect.Effect<UploadedCard> =>
  Effect.tryPromise(() => response.json() as Promise<unknown>).pipe(
    Effect.map((body): UploadedCard => {
      const data = isObject(body) ? body.data : undefined;
      return isObject(data) &&
        typeof data.cardId === "string" &&
        typeof data.appUrl === "string"
        ? { appUrl: data.appUrl, cardId: data.cardId }
        : {};
    }),
    Effect.orElseSucceed((): UploadedCard => ({}))
  );

const MAX_SAVE_ID_LENGTH = 100;

/**
 * A file's card as its upload sends it, or nothing for one POST /v1/cards
 * must judge: `sourceUrl` and `trashedDuplicate` are refused for files.
 */
const uploadCard = (
  fields: Omit<CreateCardInput, "url">,
  saveId: string | undefined
): UploadCardInput | undefined => {
  const {
    cardType,
    content,
    notes,
    sourceTitle,
    sourceUrl,
    tags,
    trashedDuplicate,
  } = fields;
  return sourceTitle === undefined &&
    sourceUrl === undefined &&
    trashedDuplicate === undefined
    ? {
        cardType,
        content,
        notes,
        tags,
        ...(saveId && saveId.length <= MAX_SAVE_ID_LENGTH ? { saveId } : {}),
      }
    : undefined;
};

const madeCard = ({
  appUrl,
  cardId,
}: UploadedCard): CreateCardResponse | undefined =>
  appUrl && cardId ? { appUrl, cardId, status: "created" } : undefined;

/** A `TokenProvider` whose answers may be Effects. */
export interface TokenEffectProvider {
  getAccessToken: () => ForeignAnswer<string | null>;
  onUnauthorized?: (rejectedToken: string) => ForeignAnswer<string | null>;
}

/** How an Effect client reaches Teak. */
export interface TeakClientEffectOptions
  extends Omit<TeakClientOptions, "tokenProvider"> {
  tokenProvider: TokenEffectProvider;
}

/**
 * The Teak API as Effects: every call succeeds with its answer or fails
 * with a `TeakApiError`, and interrupting it cancels the request. The
 * Promise client (`createTeakClient`) is this one, run.
 */
export const makeTeakClient = (options: TeakClientEffectOptions) => {
  const baseUrl = withoutTrailingSlashes(
    options.baseUrl || "https://teakvault.com/api"
  );
  const fetchImpl = options.fetch ?? fetch;
  const { call } = createTransport({
    baseUrl,
    fetch: ((input, init) => fetchImpl(input, init)) as FetchLike,
    retries: Math.max(0, Math.floor(options.retries ?? 2)),
    timeoutMs: options.timeoutMs ?? 10_000,
    tokenProvider: options.tokenProvider,
    userAgent: options.userAgent || "teak-sdk",
  });
  const card = (cardId: string) => ({ params: { cardId } });
  const idempotency = (
    requestOptions?: RequestOptions
  ): Record<string, string> =>
    requestOptions?.idempotencyKey
      ? { "Idempotency-Key": requestOptions.idempotencyKey }
      : {};
  const invalid = (message: string) =>
    Effect.fail(new TeakApiError("INVALID_INPUT", message));

  /**
   * Sends bytes to a signed upload URL; interrupting it stops the upload.
   * Answers the card too, for an upload that sent its `card`.
   */
  const putFile = Effect.fnUntraced(function* (
    uploadUrl: string,
    bytes: BodyInit,
    mimeType: string,
    _putOptions?: { signal?: AbortSignal }
  ) {
    const headers = new Headers({ "Content-Type": mimeType });
    const byteLength = byteLengthForBody(bytes);
    if (byteLength !== null) {
      headers.set("Content-Length", String(byteLength));
    }
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetchImpl(uploadUrl, { body: bytes, headers, method: "PUT", signal }),
      catch: () => new TeakApiError("NETWORK_ERROR"),
    });
    if (!response.ok) {
      return yield* Effect.fail(
        new TeakApiError(
          "REQUEST_FAILED",
          `Upload failed with status ${response.status}`,
          { status: response.status }
        )
      );
    }
    const made = yield* uploadedCardIn(response);
    const result: PutFileResult = {
      fileEtag: response.headers.get("etag") ?? undefined,
      ...made,
    };
    return result;
  });
  const createThumbnailUpload = (
    id: string,
    input: CreateThumbnailUploadInput
  ) => call("createThumbnailUpload", { ...card(id), body: input }, asUpload);
  const applyThumbnail = (id: string, fileKey: string) =>
    call("setCardThumbnail", { ...card(id), body: { fileKey } }, asCard);
  const createCard = (
    input: CreateCardInput,
    requestOptions?: RequestOptions
  ) =>
    call(
      "createCard",
      { body: input, headers: idempotency(requestOptions) },
      asCreate
    );
  const createUpload = (
    input: CreateUploadInput,
    _requestOptions?: RequestOptions
  ) => call("createUpload", { body: input }, asUpload);
  const listCards = (
    input: CardListInput = {},
    _requestOptions?: RequestOptions
  ) => call("listCards", { query: cardListQuery(input) }, asPage);
  const tagOperation = (id: string) =>
    call("getTagOperation", { params: { operationId: id } }, asTagOperation);
  const getRuleRun = (id: string, runId: string) =>
    call(
      "getFolderRuleRun",
      { params: { folderId: id, runId } },
      asFolderRuleRun
    );
  const latestExport = () => call("getLatestExport", {}, asLatestExport);

  const createFromFile = Effect.fnUntraced(function* (
    input: CreateCardFromFileEffectInput,
    requestOptions?: RequestOptions
  ) {
    const {
      bytes,
      fileName: rawName,
      mimeType: declared,
      onUploaded,
      uploaded: earlier,
      ...fields
    } = input;
    const fileName = yield* Effect.fromResult(checkFileName(rawName)).pipe(
      Effect.mapError(
        ({ message }) => new TeakApiError("INVALID_INPUT", message)
      )
    );
    const fileSize = byteLengthForBody(bytes as BodyInit) ?? 0;
    if (fileSize < 1 || fileSize > MAX_FILE_SIZE) {
      return yield* Effect.fail(
        new TeakApiError(
          "FILE_TOO_LARGE",
          `File must be between 1 byte and ${MAX_FILE_SIZE} bytes`
        )
      );
    }
    const typed =
      declared ||
      (typeof Blob !== "undefined" && bytes instanceof Blob
        ? bytes.type
        : "") ||
      mimeTypeForFileName(fileName);
    const format = inferFileFormat({ fileName, mimeType: typed });
    if (!format) {
      return yield* Effect.fail(
        new TeakApiError("UNSUPPORTED_TYPE", "Unsupported file type")
      );
    }
    const mimeType = mimeTypeForFormat(format, typed);
    const cardType = fields.cardType ?? format.cardType;
    let uploaded = earlier;
    if (!uploaded) {
      const upload = yield* createUpload({
        card: uploadCard(
          { ...fields, cardType },
          requestOptions?.idempotencyKey
        ),
        fileName,
        fileSize,
        mimeType,
      });
      const saved = madeCard(upload);
      if (saved) {
        return saved;
      }
      const { fileEtag, ...sent } = yield* putFile(
        upload.uploadUrl,
        bytes as BodyInit,
        mimeType
      );
      uploaded = { fileKey: upload.fileKey, ...(fileEtag ? { fileEtag } : {}) };
      if (onUploaded) {
        yield* onUploaded(uploaded);
      }
      const made = madeCard(sent);
      if (made) {
        return made;
      }
    }
    return yield* createCard(
      {
        ...fields,
        cardType,
        fileKey: uploaded.fileKey,
        ...(uploaded.fileEtag ? { fileEtag: uploaded.fileEtag } : {}),
        fileName,
        fileSize,
        mimeType,
      },
      requestOptions
    );
  });

  /**
   * Every page of a listing, first to last, following `nextCursor`; pages
   * are read as the stream is pulled. `list` picks the listing
   * (`cards.search`, `cards.favorites`...); `cards.list` by default.
   */
  const pages = (
    input: CardListInput = {},
    list: (
      page: CardListInput
    ) => Effect.Effect<CardsPage, TeakApiError> = listCards
  ): Stream.Stream<CardsPage, TeakApiError> =>
    Stream.paginate(input.cursor, (cursor) =>
      Effect.map(list(cursor ? { ...input, cursor } : input), (page) => [
        [page],
        Option.fromNullishOr(page.pageInfo.nextCursor || undefined),
      ])
    );

  const listing =
    (extra: CardListInput) =>
    (input: CardListInput = {}) =>
      call(
        "listCards",
        {
          query: cardListQuery({
            include: "content,metadata",
            ...input,
            ...extra,
          }),
        },
        asPage
      );

  return {
    cards: {
      bulk: (
        operation: BulkCardsOperation,
        items: unknown[],
        requestOptions?: RequestOptions
      ) =>
        call(
          "bulkCards",
          {
            body: { items, operation },
            headers: idempotency(requestOptions),
          },
          asSentBack<BulkCardsResponse>()
        ),
      changes: (input: { cursor?: string; limit?: number; since: number }) =>
        call(
          "listCardChanges",
          {
            query: {
              ...cardListQuery({ cursor: input.cursor, limit: input.limit }),
              since: input.since,
            },
          },
          asSentBack<CardChangesResponse>()
        ),
      create: createCard,
      /**
       * Saves a file as a card: checks it is a type and size Teak takes,
       * and uploads it with its details, and Teak makes the card as the file
       * lands. Pass `uploaded` (from `onUploaded`) to retry only the create.
       */
      createFromFile,
      /**
       * The card's full stored text: document text, transcript, or a text
       * card's content. `{ kind: "article" }` reads a link's article as
       * Markdown; `kind` picks one kind when a card has several. Fails with
       * NO_CONTENT when the card has none (of that kind).
       */
      content: (id: string, contentOptions?: { kind?: CardContentKind }) =>
        call(
          "getCardContent",
          {
            ...card(id),
            query: contentOptions?.kind ? { kind: contentOptions.kind } : {},
          },
          asCardContent
        ),
      /** Moves the card to Trash, or deletes it for good with `permanent`. */
      delete: (id: string, deleteOptions?: { permanent?: boolean }) =>
        call(
          "deleteCard",
          {
            ...card(id),
            query: deleteOptions?.permanent ? { permanent: true } : {},
          },
          asNothing
        ),
      /** The ID of a saved card with exactly this URL, or null. */
      duplicate: (url: string) =>
        call("findDuplicateCard", { query: { url } }, asSentBack()).pipe(
          Effect.map((found) =>
            isObject(found) && typeof found.cardId === "string"
              ? found.cardId
              : null
          )
        ),
      favorites: listing({ favorited: true }),
      get: (id: string) => call("getCard", card(id), asCard),
      /**
       * The cards pinned to the top of the library, first to last (at most
       * 12). Takes the `list` filters.
       */
      pinned: listing({ pinned: true }),
      /**
       * Sets the pinned cards' order. List every pinned card's id exactly
       * once, first to last; returns the pinned cards in that order.
       */
      reorderPinned: (cardIds: readonly string[]) =>
        call("reorderPinnedCards", { body: { cardIds } }, asPinnedCards),
      /** Cards this card links to with `[[…]]`, and cards linking to it. */
      links: (id: string) =>
        Effect.map(
          call("getCard", card(id), asCard),
          (found): CardLinks => ({
            backlinks: found.backlinks ?? [],
            backlinksTruncated: found.backlinksTruncated === true,
            links: found.links ?? [],
            linksTruncated: found.linksTruncated === true,
          })
        ),
      list: listCards,
      pages,
      /**
       * A signed URL for a link card's new image; `setThumbnail` with bytes
       * does this for you.
       */
      createThumbnailUpload,
      /** Refreshes summary, tags and link preview; it finishes in the background. */
      refresh: (id: string) => call("refreshCard", card(id), asRefresh),
      /**
       * Goes back to the image Teak found for a link card and deletes the one
       * that replaced it. Changes nothing when the card has its own image.
       */
      resetThumbnail: (id: string) =>
        call("resetCardThumbnail", card(id), asCard),
      restore: (id: string) => call("restoreCard", card(id), asNothing),
      /** The cards closest in meaning to one card; never the card itself. */
      similar: (id: string, input: CardListInput = {}) =>
        listing({ similarTo: id })(input),
      search: listing({}),
      /** Archives the card (hidden from the library, not deleted) or returns it. */
      setArchived: (id: string, isArchived: boolean) =>
        call("updateCard", { ...card(id), body: { isArchived } }, asCard),
      /**
       * Replaces a link card's image: uploads `bytes` (JPEG, PNG, WebP, GIF or
       * AVIF, under 20 MB) and applies them. Pass `{ fileKey }` instead to
       * apply an upload made with `createThumbnailUpload`.
       */
      setThumbnail: (
        id: string,
        image: BodyInit | { fileKey: string },
        mimeType?: string
      ): Effect.Effect<Card, TeakApiError> => {
        if (
          isObject(image) &&
          typeof (image as { fileKey?: unknown }).fileKey === "string"
        ) {
          return applyThumbnail(id, (image as { fileKey: string }).fileKey);
        }
        const bytes = image as BodyInit;
        const fileSize = byteLengthForBody(bytes);
        if (fileSize === null || !mimeType) {
          return invalid(
            "setThumbnail needs the image's bytes and its MIME type."
          );
        }
        return Effect.gen(function* () {
          const upload = yield* createThumbnailUpload(id, {
            fileSize,
            mimeType,
          });
          yield* putFile(upload.uploadUrl, bytes, mimeType);
          return yield* applyThumbnail(id, upload.fileKey);
        });
      },
      /**
       * Saves an arXiv link's paper as its own document card. Saving the same
       * link again returns that card with `created: false`.
       */
      savePdf: (id: string) => call("saveCardPdf", card(id), asSavedPdf),
      /**
       * Marks a link card read, watched, bought or done (`done: true`), or
       * not; repeating a call changes nothing. Only link cards can be marked.
       */
      setDone: (id: string, done: boolean) =>
        call(done ? "markCardDone" : "unmarkCardDone", card(id), asCard),
      /**
       * Pins a card to the top of the library (a new pin goes first), or
       * unpins it. Pinning past 12 cards fails with `PIN_LIMIT_REACHED`.
       */
      setPinned: (id: string, isPinned: boolean) =>
        call("setCardPinned", { ...card(id), body: { isPinned } }, asCard),
      setFavorite: (id: string, isFavorited: boolean) =>
        call("setCardFavorite", { ...card(id), body: { isFavorited } }, asCard),
      update: (id: string, input: UpdateCardInput) =>
        call("updateCard", { ...card(id), body: input }, asCard),
    },
    exports: {
      latest: latestExport,
      /** Waits for a running export to finish; succeeds with the latest export. */
      waitFor: (options: WaitEffectOptions<LatestExport> = {}) =>
        waitForEffect(latestExport(), {
          ...options,
          refresh: latestExport,
          running: (latest) =>
            latest.job?.status === "pending" ||
            latest.job?.status === "running",
        }),
      start: () =>
        Effect.map(call("startExport", {}, asStartedExport), ({ job }) => job),
    },
    folders: {
      /**
       * Adds up to 100 cards; cards already in the folder are left as they
       * are. A smart folder refuses cards (409 SMART_FOLDER).
       */
      addCards: (id: string, cardIds: string[]) =>
        call(
          "addCardsToFolder",
          { params: { folderId: id }, body: { cardIds } },
          asFolderCards
        ),
      /**
       * Creates a folder; `{ kind: "smart", query }` saves a search, whose
       * cards are whatever matches it when listed.
       */
      create: (
        input:
          | ({
              color?: FolderColor;
              kind?: "manual";
              name: string;
            } & FolderRulesInput)
          | { color?: FolderColor; kind: "smart"; name: string; query: string }
      ) => call("createFolder", { body: input }, asFolder),
      /** Deletes the folder; its cards are kept. */
      delete: (id: string) =>
        call("deleteFolder", { params: { folderId: id } }, asNothing),
      get: (id: string) =>
        call("getFolder", { params: { folderId: id } }, asFolder),
      /** How far a rule run has got, and whether it can still be undone. */
      getRuleRun,
      /** Waits for a rule run (or its undo) to finish; succeeds with it. */
      waitForRuleRun: (
        id: string,
        run: FolderRuleRun,
        options: WaitEffectOptions<FolderRuleRun> = {}
      ) =>
        waitForEffect(Effect.succeed(run), {
          ...options,
          refresh: (current) => getRuleRun(id, current.id),
          running: (current) =>
            current.status === "running" || current.status === "undoing",
        }),
      /** Every folder, sorted by name. */
      list: () => call("listFolders", {}, asFolders),
      removeCards: (id: string, cardIds: string[]) =>
        call(
          "removeCardsFromFolder",
          { params: { folderId: id }, body: { cardIds } },
          asFolderCards
        ),
      /**
       * Takes back what a rule run did, where it is still there, within a
       * day of the run. The rules stay and won't redo it.
       */
      undoRuleRun: (id: string, runId: string) =>
        call(
          "undoFolderRuleRun",
          { params: { folderId: id, runId } },
          asFolderRuleRun
        ),
      /**
       * Renames or recolors; `color: null` clears the color. `query` changes
       * a smart folder's search. Rule fields change a manual folder's rules;
       * new tags or a new or resumed search start a rule run (`ruleRunId`).
       * 409 RULE_LIMIT past 50 folders with rules.
       */
      update: (
        id: string,
        input: {
          color?: FolderColor | null;
          name?: string;
          query?: string;
        } & FolderRulesInput
      ) =>
        call(
          "updateFolder",
          { params: { folderId: id }, body: input },
          asFolder
        ),
    },
    highlights: {
      /**
       * Highlights a passage of a link's saved article, found by its text:
       * the first match unless `prefix` or `suffix` points at another. An
       * overlapping highlight merges with it. `articleKey`, `start` and
       * `end` highlight an exact span instead. 409 NO_ARTICLE without a saved
       * article, 422 QUOTE_NOT_FOUND, 409 HIGHLIGHT_LIMIT past 200.
       */
      create: (cardId: string, input: CreateHighlightInput) =>
        call(
          "createHighlight",
          { ...card(cardId), body: input },
          asCreatedHighlight
        ),
      /** Removes a highlight and its note. */
      delete: (id: string) =>
        call("deleteHighlight", { params: { highlightId: id } }, asNothing),
      /** A card's highlights, in the order they appear in its article. */
      list: (cardId: string) =>
        call("listHighlights", card(cardId), asHighlights),
      /** Writes or changes a highlight's note; `note: null` clears it. */
      update: (id: string, input: { note: string | null }) =>
        call(
          "updateHighlight",
          { params: { highlightId: id }, body: input },
          asHighlight
        ),
    },
    me: () => call("getMe", {}, asMe),
    tags: {
      /**
       * Deletes a tag from every card, including cards in Trash and Archive.
       * It finishes in the background; poll with `operation`.
       */
      delete: (tag: string) =>
        call("deleteTag", { body: { tag } }, asTagOperation),
      list: () => call("listTags", {}, asTags),
      /** Replaces `from` with `into` on every card; it finishes in the background. */
      merge: (from: string, into: string) =>
        call("mergeTags", { body: { from, into } }, asTagOperation),
      /** A tag change's progress. */
      operation: tagOperation,
      /**
       * Waits for a tag change to finish. One that made no progress for
       * as long as Teak allows comes back `failed`, as Teak gives up on it.
       */
      waitFor: (
        operation: TagOperation,
        options: WaitEffectOptions<TagOperation> = {}
      ) => {
        const stalled = (current: TagOperation) =>
          Date.now() - current.updatedAt > TAG_OPERATION_STALL_MS;
        return waitForEffect(Effect.succeed(operation), {
          ...options,
          refresh: (current) => tagOperation(current.id),
          running: (current) =>
            current.status === "running" && !stalled(current),
        }).pipe(
          Effect.map(
            (last): TagOperation =>
              last.status === "running" ? { ...last, status: "failed" } : last
          )
        );
      },
      /** Renames a tag on every card; it finishes in the background. */
      rename: (from: string, to: string) =>
        call("renameTag", { body: { from, to } }, asTagOperation),
    },
    pageSnapshots: {
      /**
       * A signed URL for the page a browser extension saw, gzipped: `PUT`
       * it with `Content-Type: application/gzip`, then pass the `fileKey`
       * to `cards.create` as `pageSnapshotKey`.
       */
      createUpload: (
        input: CreatePageSnapshotUploadInput,
        _requestOptions?: RequestOptions
      ) => call("createPageSnapshotUpload", { body: input }, asUpload),
    },
    uploads: {
      create: createUpload,
      putFile,
    },
  };
};

/** The Teak API as Effects; see `makeTeakClient`. */
export type TeakEffectClient = ReturnType<typeof makeTeakClient>;
