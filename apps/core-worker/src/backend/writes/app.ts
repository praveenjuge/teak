import type { AppApiFunctionName } from "@teak/shared/appApiContract";
import { BULK_CARD_ACTIONS } from "@teak/shared/bulkCardActions";
import { cardTypes } from "@teak/shared/constants";
import { toWireJson, type Value } from "@teak/shared/wireValue";
import { Effect, Schema } from "effect";
import { GlobalDatabaseFailed } from "../../services/globalDatabase";
import { PROCESSING_APP_WRITES } from "../../workflows/cardProcessing/vault/reprocess";
import { EXPORT_APP_WRITES } from "../../workflows/export/vault/app";
import { IMPORT_APP_WRITES } from "../../workflows/import/vault/app";
import { ACCOUNT_WRITES } from "../account/appWrites";
import {
  type AccountContext,
  type AccountWrite,
  accountWriteRun,
} from "../account/context";
import { SETTINGS_APP_WRITES } from "../account/settings";
import { backgroundContext } from "../background/context";
import { LINK_PASTE_APP_WRITES } from "../background/links/pasteLinks";
import { applyBulkCardAction } from "../cards/bulk";
import { type CreateCardArgs, createCardForUser } from "../cards/createCard";
import { emptyTrash, permanentDeleteCard } from "../cards/deleteCard";
import { reorderPinnedCards, setCardPinned } from "../cards/pins";
import { UPDATE_CARD_FIELDS, updateCardField } from "../cards/updateCard";
import { FOLDER_APP_WRITES } from "../folders/appWrites";
import { HIGHLIGHT_APP_WRITES } from "../highlights/appWrites";
import {
  appAnswer,
  appFailureAnswer,
  DocumentId,
  parseAppArgs,
  type ReadResponse,
} from "../reads/appApi";
import type { SessionCaller } from "../reads/context";
import { TAG_APP_WRITES } from "../tags/appWrites";
import { UPLOAD_APP_WRITES } from "../uploads/registry";
import { type AppWrites, appWrite } from "./appWrite";
import { refuse, type WriteContext } from "./context";
import {
  type PrepareContext,
  runWrite,
  vaultWrite,
  type WriteStores,
} from "./run";

// The app API's mutations in the backend (`POST /app/<module>/<name>`),
// each checked with a strict schema and answered in the app API's
// envelope.

const cardType = Schema.Literals(cardTypes as unknown as [string, ...string[]]);

/** `colorValidator`. */
const color = Schema.Struct({
  hex: Schema.String,
  name: Schema.optional(Schema.String),
  rgb: Schema.optional(
    Schema.Struct({ r: Schema.Finite, g: Schema.Finite, b: Schema.Finite })
  ),
  hsl: Schema.optional(
    Schema.Struct({ h: Schema.Finite, s: Schema.Finite, l: Schema.Finite })
  ),
});

/** `sessionCreateCardArgs`. */
const createCardArgs = {
  content: Schema.String,
  type: cardType.pipe(Schema.optional),
  url: Schema.optional(Schema.String),
  fileKey: Schema.optional(Schema.String),
  thumbnailKey: Schema.optional(Schema.String),
  tags: Schema.mutable(Schema.Array(Schema.String)).pipe(Schema.optional),
  notes: Schema.optional(Schema.String),
  metadata: Schema.optional(Schema.Any),
  colors: Schema.mutable(Schema.Array(color)).pipe(Schema.optional),
  source: Schema.Literals(["web", "apple", "android", "share_intent"]).pipe(
    Schema.optional
  ),
};

const createFor = (
  ctx: WriteContext,
  { source, ...args }: { source?: string } & Record<string, unknown>,
  trashedDuplicate?: "report" | "restore"
) =>
  createCardForUser(ctx, args as unknown as CreateCardArgs, {
    source: (source ?? "unknown") as "web",
    trashedDuplicate,
  });

const bulkAction = Schema.Literals(BULK_CARD_ACTIONS);

const CARD_APP_WRITES: AppWrites = {
  "cards:createCard": appWrite(
    Schema.Struct(createCardArgs),
    (ctx, args) => createFor(ctx, args).cardId
  ),
  "cards:createCardWithOutcome": appWrite(
    Schema.Struct({
      ...createCardArgs,
      trashedDuplicate: Schema.Literals(["report", "restore"]).pipe(
        Schema.optional
      ),
    }),
    (ctx, { trashedDuplicate, ...args }) =>
      createFor(ctx, args, trashedDuplicate)
  ),
  "cards:updateCardField": appWrite(
    Schema.Struct({
      cardId: DocumentId,
      field: Schema.Literals(UPDATE_CARD_FIELDS),
      value: Schema.optional(Schema.Any),
      tagToRemove: Schema.optional(Schema.String),
    }),
    (ctx, args) => {
      updateCardField(ctx, args, { source: "app" });
      return null;
    }
  ),
  "cards:bulkUpdateCards": appWrite(
    Schema.Struct({
      cardIds: Schema.mutable(Schema.Array(DocumentId)),
      action: bulkAction,
      tags: Schema.mutable(Schema.Array(Schema.String)).pipe(Schema.optional),
      folderId: Schema.optional(DocumentId),
      fromFolderId: Schema.optional(DocumentId),
    }),
    (ctx, args) =>
      applyBulkCardAction(ctx, {
        ...args,
        action: args.action as Parameters<
          typeof applyBulkCardAction
        >[1]["action"],
      })
  ),
  "cards:permanentDeleteCard": appWrite(
    Schema.Struct({ id: DocumentId }),
    (ctx, { id }) => {
      permanentDeleteCard(ctx, id);
      return null;
    }
  ),
  "cards:emptyTrash": appWrite(Schema.Struct({}), (ctx) => emptyTrash(ctx)),
  "cards:setCardPinned": appWrite(
    Schema.Struct({ cardId: DocumentId, pinned: Schema.Boolean }),
    (ctx, { cardId, pinned }) => {
      setCardPinned(ctx, cardId, pinned);
      return null;
    }
  ),
  "cards:reorderPinnedCards": appWrite(
    Schema.Struct({ cardIds: Schema.mutable(Schema.Array(DocumentId)) }),
    (ctx, { cardIds }) => {
      reorderPinnedCards(ctx, cardIds);
      return null;
    }
  ),
};

