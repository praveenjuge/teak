import type { AppApiFunctionName } from "@teak/shared/appApiContract";
import { BULK_CARD_ACTIONS } from "@teak/shared/bulkCardActions";
import { cardTypes } from "@teak/shared/constants";
import { toWireJson, type Value } from "@teak/shared/wireValue";
import { Effect } from "effect";
import { z } from "zod";
import { PROCESSING_APP_WRITES } from "../../workflows/cardProcessing/vault/reprocess";
import { EXPORT_APP_WRITES } from "../../workflows/export/vault/app";
import { IMPORT_APP_WRITES } from "../../workflows/import/vault/app";
import { ACCOUNT_WRITES } from "../account/appWrites";
import type { AccountContext, AccountWrite } from "../account/context";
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
  appAttempt,
  appFailureAnswer,
  documentId,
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
// each checked with a strict zod schema and answered in the app API's
// envelope.

const cardType = z.enum(cardTypes as unknown as [string, ...string[]]);

/** `colorValidator`. */
const color = z.strictObject({
  hex: z.string(),
  name: z.string().optional(),
  rgb: z
    .strictObject({ r: z.number(), g: z.number(), b: z.number() })
    .optional(),
  hsl: z
    .strictObject({ h: z.number(), s: z.number(), l: z.number() })
    .optional(),
});

/** `sessionCreateCardArgs`. */
const createCardArgs = {
  content: z.string(),
  type: cardType.optional(),
  url: z.string().optional(),
  fileKey: z.string().optional(),
  thumbnailKey: z.string().optional(),
  tags: z.array(z.string()).optional(),
  notes: z.string().optional(),
  metadata: z.any().optional(),
  colors: z.array(color).optional(),
  source: z.enum(["web", "apple", "android", "share_intent"]).optional(),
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

const bulkAction = z.enum(BULK_CARD_ACTIONS);

const CARD_APP_WRITES: AppWrites = {
  "cards:createCard": appWrite(
    z.strictObject(createCardArgs),
    (ctx, args) => createFor(ctx, args).cardId
  ),
  "cards:createCardWithOutcome": appWrite(
    z.strictObject({
      ...createCardArgs,
      trashedDuplicate: z.enum(["report", "restore"]).optional(),
    }),
    (ctx, { trashedDuplicate, ...args }) =>
      createFor(ctx, args, trashedDuplicate)
  ),
  "cards:updateCardField": appWrite(
    z.strictObject({
      cardId: documentId(),
      field: z.enum(UPDATE_CARD_FIELDS),
      value: z.any().optional(),
      tagToRemove: z.string().optional(),
    }),
    (ctx, args) => {
      updateCardField(ctx, args, { source: "app" });
      return null;
    }
  ),
  "cards:bulkUpdateCards": appWrite(
    z.strictObject({
      cardIds: z.array(documentId()),
      action: bulkAction,
      tags: z.array(z.string()).optional(),
      folderId: documentId().optional(),
      fromFolderId: documentId().optional(),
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
    z.strictObject({ id: documentId() }),
    (ctx, { id }) => {
      permanentDeleteCard(ctx, id);
      return null;
    }
  ),
  "cards:emptyTrash": appWrite(z.strictObject({}), (ctx) => emptyTrash(ctx)),
  "cards:setCardPinned": appWrite(
    z.strictObject({ cardId: documentId(), pinned: z.boolean() }),
    (ctx, { cardId, pinned }) => {
      setCardPinned(ctx, cardId, pinned);
      return null;
    }
  ),
  "cards:reorderPinnedCards": appWrite(
    z.strictObject({ cardIds: z.array(documentId()) }),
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
  return yield* appAttempt(() => write.run(ctx, parsed.args)).pipe(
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
