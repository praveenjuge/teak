import type { Doc } from "@teak/convex/_generated/dataModel";
import {
  documentTextObjectKey,
  isExtractedTextTruncated,
  searchPrefix,
} from "@teak/convex/shared/documentText";
import { inferFileFormat } from "@teak/convex/shared/fileFormats";
import type { FolderColor } from "@teak/convex/shared/folders";
import { folderNameKey } from "@teak/convex/shared/folders";
import {
  type DefaultCardDef,
  finishOnboardingCard,
  ONBOARDING_CARDS,
  ONBOARDING_FOLDER,
  ONBOARDING_SMART_FOLDER,
  ONBOARDING_TAG,
  type OnboardingStored,
  planOnboardingFiles,
} from "@teak/convex/shared/onboarding/cards";
import {
  buildInitialProcessingStatus,
  type ProcessingStatus,
  stageCompleted,
} from "@teak/convex/shared/processingStatus";
import { parseSearchQuery } from "@teak/convex/shared/search/qualifiers";
import { codePointLength } from "@teak/convex/shared/utils/codePoints";
import { buildColorFacets } from "@teak/convex/shared/utils/colorUtils";
import {
  buildCardObjectKey,
  extractDocumentFileText,
  filesCardKeyPrefix,
  parseFilesKeyPrefix,
  sha256Hex,
} from "@teak/files-protocol";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { cards, folders, vaultSetups } from "../vault/schema";
import { insertCard, type NewCard } from "../writes/cards/cardWrites";
import { ensureCardUsageShards } from "../writes/cards/usage";
import type { WriteContext } from "../writes/context";
import { insertFolder } from "../writes/folders/folders";
import { queueCardProcessing } from "../writes/outbox";
import type { BackgroundContext } from "./context";
import { callCoreOp, isCoreConfigured, putObject } from "./core";
import { type DispatchRow, registerDispatchKind } from "./dispatch";
import { saveDocumentText } from "./processing/documentText";
import { registerOwnedObject } from "./processing/ownership";
import { storeCardTranscript } from "./processing/textContents";

// A new account's getting-started cards: Convex's `addOnboardingCards`
// (`card/onboardingFiles.ts`) and `insertOnboardingCards`
// (`card/defaultCards.ts`), as the `addOnboardingCards` outbox row a new
// vault records (src/writes/account/signup.ts). The vault registers the
// files' keys as its own, the Core Worker copies them from its assets
// (`store-onboarding-files`), and one write adds the folders and cards,
// finished as if processed. A card whose files didn't store is left out (a
// link is kept, to be processed); with no Core Worker, or when storing or
// adding fails, the cards that need no files are added instead, as Convex's
// backstop does. A document card's text is read afterwards
// (`extractDocumentText`), so it is found by what it says.

type CardDoc = Doc<"cards">;

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const deleteObjects = (bg: BackgroundContext, keys: string[]) =>
  keys.length === 0
    ? Promise.resolve()
    : callCoreOp(bg.env, { op: "delete-objects", params: { keys } }).then(
        () => undefined,
        () => undefined
      );

