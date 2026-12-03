import type { CardType } from "@teak/convex/shared/constants";
import {
  explainInvalidSmartFolderQuery,
  FOLDER_ERROR_MESSAGES,
  folderNameKey,
} from "@teak/convex/shared/folders";
import { resolveQuickSearchCommand } from "@teak/convex/shared/search/constants";
import {
  expressionFolderNames,
  expressionRevealTags,
  matchesExpression,
} from "@teak/convex/shared/search/expression";
import {
  matchesDoneState,
  matchesImageText,
  matchesPriceBounds,
  matchesSearchPhrases,
  type ParsedSearchQuery,
  parseSearchQuery,
  searchExpressionQualifiers,
} from "@teak/convex/shared/search/qualifiers";
import { buildCardSearchText } from "@teak/convex/shared/search/searchText";
import { tokenizeSearchInput } from "@teak/convex/shared/search/tokenization";
import {
  isCardHidden,
  isHiddenTagList,
  tagKey,
} from "@teak/convex/shared/tags";
import { cardUrlHost } from "@teak/convex/shared/utils/urlHost";
import { getDocumentSize, type Value } from "convex/values";
import { asc, desc, eq, isNull } from "drizzle-orm";
import { cards, folders } from "../../vault/schema";
import { ReadError } from "../appApi";
import type { CardDoc } from "../cards/finish";
import type { ReadContext } from "../context";
import { documentsFrom } from "../documents";
import type { FolderDoc } from "./folders";

// `folders:previewFolderRule`: how many of the newest cards an auto-file
// search matches, as `folder/rules.ts` counts them with the rule's own
// matcher. The matcher is the part of `search/searchPlanner.ts`'s
// `resolveSearch` and `matchesCardSearch` a rule uses (no view filters, no
// trash), ported here.

type VaultReader = Pick<ReadContext, "vault">;

/** `FOLDER_RULE_PREVIEW_LIMIT`. */
const PREVIEW_LIMIT = 500;
/** `FOLDER_RULE_PREVIEW_BYTES`: the page's `maximumBytesRead`. */
const PREVIEW_BYTES = 4 * 1024 * 1024;
/** How many cards the preview decodes at a time. */
const PREVIEW_READ_BATCH = 50;

const invalidInput = (message: string) =>
  new ReadError({ code: "INVALID_INPUT", message });

/** The first live folder with this name key (`by_userId_and_nameKey`). */
const folderNamed = (
  ctx: VaultReader,
  nameKey: string
): FolderDoc | undefined =>
  documentsFrom<FolderDoc>(
    folders,
    ctx.vault
      .select()
      .from(folders)
      .where(eq(folders.nameKey, nameKey))
      .orderBy(asc(folders.creationTime), asc(folders.id))
      .values()
  ).find((folder) => folder.deletingAt === undefined);

/** `normalizeSmartFolderQuery`. */
export const normalizeSmartFolderQuery = (
  ctx: VaultReader,
  query: string
): string => {
  const parsed = parseSearchQuery(query);
  const command =
    parsed.qualifiers.length === 0 &&
    parsed.phrases.length === 0 &&
    parsed.terms.length === 1 &&
    !parsed.expression
      ? resolveQuickSearchCommand(parsed.terms[0] ?? "")
      : null;
  if (command === "favorites") {
    return "is:fav";
  }
  if (command === "archive") {
    return "is:archived";
  }
  if (command === "trash") {
    throw invalidInput(FOLDER_ERROR_MESSAGES.SMART_FOLDER_TRASH);
  }
  const invalid = explainInvalidSmartFolderQuery(parsed.canonical);
  if (invalid) {
    throw invalidInput(invalid);
  }
  for (const qualifier of [
    ...parsed.qualifiers,
    ...searchExpressionQualifiers(parsed.expression),
  ]) {
    if (qualifier.key !== "folder") {
      continue;
    }
    const named = folderNamed(ctx, folderNameKey(qualifier.value));
    if (!named) {
      throw invalidInput(`No folder named ${qualifier.value}`);
    }
    if (named.kind === "smart") {
      throw invalidInput(FOLDER_ERROR_MESSAGES.SMART_FOLDER_IN_QUERY);
    }
  }
  return parsed.canonical;
};

