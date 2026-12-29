/**
 * Every value from `packages/shared` that the Apple and Android apps
 * read. Both apps generate their constants from this one manifest, so a value
 * either app uses reaches both:
 *   bun --no-env-file run apps/apple/scripts/shared-constants.ts --write
 *   bun --no-env-file run apps/android/scripts/shared-constants.ts --write
 */
import {
  BULK_CARD_ACTIONS,
  MAX_BULK_CARD_IDS,
} from "@teak/shared/cards/bulkCardActions";
import {
  CARD_LINK_PATTERN,
  CARD_LINK_TITLE_MAX_LENGTH,
  MAX_CARD_LINKS,
} from "@teak/shared/cards/cardLinks";
import { appLists } from "@teak/shared/service/clientLists";
import {
  CARD_ERROR_MESSAGES,
  COLOR_HUE_BUCKETS,
  COLOR_HUE_LABELS,
  type ColorHueBucket,
  cardTypes,
  FREE_TIER_LIMIT,
  MAX_FILES_PER_UPLOAD,
  MULTIPART_UPLOAD_THRESHOLD,
  SIGNUPS_PAUSED_MESSAGE,
  VISUAL_STYLE_LABELS,
  VISUAL_STYLE_TAXONOMY,
} from "@teak/shared/constants";
import {
  MAX_FILE_NAME_LENGTH,
  MAX_FILE_SIZE,
} from "@teak/shared/files/fileFormats";
import { FOLDER_ERROR_MESSAGES } from "@teak/shared/cards/folders";
import { ACTIONABLE_LINK_CATEGORIES } from "@teak/shared/cards/linkCategories";
import { MARKDOWN_CONTENT_MAX_BYTES } from "@teak/shared/text/markdown";
import { MAX_PINNED_CARDS } from "@teak/shared/cards/pins";
import { SEARCH_TOKEN_TRIM_CHARACTERS } from "@teak/shared/search/constants";
import { SEARCH_QUALIFIER_KEYS } from "@teak/shared/search/qualifiers";
import {
  SEARCH_EXCLUDE_HINTS,
  SEARCH_IS_OPTIONS,
  SEARCH_OR_HINT,
  SEARCH_QUALIFIER_HINTS,
  SEARCH_SUGGESTION_GROUP_MESSAGE_KEYS,
} from "@teak/shared/search/suggestionHints";
import {
  HIDDEN_TAG_KEYS,
  MAX_BULK_TAGS,
  MAX_TAG_KEY_LENGTH,
  MAX_TAG_NAME_LENGTH,
  TAG_ERROR_MESSAGES,
} from "@teak/shared/cards/tags";
import {
  LOCALE_NAMES,
  SUPPORTED_LOCALES,
} from "../../packages/shared/i18n/locales";
import { VECTOR_QUERY_MAX_CHARS } from "../../packages/shared/files/embeddings";

export const COLOR_HUE_SWATCHES: Record<ColorHueBucket, string> = {
  red: "#EF4444",
  orange: "#F97316",
  yellow: "#EAB308",
  green: "#22C55E",
  teal: "#14B8A6",
  cyan: "#06B6D4",
  blue: "#3B82F6",
  purple: "#A855F7",
  pink: "#EC4899",
  brown: "#92400E",
  neutral: "#737373",
};

const lists = appLists();

export const buildNativeConstants = () => ({
  cardTypes: [...cardTypes],
  cardTypeLabels: lists.cardTypeLabels,
  cardTypeAliases: lists.cardTypeAliases,
  limits: {
    freeTierCards: FREE_TIER_LIMIT,
    maxFileSize: MAX_FILE_SIZE,
    multipartUploadThreshold: MULTIPART_UPLOAD_THRESHOLD,
    maxFilesPerUpload: MAX_FILES_PER_UPLOAD,
    maxFileNameLength: MAX_FILE_NAME_LENGTH,
    markdownContentMaxBytes: MARKDOWN_CONTENT_MAX_BYTES,
    maxTagNameLength: MAX_TAG_NAME_LENGTH,
    maxTagKeyLength: MAX_TAG_KEY_LENGTH,
    maxBulkCardIds: MAX_BULK_CARD_IDS,
    maxBulkTags: MAX_BULK_TAGS,
    cardLinkTitleMaxLength: CARD_LINK_TITLE_MAX_LENGTH,
    maxCardLinks: MAX_CARD_LINKS,
    maxPinnedCards: MAX_PINNED_CARDS,
    semanticQueryMaxChars: VECTOR_QUERY_MAX_CHARS,
  },
  messages: {
    signupsPaused: SIGNUPS_PAUSED_MESSAGE,
  },
  cardErrorMessages: CARD_ERROR_MESSAGES,
  tagErrorMessages: TAG_ERROR_MESSAGES,
  folderErrorMessages: FOLDER_ERROR_MESSAGES,
  hiddenTagKeys: [...HIDDEN_TAG_KEYS],
  linkCategoryDoneVerbs: lists.linkCategoryDoneVerbs,
  actionableLinkCategories: [...ACTIONABLE_LINK_CATEGORIES].sort(),
  bulkCardActions: [...BULK_CARD_ACTIONS],
  visualStyles: [...VISUAL_STYLE_TAXONOMY],
  visualStyleLabels: VISUAL_STYLE_LABELS,
  visualStyleAliases: lists.visualStyleAliases,
  colorHues: [...COLOR_HUE_BUCKETS],
  colorHueLabels: COLOR_HUE_LABELS,
  colorHueAliases: lists.colorHueAliases,
  colorHueSwatches: COLOR_HUE_SWATCHES,
  genericMimeTypes: lists.genericMimeTypes,
  cardLinkTokenPattern: CARD_LINK_PATTERN.source,
  searchQualifierKeys: [...SEARCH_QUALIFIER_KEYS],
  searchIsWords: lists.searchIsWords,
  searchTokenTrimCharacters: SEARCH_TOKEN_TRIM_CHARACTERS,
  searchSuggestionHints: {
    qualifiers: SEARCH_QUALIFIER_HINTS,
    exclude: SEARCH_EXCLUDE_HINTS,
    or: SEARCH_OR_HINT,
    isOptions: SEARCH_IS_OPTIONS,
    groups: SEARCH_SUGGESTION_GROUP_MESSAGE_KEYS,
  },
  locales: SUPPORTED_LOCALES.map((id) => ({
    id,
    name: LOCALE_NAMES[id].native,
  })),
  fileFormats: lists.fileFormats,
});

export type NativeConstants = ReturnType<typeof buildNativeConstants>;
