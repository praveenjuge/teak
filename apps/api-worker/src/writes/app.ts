import type { AppApiFunctionName } from "@teak/convex/shared/appApiContract";
import { bulkCardActionValidator } from "@teak/convex/shared/bulkCardActions";
import { cardTypes } from "@teak/convex/shared/constants";
import { convexToJson, type Value } from "convex/values";
import { z } from "zod";
import {
  appAnswer,
  appFailure,
  convexId,
  parseAppArgs,
  type ReadResponse,
} from "../reads/appApi";
import { applyBulkCardAction } from "./cards/bulk";
import { type CreateCardArgs, createCardForUser } from "./cards/createCard";
import { emptyTrash, permanentDeleteCard } from "./cards/deleteCard";
import { reorderPinnedCards, setCardPinned } from "./cards/pins";
import { UPDATE_CARD_FIELDS, updateCardField } from "./cards/updateCard";
import { refuse, type WriteContext } from "./context";
import { type PrepareContext, runWrite, type WriteStores } from "./run";

// The app API's card mutations on teak-api (`POST /app/<module>/<name>`),
// each checked with a strict zod schema shaped as Convex's validator and
// answered in the app API's envelope, as `appApi/http.ts` answers them.

interface AppWrite<A = unknown> {
  args: z.ZodType<A>;
  run: (ctx: WriteContext, args: A) => unknown;
}

const appWrite = <S extends z.ZodType>(
  args: S,
  run: (ctx: WriteContext, args: z.infer<S>) => unknown
): AppWrite => ({ args, run: run as AppWrite["run"] });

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

const APP_WRITES: Partial<Record<AppApiFunctionName, AppWrite>> = {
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

/** Whether teak-api serves this app mutation. */
export const servesAppWrite = (name: AppApiFunctionName) =>
  Object.hasOwn(APP_WRITES, name);

/**
 * Runs one app mutation for the session's owner (null: signed out, which
 * every card mutation refuses as UNAUTHENTICATED, after its arguments).
 */
export const runAppWrite = async (
  stores: WriteStores,
  prepare: Omit<PrepareContext, "teakUserId"> & { teakUserId: string | null },
  name: AppApiFunctionName,
  body: string
): Promise<ReadResponse> => {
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
      throw refuse("UNAUTHENTICATED", "User must be authenticated");
    }
    const result = await runWrite(stores, { ...prepare, teakUserId }, (ctx) =>
      write.run(ctx, parsed.args)
    );
    return appAnswer(200, convexToJson((result ?? null) as Value));
  } catch (error) {
    return appFailure(error, "write");
  }
};