/** `normalizeAutoFileQuery`. */
export const normalizeAutoFileQuery = (
  ctx: VaultReader,
  raw: string
): string => {
  if (!raw.trim()) {
    throw invalidInput(FOLDER_ERROR_MESSAGES.EMPTY_RULE_QUERY);
  }
  const parsed = parseSearchQuery(raw);
  if (
    parsed.similarity ||
    parsed.qualifiers.some((q) => q.key === "like" || q.key === "mood")
  ) {
    throw invalidInput(FOLDER_ERROR_MESSAGES.RULE_QUERY_SIMILARITY);
  }
  return normalizeSmartFolderQuery(ctx, raw);
};

/** `narrowTypesForQuery` with no view types. */
const narrowTypes = (
  parsed: ParsedSearchQuery
): CardType[] | null | undefined => {
  let narrowed: CardType[] | undefined =
    parsed.types.length > 0 ? [...parsed.types] : undefined;
  if (parsed.done && parsed.todo) {
    return null;
  }
  if (parsed.prices.length > 0 || parsed.done || parsed.todo) {
    if (narrowed && !narrowed.includes("link")) {
      return null;
    }
    narrowed = ["link"];
  }
  if (parsed.similarity?.kind === "mood") {
    narrowed = narrowed
      ? narrowed.filter((type) => type === "image")
      : ["image"];
    if (narrowed.length === 0) {
      return null;
    }
  }
  return narrowed;
};

/** `resolveFolderNames`: each name's manual folder, or null if one is missing. */
const resolveFolderNames = (
  ctx: VaultReader,
  nameKeys: readonly string[]
): string[] | null => {
  const ids: string[] = [];
  for (const nameKey of nameKeys) {
    const folder = folderNamed(ctx, nameKey);
    if (!folder || folder.kind === "smart") {
      return null;
    }
    ids.push(folder._id);
  }
  return ids;
};

const cardHasTag = (card: CardDoc, key: string) =>
  [...(card.tags ?? []), ...(card.aiTags ?? [])].some(
    (cardTag) => tagKey(cardTag) === key
  );

export type RuleMatcher = (card: CardDoc, text: string) => boolean;

/**
 * `buildRuleMatcher`: `resolveSearch` with `{ archived: "include" }` and
 * `matchesCardSearch`, or null when the search matches nothing.
 */
export const buildRuleMatcher = (
  ctx: Pick<ReadContext, "teakUserId" | "vault">,
  autoFileQuery: string
): RuleMatcher | null => {
  const parsed = parseSearchQuery(autoFileQuery);
  if (parsed.similarity) {
    return null;
  }
  const types = narrowTypes(parsed);
  if (types === null) {
    return null;
  }
  const folderIds: string[] = [];
  const named = resolveFolderNames(ctx, parsed.folders);
  if (!named) {
    return null;
  }
  for (const folderId of named) {
    if (!folderIds.includes(folderId)) {
      folderIds.push(folderId);
    }
  }
  const { expression, phrases, prices, ocrTexts, sites } = parsed;
  const expressionFolders = new Map<string, string | null>();
  for (const name of expressionFolderNames(expression)) {
    expressionFolders.set(name, resolveFolderNames(ctx, [name])?.[0] ?? null);
  }
  const tags = Array.from(new Set(["", ...parsed.tags].map(tagKey))).filter(
    Boolean
  );
  const revealedByTags = isHiddenTagList(tags);
  const revealTags = revealedByTags ? [] : expressionRevealTags(expression);
  const favoritesOnly = parsed.favorite;
  const words = tokenizeSearchInput(parsed.terms.join(" ")).map((word) =>
    word.toLowerCase()
  );

  // `matchesCardSearch`, with the card's own text.
  const matchesCard = (card: CardDoc, text: string): boolean => {
    const hidden = isCardHidden(card);
    if (
      hidden &&
      !(revealedByTags || revealTags.some((tag) => cardHasTag(card, tag)))
    ) {
      return false;
    }
    if (types && !types.includes(card.type)) {
      return false;
    }
    if (favoritesOnly && card.isFavorited !== true) {
      return false;
    }
    const cardFolders: readonly string[] = card.folderIds ?? [];
    if (!folderIds.every((folderId) => cardFolders.includes(folderId))) {
      return false;
    }
    if (!tags.every((tag) => cardHasTag(card, tag))) {
      return false;
    }
    if (sites.length > 0) {
      const host = cardUrlHost(card);
      if (!(host && sites.includes(host))) {
        return false;
      }
    }
    if (
      !(
        matchesPriceBounds(
          card.metadata?.linkCategory?.price?.amount,
          prices
        ) &&
        matchesImageText(card.aiOcrText, ocrTexts) &&
        matchesDoneState(card, parsed)
      )
    ) {
      return false;
    }
    if (parsed.pinned && card.pinPosition === undefined) {
      return false;
    }
    if (!(expression || phrases.length > 0)) {
      return true;
    }
    if (!matchesSearchPhrases(text, phrases)) {
      return false;
    }
    return (
      !expression ||
      matchesExpression(
        expression,
        card,
        text,
        {
          folder: (name) => {
            const folderId = expressionFolders.get(name);
            return Boolean(folderId && cardFolders.includes(folderId));
          },
          hasTag: (tag) => cardHasTag(card, tagKey(tag)),
          host: cardUrlHost(card),
        },
        hidden && !revealedByTags
      )
    );
  };

  const matchesWords = (searchableText: string) => {
    const text = searchableText.toLowerCase();
    return (
      words.every((word) => text.includes(word)) &&
      matchesSearchPhrases(text, phrases)
    );
  };

  return (card, text) =>
    card.isDeleted !== true &&
    (!parsed.archived || card.isArchived === true) &&
    card.userId === ctx.teakUserId &&
    matchesCard(card, text) &&
    matchesWords(text);
};

