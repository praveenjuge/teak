import { Effect, Schema } from "effect";
import { isObject, TeakApiError } from "./errors";
import type {
  Card,
  CardContent,
  CardsPage,
  CreateCardResponse,
  CreatedHighlight,
  CreateUploadResponse,
  ExportJob,
  Folder,
  FolderCardsResult,
  FolderRuleRun,
  Highlight,
  LatestExport,
  Me,
  RefreshCardResponse,
  SavedPdf,
  TagList,
  TagOperation,
} from "./model";

/**
 * Reads an answer: succeeds with it as the API sent it, newer fields
 * included, once the fields the SDK relies on fit; fails with a
 * `PARSE_ERROR` when one doesn't.
 */
export type AnswerParser<A> = (
  value: unknown
) => Effect.Effect<A, TeakApiError>;

const unexpected = (what?: string) =>
  new TeakApiError(
    "PARSE_ERROR",
    what && `Teak returned an unexpected ${what} payload.`
  );

const answer =
  <A>() =>
  <S extends Schema.Constraint>(fields: S, what?: string): AnswerParser<A> => {
    const fits = Schema.is(fields);
    return (value) =>
      fits(value)
        ? Effect.succeed(value as unknown as A)
        : Effect.fail(unexpected(what));
  };

/** An answer passed on without a check. */
export const asSentBack =
  <A>(): AnswerParser<A> =>
  (value) =>
    Effect.succeed(value as A);

/** The answer to a call that has nothing to say. */
export const asNothing: AnswerParser<null> = () => Effect.succeed(null);

const Items = Schema.Struct({ items: Schema.Array(Schema.Unknown) });
const asItems = answer<{ items: unknown[] }>()(Items);

const asListOf =
  <A>(item: AnswerParser<A>): AnswerParser<{ items: A[] }> =>
  (value) =>
    asItems(value).pipe(
      Effect.flatMap(({ items }) => Effect.forEach(items, item)),
      Effect.map((items) => ({ items }))
    );

export const asCard = answer<Card>()(
  Schema.Struct({ content: Schema.String, id: Schema.String }),
  "card"
);
export const asPage = answer<CardsPage>()(
  Schema.Struct({
    items: Schema.Array(Schema.Unknown),
    pageInfo: Schema.Record(Schema.String, Schema.Unknown),
  })
);
export const asPinnedCards: AnswerParser<CardsPage["items"]> = (value) =>
  Effect.map(asItems(value), ({ items }) => items as CardsPage["items"]);
export const asFolder = answer<Folder>()(
  Schema.Struct({ id: Schema.String, name: Schema.String }),
  "folder"
);
export const asFolders = asListOf(asFolder);
export const asFolderRuleRun = answer<FolderRuleRun>()(
  Schema.Struct({ id: Schema.String, status: Schema.String }),
  "folder rule run"
);
const HighlightShape = Schema.Struct({
  id: Schema.String,
  quote: Schema.String,
});
export const asHighlight = answer<Highlight>()(HighlightShape, "highlight");
export const asCreatedHighlight = answer<CreatedHighlight>()(
  HighlightShape,
  "highlight"
);
export const asHighlights = asListOf(asHighlight);

const Strings = Schema.Array(Schema.String);
const isStrings = Schema.is(Strings);
const asFolderCardIds = answer<
  FolderCardsResult & { folderLimitIds?: unknown }
>()(Schema.Struct({ failedIds: Strings, updatedIds: Strings }));
export const asFolderCards: AnswerParser<FolderCardsResult> = (value) =>
  Effect.map(
    asFolderCardIds(value),
    ({ failedIds, folderLimitIds, updatedIds }) => ({
      updatedIds,
      failedIds,
      folderLimitIds: isStrings(folderLimitIds) ? [...folderLimitIds] : [],
    })
  );

const asOperation = answer<TagOperation & { operationId?: string }>()(
  Schema.Struct({ id: Schema.String, status: Schema.String }),
  "tag operation"
);
export const asTagOperation: AnswerParser<TagOperation> = (value) =>
  Effect.map(
    asOperation(value),
    ({ operationId: _operationId, ...operation }) => operation
  );
const asTagItems = answer<{ items: unknown[]; recent?: unknown }>()(Items);
export const asTags: AnswerParser<TagList> = (value) =>
  Effect.map(asTagItems(value), ({ items, recent }) => ({
    recent: isStrings(recent) ? [...recent] : [],
    items: items.filter(isObject).map((tag) => ({
      count: Number(tag.count) || 0,
      name: String(tag.name || ""),
    })),
  }));
export const asCreate = answer<CreateCardResponse>()(
  Schema.Struct({ cardId: Schema.String, status: Schema.Literal("created") })
);
export const asRefresh = answer<RefreshCardResponse>()(
  Schema.Struct({ cardId: Schema.String, status: Schema.Literal("queued") })
);
const asPdf = answer<SavedPdf>()(
  Schema.Struct({ cardId: Schema.String, created: Schema.Boolean })
);
export const asSavedPdf: AnswerParser<SavedPdf> = (value) =>
  Effect.map(asPdf(value), ({ cardId, created }) => ({ cardId, created }));
export const asCardContent = answer<CardContent>()(
  Schema.Struct({
    cardId: Schema.String,
    charCount: Schema.Number,
    kind: Schema.String,
    text: Schema.String,
    truncated: Schema.Boolean,
  })
);
const asAccount = answer<{ data: Me }>()(
  Schema.Struct({ data: Schema.Struct({ id: Schema.String }) })
);
export const asMe: AnswerParser<Me> = (value) =>
  Effect.map(asAccount(value), ({ data }) => data);
export const asLatestExport = answer<LatestExport>()(
  Schema.Struct({ canStartNew: Schema.Boolean })
);
export const asStartedExport = answer<{ job: ExportJob }>()(
  Schema.Struct({ job: Schema.Record(Schema.String, Schema.Unknown) })
);
export const asUpload = answer<CreateUploadResponse>()(
  Schema.Struct({
    appUrl: Schema.optionalKey(Schema.String),
    cardId: Schema.optionalKey(Schema.String),
    expiresIn: Schema.Number,
    fileKey: Schema.String,
    maxFileSize: Schema.Number,
    method: Schema.Literal("PUT"),
    uploadUrl: Schema.String,
  })
);
