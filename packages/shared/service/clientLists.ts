import {
  CARD_TYPE_LABELS,
  COLOR_HUE_ALIAS_MAP,
  VISUAL_STYLE_ALIAS_MAP,
} from "../constants";
import { FILE_FORMATS, GENERIC_MIME_TYPES } from "../files/fileFormats";
import { LINK_CATEGORY_DONE_VERB } from "../cards/linkCategories";
import { PAGE_PATTERNS } from "./pagePatterns";
import { CARD_TYPE_ALIASES, SEARCH_IS_WORDS } from "../search/qualifiers";

const sortedRecord = <T>(record: Record<string, T>): Record<string, T> =>
  Object.fromEntries(
    Object.entries(record).sort(([a], [b]) => a.localeCompare(b))
  );

/**
 * The lists the Apple and Android apps read from the backend. Each app also
 * ships the same keys in its generated constants
 * (`scripts/repo/native-constants.ts`), for a first start or no connection.
 */
export const appLists = () => ({
  cardTypeLabels: CARD_TYPE_LABELS,
  cardTypeAliases: sortedRecord(CARD_TYPE_ALIASES),
  linkCategoryDoneVerbs: sortedRecord(LINK_CATEGORY_DONE_VERB),
  visualStyleAliases: sortedRecord(VISUAL_STYLE_ALIAS_MAP),
  colorHueAliases: sortedRecord(COLOR_HUE_ALIAS_MAP),
  searchIsWords: SEARCH_IS_WORDS,
  genericMimeTypes: [...GENERIC_MIME_TYPES].sort(),
  fileFormats: FILE_FORMATS.map((format) => ({
    id: format.id,
    cardType: format.cardType,
    extension: format.extension,
    kind: format.kind,
    language: "language" in format ? format.language : undefined,
    mimeType: format.mimeType,
    mimeTypes: [...format.mimeTypes],
    preview: format.preview,
    suffixes: [...format.suffixes],
    fileNames:
      "fileNames" in format && format.fileNames
        ? [...format.fileNames]
        : undefined,
  })),
});

export const clientLists = () => ({
  ...appLists(),
  pagePatterns: PAGE_PATTERNS,
});