/** `storeOnboardingFiles`: the files that stored, by card. */
const storeOnboardingFiles = async (
  bg: BackgroundContext
): Promise<OnboardingStored[]> => {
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
  try {
    for (const key of keys) {
      if (!(await registerOwnedObject(bg, { key, userId: bg.teakUserId }))) {
        throw new Error("account_storage_write_denied");
      }
    }
    called = true;
    const outcome = await callCoreOp(bg.env, {
      op: "store-onboarding-files",
      params: {
        cards: planned.map((card) => ({
          onboarding: card.onboarding,
          files: card.files.map(({ contentType, key, source }) => ({
            contentType,
            key,
            source,
          })),
        })),
      },
    });
    if (outcome.kind !== "ok") {
      throw new Error(`files_worker_declined:${outcome.code}`);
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
        console.error("[onboarding] Storing a getting-started file failed", {
          onboarding: result.onboarding,
          error: result.error,
        });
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
  } catch (error) {
    console.error("[onboarding] Storing the getting-started files failed", {
      error: errorMessage(error),
    });
    if (called) {
      await deleteObjects(bg, keys);
    }
    return [];
  }
};

const completedProcessingStatus = (now: number): ProcessingStatus => ({
  classify: stageCompleted(now, 1),
  categorize: stageCompleted(now, 1),
  metadata: stageCompleted(now, 1),
  renderables: stageCompleted(now, 1),
});

const withoutUndefined = <T extends object>(value: T): T =>
  Object.fromEntries(
    Object.entries(value).filter(([, field]) => field !== undefined)
  ) as T;

type OnboardingCard = DefaultCardDef & { folderIds?: string[] };

/**
 * `insertCompletedCards` for the getting-started set: each card finished as
 * processed (a link without its files is processed instead), a transcript
 * stored with its card. Answers the IDs of the document cards to read.
 */
const insertCompletedCards = (
  ctx: WriteContext,
  defs: OnboardingCard[]
): string[] => {
  ensureCardUsageShards(ctx, ctx.account.hasPremium);
  const processingStatus = completedProcessingStatus(ctx.now);
  const documents: string[] = [];
  for (const [i, def] of defs.entries()) {
    const timestamp = def.createdAt ?? ctx.now + i * 1000;
    const { colorHexes, colorHues } = buildColorFacets(def.colors);
    const { aiTranscript } = def;
    const card = withoutUndefined({
      userId: ctx.teakUserId,
      type: def.type,
      content: def.content,
      url: def.url,
      ...(def.sourceUrl
        ? { sourceUrl: def.sourceUrl, sourceTitle: def.sourceTitle }
        : {}),
      tags: def.tags,
      notes: def.notes,
      colors: def.colors,
      colorHexes,
      colorHues,
      aiTags: def.aiTags,
      aiSummary: def.aiSummary,
      fileKey: def.fileKey,
      fileMetadata: def.fileMetadata,
      thumbnailKey: def.thumbnailKey,
      scrubKey: def.scrubKey,
      isFavorited: def.isFavorited,
      ...(def.folderIds?.length ? { folderIds: def.folderIds } : {}),
      metadata: def.metadata,
      metadataTitle: def.metadataTitle,
      metadataDescription: def.metadataDescription,
      onboarding: def.onboarding,
      ...(def.runProcessing
        ? {
            processingStatus: buildInitialProcessingStatus({
              now: ctx.now,
              cardType: def.type,
              classificationStatus: stageCompleted(ctx.now, 1),
            }),
            ...(def.type === "link" && { metadataStatus: "pending" as const }),
          }
        : { metadataStatus: "completed" as const, processingStatus }),
      createdAt: timestamp,
      savedAt: timestamp,
      updatedAt: timestamp,
    }) as unknown as NewCard;
    const cardId = insertCard(ctx, card, {
      finish: aiTranscript
        ? (inserted) => storeCardTranscript(ctx, inserted, aiTranscript)
        : undefined,
    });
    if (def.type === "document" && def.fileKey && !def.runProcessing) {
      documents.push(cardId);
    }
    if (def.runProcessing) {
      queueCardProcessing(ctx, cardId);
    }
  }
  return documents;
};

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

/** `claimVaultSetup`: whether the setup was still waiting for its cards. */
const claimVaultSetup = (ctx: WriteContext): boolean => {
  const rows = ctx.docs.decode<Doc<"vaultSetups">>(
    vaultSetups,
    ctx.docs.select(vaultSetups).limit(10).values()
  );
  for (const row of rows) {
    ctx.docs.delete(vaultSetups, row._id);
  }
  return rows.length > 0;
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
  if (!claimVaultSetup(ctx) || hasOnboardingCards(ctx)) {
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
  const defs: OnboardingCard[] = [];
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
  return { count: defs.length, documents: insertCompletedCards(ctx, defs) };
};

/**
 * `extractDocumentText` for one card: the Core Worker reads the stored
 * file's text, which is stored beside it and made the card's search text.
 */
const extractDocumentText = async (bg: BackgroundContext, cardId: string) => {
  const card = await bg.write((ctx) => ctx.docs.get<CardDoc>(cards, cardId));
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
  try {
    const extracted = await extractDocumentFileText(
      (params) => callCoreOp(bg.env, { op: "inspect", params: { ...params } }),
      card.fileKey,
      format,
      card
    );
    // `storeDocumentText`.
    const text = extracted.text.trim();
    if (!text) {
      return;
    }
    const key = documentTextObjectKey(
      filesCardKeyPrefix(
        parseFilesKeyPrefix(bg.env.R2_KEY_PREFIX),
        card.userId
      ),
      card._id,
      await sha256Hex(text)
    );
    if (card.documentTextKey !== key) {
      await putObject(bg.env, {
        body: new TextEncoder().encode(text),
        contentType: "text/plain; charset=utf-8",
        key,
        signal: AbortSignal.timeout(30_000),
      });
    }
    await bg.write((ctx) =>
      saveDocumentText(ctx, {
        cardId: card._id,
        key,
        text: searchPrefix(text),
        charCount: codePointLength(text),
        truncated: isExtractedTextTruncated(text, extracted.pageCount),
      })
    );
  } catch (error) {
    console.warn("[extractDocumentText] extraction failed", {
      cardId,
      message: errorMessage(error),
    });
  }
};

const paramsSchema = z.object({ createdAt: z.number() });

/** `addOnboardingCards`, when the vault's outbox row comes due. */
export const addOnboardingCards = async (
  bg: BackgroundContext,
  row: Pick<DispatchRow, "params">
): Promise<void> => {
  const { createdAt } = paramsSchema.parse(row.params);
  const stored = isCoreConfigured(bg.env) ? await storeOnboardingFiles(bg) : [];
  const storedKeys = stored.flatMap(
    (entry) => Object.values(entry.keys) as string[]
  );
  let added: { count: number; documents: string[] };
  try {
    added = await bg.write((ctx) =>
      insertOnboardingCards(ctx, { createdAt, stored })
    );
    if (added.count === 0) {
      await deleteObjects(bg, storedKeys);
    }
  } catch (error) {
    console.error("[onboarding] Adding the getting-started cards failed", {
      error: errorMessage(error),
    });
    await deleteObjects(bg, storedKeys);
    try {
      added = await bg.write((ctx) =>
        insertOnboardingCards(ctx, { createdAt, stored: [] })
      );
    } catch (fallbackError) {
      console.error("[onboarding] The fallback cards failed too", {
        error: errorMessage(fallbackError),
      });
      return;
    }
  }
  for (const cardId of added.documents) {
    await extractDocumentText(bg, cardId);
  }
};

registerDispatchKind("addOnboardingCards", {
  delivery: "call",
  run: addOnboardingCards,
});