const APP_WRITES: AppWrites = {
  ...CARD_APP_WRITES,
  ...PROCESSING_APP_WRITES,
  ...FOLDER_APP_WRITES,
  ...TAG_APP_WRITES,
  ...HIGHLIGHT_APP_WRITES,
  ...SETTINGS_APP_WRITES,
  ...EXPORT_APP_WRITES,
  ...IMPORT_APP_WRITES,
  ...LINK_PASTE_APP_WRITES,
  ...UPLOAD_APP_WRITES,
};

/** The vault write that answers an app function, if any. */
export const appWriteFor = (name: AppApiFunctionName) => APP_WRITES[name];

/** Whether the backend serves this app mutation or action. */
export const servesAppWrite = (name: AppApiFunctionName) =>
  Object.hasOwn(APP_WRITES, name) || Object.hasOwn(ACCOUNT_WRITES, name);

/** An app write's caller: the session's owner, null when signed out. */
export type AppWritePrepare = Omit<PrepareContext, "teakUserId"> & {
  requestUrl: string;
  session: SessionCaller | null;
  teakUserId: string | null;
};

/** An account write's context (src/backend/account) for the caller. */
export const accountContext = (
  stores: WriteStores,
  prepare: AppWritePrepare
): AccountContext => {
  const { teakUserId } = prepare;
  return {
    ...(teakUserId
      ? { background: backgroundContext(stores, prepare.env, teakUserId) }
      : {}),
    env: prepare.env,
    global: prepare.global,
    now: prepare.now,
    requestUrl: prepare.requestUrl,
    session: prepare.session,
    teakUserId,
    read: {
      env: prepare.env,
      global: prepare.global,
      now: prepare.now,
      requestUrl: prepare.requestUrl,
      session: prepare.session,
      teakUserId,
      vault: stores.vault,
    },
    vault: (work) => {
      if (!teakUserId) {
        throw refuse("UNAUTHENTICATED", "User must be authenticated");
      }
      return runWrite(stores, { ...prepare, teakUserId }, work);
    },
    writing: (work) =>
      teakUserId
        ? vaultWrite(stores, { ...prepare, teakUserId }, work)
        : Effect.fail(refuse("UNAUTHENTICATED", "User must be authenticated")),
    d1: (run) =>
      Effect.tryPromise({
        try: () => Promise.resolve().then(() => run(prepare.global)),
        catch: (cause) => new GlobalDatabaseFailed({ cause }),
      }),
  };
};

/** An account write (src/backend/account) for the session. */
const accountWriteAnswer = Effect.fn("accountWriteAnswer")(function* (
  stores: WriteStores,
  prepare: AppWritePrepare,
  write: AccountWrite,
  body: string
) {
  const parsed = parseAppArgs(write.args, body);
  if ("answer" in parsed) {
    return parsed.answer;
  }
  const ctx = accountContext(stores, prepare);
  return yield* accountWriteRun(write, ctx, parsed.args).pipe(
    Effect.map((result) =>
      appAnswer(200, toWireJson((result ?? null) as Value))
    ),
    Effect.catch((error) => appFailureAnswer(error, "write"))
  );
});

/**
 * One app mutation or action for the session's owner (null: signed out,
 * which every card mutation refuses as UNAUTHENTICATED, after its
 * arguments), answered as the app API answers.
 */
export const appWriteAnswer = Effect.fn("appWriteAnswer")(function* (
  stores: WriteStores,
  prepare: AppWritePrepare,
  name: AppApiFunctionName,
  body: string
) {
  const accountWrite = ACCOUNT_WRITES[name];
  if (accountWrite) {
    return yield* accountWriteAnswer(stores, prepare, accountWrite, body);
  }
  const write = APP_WRITES[name];
  if (!write) {
    return yield* Effect.die(new Error(`the backend has no write ${name}`));
  }
  const parsed = parseAppArgs(write.args, body);
  if ("answer" in parsed) {
    return parsed.answer;
  }
  const { teakUserId } = prepare;
  if (!teakUserId) {
    return write.signedOut
      ? appAnswer(200, toWireJson((write.signedOut.value ?? null) as Value))
      : yield* appFailureAnswer(
          refuse("UNAUTHENTICATED", "User must be authenticated"),
          "write"
        );
  }
  return yield* vaultWrite(
    stores,
    {
      env: prepare.env,
      global: prepare.global,
      now: prepare.now,
      teakUserId,
    },
    (ctx) => write.run(ctx, parsed.args)
  ).pipe(
    Effect.map((result) =>
      appAnswer(200, toWireJson((result ?? null) as Value))
    ),
    // D1's own error, or what the write threw, is the failure answered.
    Effect.catchTag("GlobalDatabaseFailed", (failed) =>
      appFailureAnswer(failed.cause, "write")
    ),
    Effect.catchDefect((defect) => appFailureAnswer(defect, "write"))
  );
});

/** `appWriteAnswer` as a Promise. */
export const runAppWrite = (
  stores: WriteStores,
  prepare: AppWritePrepare,
  name: AppApiFunctionName,
  body: string
): Promise<ReadResponse> =>
  Effect.runPromise(appWriteAnswer(stores, prepare, name, body));
