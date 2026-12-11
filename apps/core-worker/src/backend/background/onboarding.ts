import {
  documentTextObjectKey,
  isExtractedTextTruncated,
  searchPrefix,
} from "@teak/shared/documentText";
import { inferFileFormat } from "@teak/shared/fileFormats";
import { sha256Hex } from "@teak/shared/files/hash";
import {
  buildCardObjectKey,
  filesCardKeyPrefix,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import type { FolderColor } from "@teak/shared/folders";
import { folderNameKey } from "@teak/shared/folders";
import type { Doc } from "@teak/shared/model";
import {
  finishOnboardingCard,
  ONBOARDING_CARDS,
  ONBOARDING_FOLDER,
  ONBOARDING_SMART_FOLDER,
  ONBOARDING_TAG,
  type OnboardingStored,
  planOnboardingFiles,
} from "@teak/shared/onboarding/cards";
import { parseSearchQuery } from "@teak/shared/search/qualifiers";
import { codePointLength } from "@teak/shared/utils/codePoints";
import { asc, eq } from "drizzle-orm";
import { Effect, Schema } from "effect";
import { extractDocumentFileText } from "../../protocol";
import { saveDocumentText } from "../../workflows/cardProcessing/vault/documentText";
import { registerOwnedObject } from "../../workflows/cardProcessing/vault/ownership";
import {
  type CompletedCardDef,
  insertCompletedCards,
} from "../cards/completedCards";
import { insertFolder } from "../folders/folders";
import { cards, folders } from "../vault/schema";
import { claimVaultSetup } from "../vault/setup";
import type { WriteContext } from "../writes/context";
import { causeMessage, promised } from "./causeMessage";
import type { BackgroundContext } from "./context";
import { callCoreOp, coreOp, isCoreConfigured, putObject } from "./core";
import { type DispatchRow, registerDispatchKind } from "./dispatch";

// A new account's getting-started cards, added by the `addOnboardingCards`
// outbox row a new vault records (src/backend/account/signup.ts). The vault
// registers the files' keys as its own, the Core Worker copies them from its
// assets (`store-onboarding-files`), and one write adds the folders and cards,
// finished as if processed. A card whose files didn't store is left out (a link
// is kept, to be processed); with no Core Worker, or when storing or adding
// fails, the cards that need no files are added instead. A document card's text
// is read afterwards (`extractDocumentText`), so it is found by what it says.

type CardDoc = Doc<"cards">;

const deleteObjects = (bg: BackgroundContext, keys: string[]) =>
  keys.length === 0
    ? Effect.void
    : coreOp(bg.env, (core) => core.deleteObjects({ keys })).pipe(
        Effect.ignore
      );

/** `storeOnboardingFiles`: the files that stored, by card. */
const storeOnboardingFiles = Effect.fn("onboarding.storeFiles")(function* (
  bg: BackgroundContext
) {
  const envPrefix = parseFilesKeyPrefix(bg.env.R2_KEY_PREFIX);
  const planned = planOnboardingFiles(({ fileName, role }) =>
    buildCardObjectKey({
      envPrefix,
      userId: bg.teakUserId,
      cardId: "stored",
      role,
      fileName,
    })
  );
  const keys = planned.flatMap((card) => card.files.map((file) => file.key));
  let called = false;
  return yield* Effect.gen(function* () {
    for (const key of keys) {
      const owned = yield* promised(() =>
        registerOwnedObject(bg, { key, userId: bg.teakUserId })
      );
      if (!owned) {
        return yield* Effect.fail(new Error("account_storage_write_denied"));
      }
    }
    called = true;
    const outcome = yield* coreOp(bg.env, (core) =>
      core.storeOnboardingFiles({
        cards: planned.map((card) => ({
          onboarding: card.onboarding,
          files: card.files.map(({ contentType, key, source }) => ({
            contentType,
            key,
            source,
          })),
        })),
      })
    );
    if (outcome.kind !== "ok") {
      return yield* Effect.fail(
        new Error(`files_worker_declined:${outcome.code}`)
      );
    }
    const stored: OnboardingStored[] = [];
    for (const result of outcome.data.cards) {
      const plan = planned.find(
        (card) => card.onboarding === result.onboarding
      );
      if (!plan) {
        continue;
      }
      if (!result.stored) {
        yield* Effect.logError(
          "[onboarding] Storing a getting-started file failed",
          { onboarding: result.onboarding, error: result.error }
        );
        continue;
      }
      const sizes = new Map(result.files.map((file) => [file.key, file.size]));
      const entry: OnboardingStored = { onboarding: plan.onboarding, keys: {} };
      for (const file of plan.files) {
        entry.keys[file.slot] = file.key;
        if (file.slot === "file") {
          entry.fileSize = sizes.get(file.key);
        }
      }
      stored.push(entry);
    }
    return stored;
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logError("[onboarding] Storing the getting-started files failed", {
        error: causeMessage(cause),
      }).pipe(
        Effect.andThen(called ? deleteObjects(bg, keys) : Effect.void),
        Effect.as<OnboardingStored[]>([])
      )
    )
  );
});

/** `ensureFolder`: the account's folder of that name, made if it has none. */
const ensureFolder = (
  ctx: WriteContext,
  folder: { color: FolderColor; name: string; query?: string },
  createdAt: number
): string | null => {
  const [existing] = ctx.docs.decode<Doc<"folders">>(
    folders,
    ctx.docs
      .select(folders)
      .where(eq(folders.nameKey, folderNameKey(folder.name)))
      .limit(1)
      .values()
  );
  if (existing) {
    return existing.kind === "manual" && existing.deletingAt === undefined
      ? existing._id
      : null;
  }
  const folderId = insertFolder(
    ctx,
    folder.name,
    folder.color,
    folder.query === undefined
      ? undefined
      : parseSearchQuery(folder.query).canonical
  );
  if (createdAt !== ctx.now) {
    ctx.docs.patch(folders, folderId, { createdAt, updatedAt: createdAt });
  }
  return folderId;
};

const hasOnboardingCards = (ctx: WriteContext) =>
  ctx.docs
    .decode<CardDoc>(
      cards,
      ctx.docs.select(cards).orderBy(asc(cards.createdAt)).limit(50).values()
    )
    .some((card) => card.onboarding !== undefined);

/**
 * `insertOnboardingCards`: the folders and the cards, once per account, with
 * the stored files. Answers how many were added and which documents to read.
 */
export const insertOnboardingCards = (
  ctx: WriteContext,
  { createdAt, stored }: { createdAt: number; stored: OnboardingStored[] }
): { count: number; documents: string[] } => {
  if (ctx.account.deleting) {
    throw new Error("account_deleting");
  }
  if (!claimVaultSetup(ctx.vault) || hasOnboardingCards(ctx)) {
    return { count: 0, documents: [] };
  }
  const prefix = `${filesCardKeyPrefix(parseFilesKeyPrefix(ctx.env.R2_KEY_PREFIX), ctx.teakUserId)}/`;
  for (const entry of stored) {
    if (Object.values(entry.keys).some((key) => !key?.startsWith(prefix))) {
      throw new Error("Onboarding file key does not belong to the user");
    }
  }
  const folderId = ensureFolder(ctx, ONBOARDING_FOLDER, ctx.now);
  ensureFolder(ctx, ONBOARDING_SMART_FOLDER, ctx.now + 1);
  const byCard = new Map(stored.map((entry) => [entry.onboarding, entry]));
  const defs: CompletedCardDef[] = [];
  for (const [index, def] of ONBOARDING_CARDS.entries()) {
    const card = finishOnboardingCard(def, byCard.get(def.onboarding), ctx.now);
    if (card) {
      defs.push({
        ...card,
        createdAt: createdAt - index * 1000,
        tags: [ONBOARDING_TAG],
        ...(folderId ? { folderIds: [folderId] } : {}),
      });
    }
  }
  return {
    count: defs.length,
    documents: insertCompletedCards(ctx, defs).documents,
  };
};

/**
 * `extractDocumentText` for one card: the Core Worker reads the stored
 * file's text, which is stored beside it and made the card's search text.
 */
const extractDocumentText = Effect.fn("onboarding.extractDocumentText")(
  function* (bg: BackgroundContext, cardId: string) {
    const card = yield* bg.writing((ctx) =>
      ctx.docs.get<CardDoc>(cards, cardId)
    );
    if (
      card?.type !== "document" ||
      card.hasExtractedText ||
      !(card.fileKey && card.fileMetadata?.fileName)
    ) {
      return;
    }
    const format = inferFileFormat({
      fileName: card.fileMetadata.fileName,
      mimeType: card.fileMetadata.mimeType,
    });
    if (!format) {
      return;
    }
    const fileKey = card.fileKey;
    yield* Effect.gen(function* () {
      const extracted = yield* promised(() =>
        extractDocumentFileText(
          (params) => callCoreOp(bg.env, (core) => core.inspect({ ...params })),
          fileKey,
          format,
          card
        )
      );
      // `storeDocumentText`.
      const text = extracted.text.trim();
      if (!text) {
        return;
      }
      const key = documentTextObjectKey(
        filesCardKeyPrefix(
          parseFilesKeyPrefix(bg.env.R2_KEY_PREFIX),
          bg.teakUserId
        ),
        card._id,
        yield* Effect.promise(() => sha256Hex(text))
      );
      if (card.documentTextKey !== key) {
        yield* promised(() =>
          putObject(bg.env, {
            body: new TextEncoder().encode(text),
            contentType: "text/plain; charset=utf-8",
            key,
          })
        );
      }
      yield* bg.writing((ctx) =>
        saveDocumentText(ctx, {
          cardId: card._id,
          key,
          text: searchPrefix(text),
          charCount: codePointLength(text),
          truncated: isExtractedTextTruncated(text, extracted.pageCount),
        })
      );
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("[extractDocumentText] extraction failed", {
          cardId,
          message: causeMessage(cause),
        })
      )
    );
  }
);

const paramsSchema = Schema.Struct({ createdAt: Schema.Finite });

/** `addOnboardingCards`, when the vault's outbox row comes due. */
export const addOnboardingCards = Effect.fn("onboarding.addCards")(function* (
  bg: BackgroundContext,
  row: Pick<DispatchRow, "params">
) {
  const { createdAt } = yield* Schema.decodeUnknownEffect(paramsSchema)(
    row.params
  );
  const stored = isCoreConfigured(bg.env)
    ? yield* storeOnboardingFiles(bg)
    : [];
  const storedKeys = stored.flatMap(
    (entry) => Object.values(entry.keys) as string[]
  );
  const added = yield* bg
    .writing((ctx) => insertOnboardingCards(ctx, { createdAt, stored }))
    .pipe(
      Effect.tap((inserted) =>
        inserted.count === 0 ? deleteObjects(bg, storedKeys) : Effect.void
      ),
      Effect.catchCause((cause) =>
        Effect.logError(
          "[onboarding] Adding the getting-started cards failed",
          {
            error: causeMessage(cause),
          }
        ).pipe(
          Effect.andThen(deleteObjects(bg, storedKeys)),
          Effect.andThen(
            bg.writing((ctx) =>
              insertOnboardingCards(ctx, { createdAt, stored: [] })
            )
          ),
          Effect.catchCause((fallback) =>
            Effect.logError("[onboarding] The fallback cards failed too", {
              error: causeMessage(fallback),
            }).pipe(Effect.as(null))
          )
        )
      )
    );
  if (!added) {
    return;
  }
  for (const cardId of added.documents) {
    yield* extractDocumentText(bg, cardId);
  }
});

registerDispatchKind("addOnboardingCards", {
  delivery: "call",
  run: addOnboardingCards,
});