/**
 * The newest cards not in Trash, as the preview's page reads them: up to
 * `PREVIEW_LIMIT`, and no more once `PREVIEW_BYTES` are read. Convex counts
 * each document's size as it reads it and ends the page after the one that
 * reaches the budget, so a library of large cards previews fewer of them.
 * `capped` says the page stopped before the end of the cards.
 */
const newestCards = (
  ctx: VaultReader
): { capped: boolean; page: CardDoc[] } => {
  const page: CardDoc[] = [];
  let bytes = 0;
  // A batch at a time, so the budget ends the read, as `maximumBytesRead`
  // ends Convex's.
  while (page.length < PREVIEW_LIMIT) {
    const want = Math.min(PREVIEW_READ_BATCH, PREVIEW_LIMIT - page.length);
    const batch = documentsFrom<CardDoc>(
      cards,
      ctx.vault
        .select()
        .from(cards)
        .where(isNull(cards.isDeleted))
        .orderBy(desc(cards.savedAt), desc(cards.creationTime), desc(cards.id))
        .limit(want)
        .offset(page.length)
        .values()
    );
    for (const card of batch) {
      page.push(card);
      bytes += getDocumentSize(card as unknown as Record<string, Value>);
      if (bytes >= PREVIEW_BYTES) {
        return { capped: true, page };
      }
    }
    if (batch.length < want) {
      return { capped: false, page };
    }
  }
  // A full page may have more after it, as Convex's paginate answers.
  return { capped: true, page };
};

export type RulePreview =
  | { capped: boolean; matches: number }
  | { error: string };

/** `previewFolderRule`, for a signed-in caller. */
export const previewFolderRule = (
  ctx: Pick<ReadContext, "teakUserId" | "vault">,
  query: string
): RulePreview => {
  let canonical: string;
  try {
    canonical = normalizeAutoFileQuery(ctx, query);
  } catch (error) {
    const data = error instanceof ReadError ? error.data : undefined;
    const message =
      data && typeof data === "object" && !Array.isArray(data)
        ? (data as { message?: unknown }).message
        : undefined;
    if (typeof message === "string") {
      return { error: message };
    }
    throw error;
  }
  const matches = buildRuleMatcher(ctx, canonical);
  const { capped, page } = newestCards(ctx);
  let count = 0;
  for (const card of page) {
    if (matches?.(card, buildCardSearchText(card))) {
      count += 1;
    }
  }
  return { matches: count, capped };
};
