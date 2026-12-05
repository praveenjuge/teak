import type { AppApiFunctionName } from "@teak/convex/shared/appApiContract";
import { bulkCardActionValidator } from "@teak/convex/shared/bulkCardActions";
import { cardTypes } from "@teak/convex/shared/constants";
import { convexToJson, type Value } from "convex/values";
import { z } from "zod";
import { backgroundContext } from "../background/context";
import { EXPORT_APP_WRITES } from "../background/exports/app";
import { IMPORT_APP_WRITES } from "../background/imports/app";
import { LINK_PASTE_APP_WRITES } from "../background/links/pasteLinks";
import { PROCESSING_APP_WRITES } from "../background/processing/reprocess";
import { UPLOAD_APP_WRITES } from "../background/uploads/registry";
import {
  appAnswer,
  appFailure,
  convexId,
  parseAppArgs,
  type ReadResponse,
} from "../reads/appApi";
import type { SessionCaller } from "../reads/context";
import type { AccountContext, AccountWrite } from "./account/context";
import { ACCOUNT_WRITES } from "./account/registry";
import { type AppWrites, appWrite } from "./appWrite";
import { applyBulkCardAction } from "./cards/bulk";
import { type CreateCardArgs, createCardForUser } from "./cards/createCard";
import { emptyTrash, permanentDeleteCard } from "./cards/deleteCard";
import { reorderPinnedCards, setCardPinned } from "./cards/pins";
import { UPDATE_CARD_FIELDS, updateCardField } from "./cards/updateCard";
import { refuse, type WriteContext } from "./context";
import { FOLDER_APP_WRITES } from "./folders/app";
import { HIGHLIGHT_APP_WRITES } from "./highlights/app";
import { type PrepareContext, runWrite, type WriteStores } from "./run";
import { SETTINGS_APP_WRITES } from "./settings/app";
import { TAG_APP_WRITES } from "./tags/app";

// The app API's mutations on teak-api (`POST /app/<module>/<name>`),
// each checked with a strict zod schema shaped as Convex's validator and
// answered in the app API's envelope, as `appApi/http.ts` answers them.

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

const bulkAction = z.enum(
  bulkCardActionValidator.members.map((member) => member.value) as unknown as [
    string,
    ...string[],
  ]
);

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
      cardId: convexId(),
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
      cardIds: z.array(convexId()),
      action: bulkAction,
      tags: z.array(z.string()).optional(),
      folderId: convexId().optional(),
      fromFolderId: convexId().optional(),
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
    z.strictObject({ id: convexId() }),
    (ctx, { id }) => {
      permanentDeleteCard(ctx, id);
      return null;
    }
  ),
  "cards:emptyTrash": appWrite(z.strictObject({}), (ctx) => emptyTrash(ctx)),
  "cards:setCardPinned": appWrite(
    z.strictObject({ cardId: convexId(), pinned: z.boolean() }),
    (ctx, { cardId, pinned }) => {
      setCardPinned(ctx, cardId, pinned);
      return null;
    }
  ),
  "cards:reorderPinnedCards": appWrite(
    z.strictObject({ cardIds: z.array(convexId()) }),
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

/** Whether teak-api serves this app mutation or action. */
export const servesAppWrite = (name: AppApiFunctionName) =>
  Object.hasOwn(APP_WRITES, name) || Object.hasOwn(ACCOUNT_WRITES, name);

/** An app write's caller: the session's owner, null when signed out. */
export type AppWritePrepare = Omit<PrepareContext, "teakUserId"> & {
  requestUrl: string;
  session: SessionCaller | null;
  teakUserId: string | null;
};

/** An account write's context (src/writes/account) for the caller. */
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
      shadow: false,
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

/** Runs an account write (src/writes/account) for the session. */
const runAccountWrite = async (
  stores: WriteStores,
  prepare: AppWritePrepare,
  write: AccountWrite,
  body: string
): Promise<ReadResponse> => {
  const parsed = parseAppArgs(write.args, body);
  if ("answer" in parsed) {
    return parsed.answer;
  }
  const ctx = accountContext(stores, prepare);
  try {
    const result = await write.run(ctx, parsed.args);
    return appAnswer(200, convexToJson((result ?? null) as Value));
  } catch (error) {
    return appFailure(error, "write");
  }
};

/**
 * Runs one app mutation or action for the session's owner (null: signed
 * out, which every card mutation refuses as UNAUTHENTICATED, after its
 * arguments).
 */
export const runAppWrite = async (
  stores: WriteStores,
  prepare: AppWritePrepare,
  name: AppApiFunctionName,
  body: string
): Promise<ReadResponse> => {
  const accountWrite = ACCOUNT_WRITES[name];
  if (accountWrite) {
    return await runAccountWrite(stores, prepare, accountWrite, body);
  }
  const write = APP_WRITES[name];
  if (!write) {
    throw new Error(`teak-api has no write ${name}`);
  }
  const parsed = parseAppArgs(write.args, body);
  if ("answer" in parsed) {
    return parsed.answer;
  }
  try {
    const { teakUserId } = prepare;
    if (!teakUserId) {
      if (write.signedOut) {
        return appAnswer(
          200,
          convexToJson((write.signedOut.value ?? null) as Value)
        );
      }
      throw refuse("UNAUTHENTICATED", "User must be authenticated");
    }
    const result = await runWrite(
      stores,
      {
        env: prepare.env,
        global: prepare.global,
        now: prepare.now,
        teakUserId,
      },
      (ctx) => write.run(ctx, parsed.args)
    );
    return appAnswer(200, convexToJson((result ?? null) as Value));
  } catch (error) {
    return appFailure(error, "write");
  }
};
