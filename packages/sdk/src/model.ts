import {
  type CARD_CONTENT_KINDS,
  type ArchivedFilter as ContractArchivedFilter,
  type BulkCardOperation as ContractBulkCardOperation,
  type SearchMode as ContractSearchMode,
  PUBLIC_API_CARD_SORTS,
  PUBLIC_API_DEFAULT_LIMIT,
  PUBLIC_API_MAX_LIMIT,
} from "@teak/api/contract";
import { type CardType, cardTypes } from "@teak/shared/constants";
import type { FileKind, FilePreviewFacts } from "@teak/shared/files/fileKinds";
import type { FOLDER_COLORS } from "@teak/shared/cards/folders";

export const CARD_TYPES = cardTypes;
/** @deprecated Read `CARD_LIST_PARAMS.sort.values`; this stays for older callers. */
export const CARD_SORTS = PUBLIC_API_CARD_SORTS;
export type CardSort = (typeof CARD_SORTS)[number];
/**
 * How a search finds cards: `hybrid` (the API's default) matches words and
 * meaning, `keyword` words only, `semantic` meaning only.
 */
export type SearchMode = ContractSearchMode;
export type FetchLike = typeof fetch;
export interface TokenProvider {
  getAccessToken: () => Promise<string | null> | string | null;
  onUnauthorized?: (
    rejectedToken: string
  ) => Promise<string | null> | string | null;
}

/** A link's saved copy of its page. The HTML itself stays in Teak. */
export interface CardArchive {
  bytes: number;
  capturedAt: number;
  kind: "full" | "text_only";
}

/** A link's article, from its saved copy; read it with `cards.content(id, { kind: "article" })`. */
export interface CardArticle {
  byline?: string | null;
  /** When the article was read from the page. */
  extractedAt?: number;
  /** Signed links to its images; only on single-card responses. */
  imageUrls?: string[];
  /** This version of the article, as an anchored highlight's `articleKey` names it. */
  key?: string;
  lang?: string | null;
  readingMinutes: number;
  /** A signed link to its text; only on single-card responses. */
  textUrl?: string;
  title?: string | null;
  /** True when the article was longer than Teak keeps. */
  truncated?: boolean;
  wordCount: number;
}

/** What an image's camera recorded; each field only when it did. */
export interface ImageExif {
  /** Seconds. */
  exposureTime?: number;
  fNumber?: number;
  /** Millimeters. */
  focalLength?: number;
  iso?: number;
  latitude?: number;
  longitude?: number;
  make?: string;
  model?: string;
  /** The camera's clock as Unix ms, read as if it were UTC. */
  takenAtClock?: number;
  /** Minutes east of UTC the camera recorded. */
  takenAtOffset?: number;
}

export interface Card {
  aiSummary: string | null;
  aiTags: string[];
  aiTranscript: string | null;
  appUrl: string;
  /**
   * A link's saved copy of its page: `full`, or `text_only` when the page
   * was too large; null until it is saved and for other cards. Servers that
   * predate saved copies leave it out.
   */
  archive?: CardArchive | null;
  /** When the card was archived, or null. */
  archivedAt: number | null;
  /** A link's article; null when it has none or it isn't ready. */
  article?: CardArticle | null;
  /**
   * The width over height of the image the card shows, or null when it
   * isn't known. Servers that predate it leave it out.
   */
  aspectRatio?: number | null;
  /** Bar heights 0-100: 45 for a grid card, 200 for a player. */
  audioWaveform: { detail: number[]; grid: number[] } | null;
  /** Your cards that link to this one, most recently updated first. */
  backlinks?: CardLinkRef[];
  backlinksTruncated?: boolean;
  /** The card's colors as `#rrggbb`, as the `hex` filter matches them. */
  colorHexes?: string[];
  /** The color families the card's colors fall in (the `hue` filter). */
  colorHues?: string[];
  colors: { hex: string; name?: string }[];
  compactUrl: string | null;
  /**
   * When the link was marked read, watched, bought or done, or null.
   * Servers that predate done states leave it out.
   */
  completedAt?: number | null;
  content: string;
  createdAt: number;
  detailUrl: string | null;
  /**
   * An audio or video file's length in seconds, or null. Servers that
   * predate it leave it out.
   */
  fileDuration?: number | null;
  fileExtension: string | null;
  /**
   * An image or video file's height in pixels, or null. Servers that
   * predate it leave it out.
   */
  fileHeight?: number | null;
  fileKind: FileKind | null;
  fileLanguage: string | null;
  fileName: string | null;
  filePreview: FilePreviewFacts | null;
  fileSize: number | null;
  /** Characters of text Teak read from the card's file, or null. */
  fileTextLength?: number | null;
  fileUrl: string | null;
  /** An image or video file's width in pixels, or null. */
  fileWidth?: number | null;
  /** Ids of the folders the card is in. */
  folderIds: string[];
  /**
   * When the link's page was found gone from the web, or null. Servers that
   * predate the check leave it out.
   */
  goneAt?: number | null;
  /** True when Teak read text from the card's file, such as a PDF's pages. */
  hasFileText?: boolean;
  /** True when Teak read text in the card's image (`text:` matches it). */
  hasOcrText?: boolean;
  /** True when the card has a transcript (`aiTranscript`). */
  hasTranscript?: boolean;
  /**
   * Passages highlighted in a link's article; 0 for other cards. Servers
   * that predate highlights leave it out.
   */
  highlightCount?: number;
  id: string;
  /**
   * What an image's camera recorded, or null. Only on single-card
   * responses; servers that predate it leave it out.
   */
  imageExif?: ImageExif | null;
  /** Archived cards are hidden from the library but still count. */
  isArchived: boolean;
  isDeleted: boolean;
  isFavorited: boolean;
  /**
   * Tagged `secret` or `hidden`: left out of lists and searches unless the
   * search names one of those tags (`#secret`). Servers that
   * predate hidden cards leave it out.
   */
  isHidden?: boolean;
  /**
   * Pinned to the top of the library. Servers that predate pinning leave
   * it out.
   */
  isPinned?: boolean;
  /**
   * True while Teak is still working on the card, so reading it again can
   * bring something new. Servers that predate it leave it out.
   */
  isProcessing?: boolean;
  linkAuthor: string | null;
  /**
   * What a link is (`article`, `movie`, `product`…), or null. A plain
   * string: new categories are added over time.
   */
  linkCategory?: string | null;
  linkFacts: { label: string; value: string }[];
  /** The link's favicon, or null. Servers that predate it leave it out. */
  linkFaviconUrl?: string | null;
  /** A PDF the link's page offers, such as a paper's full text, or null. */
  linkPdfUrl?: string | null;
  /** The page's own description, or null. */
  linkPreviewDescription?: string | null;
  /** The size of the image `linkPreviewImageUrl` shows, or null. */
  linkPreviewImageSize?: { height: number; width: number } | null;
  linkPreviewImageUrl: string | null;
  linkPreviewMedia: {
    type: "image" | "video";
    url: string;
    contentType?: string;
    width?: number;
    height?: number;
    posterUrl?: string;
    posterContentType?: string;
    posterWidth?: number;
    posterHeight?: number;
  }[];
  /**
   * Whether Teak could read the link's page (`success` or `error`), or null
   * before it tried.
   */
  linkPreviewStatus?: string | null;
  /** The page's own title, or null. */
  linkPreviewTitle?: string | null;
  /**
   * A product link's price: `amount` in the page's currency, `currency` an
   * ISO 4217 code or null. Null for cards without a price.
   */
  linkPrice: { amount: number; currency: string | null } | null;
  linkPublishedAt: string | null;
  linkPublisher: string | null;
  linkSiteName: string | null;
  /**
   * Cards this card links to with `[[Title|teak:<id>]]`, in order. Only on
   * single-card responses (`cards.get`, update, favorite, done, create).
   */
  links?: CardLinkRef[];
  linksTruncated?: boolean;
  metadataDescription: string | null;
  metadataStatus: string | null;
  metadataTitle: string | null;
  /**
   * True when someone typed `metadataTitle`. Servers that predate it leave
   * it out.
   */
  metadataTitleEdited?: boolean;
  mimeType: string | null;
  notes: string | null;
  placeholderUrl: string | null;
  /**
   * The start of the card's text, up to 280 characters, or null. Servers
   * that predate it leave it out.
   */
  previewText?: string | null;
  processingStatus: Record<string, unknown> | null;
  /**
   * When the card was last saved: `createdAt`, or later when the same link
   * was saved again. Lists order by it. Servers that predate it leave it out.
   */
  savedAt?: number;
  /** True when the screenshot shows next to nothing, such as a blank page. */
  screenshotLowDetail?: boolean;
  /** The size of the link's screenshot, or null. */
  screenshotSize?: { height: number; width: number } | null;
  screenshotUrl: string | null;
  /**
   * The title of the page in `sourceUrl`. Servers that predate sources
   * leave it out.
   */
  sourceTitle?: string | null;
  /**
   * The page the card was saved from, such as the page a quote was selected
   * on. Servers that predate sources leave it out.
   */
  sourceUrl?: string | null;
  tags: string[];
  /** True when linkPreviewImageUrl is an image chosen for the link. */
  thumbnailOverridden: boolean;
  thumbnailUrl: string | null;
  /**
   * The title Teak shows: yours, the page's, the file name, the site, then
   * the first line of text. Servers that predate it leave it out.
   */
  title?: string;
  type: CardType | string;
  updatedAt: number;
  url: string | null;
  /** Hover preview strip, `frames * frameWidth` wide; the URL expires. */
  videoScrub: {
    frameHeight: number;
    frameWidth: number;
    frames: number;
    url: string;
  } | null;
  /** The styles Teak saw in an image, as the `style` filter names them. */
  visualStyles?: string[];
}
/** A linked card; `missing` when it's in Trash, deleted or not yours. */
export interface CardLinkRef {
  id: string;
  missing: boolean;
  title: string | null;
  type: CardType | string | null;
}
export interface CardLinks {
  backlinks: CardLinkRef[];
  backlinksTruncated: boolean;
  links: CardLinkRef[];
  linksTruncated: boolean;
}
export type CardListItem = Partial<Card> &
  Pick<
    Card,
    | "aiTags"
    | "appUrl"
    | "createdAt"
    | "id"
    | "isFavorited"
    | "tags"
    | "type"
    | "updatedAt"
  > & {
    /**
     * On a keyword search's card, the highlight that holds one of the
     * search's words: an excerpt around it and the word's offsets in the
     * excerpt. Left out when no highlight matched, and by servers that
     * predate it.
     */
    highlightMatch?: {
      field: "note" | "quote";
      highlightId: string;
      matchEnd: number;
      matchStart: number;
      text: string;
    };
  };
export interface PageInfo {
  hasMore: boolean;
  nextCursor: string | null;
}
/** How Teak read a search, ready to show as filters. */
export interface SearchUnderstood {
  /** The date read from `date`, or from `query` with a `timeZone`. */
  date?: { end: number; label: string; start: number; words: string };
  /** `key` is a qualifier's name, `words` for words left out, or `any` for a group. */
  filters: { excluded?: true; key: string; query: string; value: string }[];
  phrases: string[];
  words: string[];
}
export interface CardsPage {
  /**
   * On a search's first page, when no card holds all its words: the same
   * search with its spelling corrected, if that finds cards.
   */
  didYouMean?: string;
  items: CardListItem[];
  pageInfo: PageInfo;
  /** With a query and `sort: "relevance"`: whether the top results were scored. */
  relevanceRanked?: boolean;
  /** With a query: the mode that ran (`keyword` when meaning search could not). */
  searchMode?: SearchMode;
  /**
   * For similar cards: `pending` while the card is still being read, and
   * `unavailable` for a card in Trash or not found.
   */
  similarity?: "ok" | "pending" | "unavailable";
  /** With a query or `date`: how Teak read the search. */
  understood?: SearchUnderstood;
}
export interface CardChangesResponse {
  deletedIds: string[];
  items: Card[];
  pageInfo: PageInfo;
}
export interface TagSummary {
  count: number;
  name: string;
}
export interface TagList {
  items: TagSummary[];
  /**
   * The tags you put on cards last, newest first, as you typed them. Empty
   * on servers that predate it.
   */
  recent: string[];
}
export type FolderColor = (typeof FOLDER_COLORS)[number];
export interface Folder {
  /**
   * Cards in a manual folder that are not archived or in Trash; null for a
   * smart folder, whose cards are found when listed.
   */
  cardCount: number | null;
  color: FolderColor | null;
  createdAt: number;
  id: string;
  /** Manual folders hold the cards put in them; smart ones save a search. */
  kind: "manual" | "smart";
  name: string;
  /** A smart folder's search; null for a manual folder. */
  query: string | null;
  /**
   * The folder's latest rule run, which saving its rules starts. Follow it
   * with `folders.getRuleRun`. Missing from servers older than folder rules.
   */
  ruleRunId?: string | null;
  /** A manual folder's rules; null for a smart folder. */
  rules?: FolderRules | null;
  updatedAt: number;
}
export interface FolderRules {
  /**
   * A search that files matching cards into the folder once their AI tags
   * are written; null when the folder has none.
   */
  autoFile: { enabled: boolean; query: string } | null;
  /** Tags every card that joins the folder gets, however it joins. */
  autoTags: string[];
}
/** Rule fields a manual folder accepts on create and update. */
export interface FolderRulesInput {
  /** False pauses the auto-file search without clearing it. */
  autoFileEnabled?: boolean;
  /** A search without like: or mood:; null clears it. */
  autoFileQuery?: string | null;
  /** Up to 10 tags; an empty list clears them. */
  autoTags?: string[];
}
export type FolderRuleRunStatus =
  "running" | "done" | "undoing" | "undone" | "superseded";
/** A pass of a folder's rules over the library; it can be undone for a day. */
export interface FolderRuleRun {
  canUndo: boolean;
  /** Cards the run filed or tagged, each counted once. */
  changedCount: number;
  completedAt: number | null;
  createdAt: number;
  /** Cards the run filed into the folder. */
  filedCount: number;
  folderId: string;
  id: string;
  /** The run or its undo is still going; missing from an older server. */
  isProcessing?: boolean;
  status: FolderRuleRunStatus;
  /** Cards the run added tags to. */
  taggedCount: number;
}
export type TagOperationKind = "rename" | "merge" | "delete";
export type TagOperationStatus = "running" | "completed" | "failed";
/** A library-wide tag rename, merge or delete, finished in the background. */
export interface TagOperation {
  /** Cards rewritten so far. */
  changed: number;
  completedAt: number | null;
  createdAt: number;
  error: string | null;
  /** The tag being changed, lowercased. */
  from: string;
  id: string;
  /** The change is still going; missing from an older server. */
  isProcessing?: boolean;
  kind: TagOperationKind;
  /** Cards looked at so far. */
  processed: number;
  status: TagOperationStatus;
  /** The new name (rename) or the tag merged into (merge). */
  to: string | null;
  /** Cards carrying the tag when the change started. */
  total: number;
  updatedAt: number;
}
/** A passage highlighted in a link's article, with an optional note. */
export interface Highlight {
  /** False until the quote is found in the card's saved article. */
  anchored: boolean;
  /**
   * The saved article `start` and `end` count in; null while unanchored.
   * Servers that predate it leave it out, as they do the offsets.
   */
  articleKey?: string | null;
  cardId: string;
  createdAt: number;
  /** Where the quote ends in the article's reader text (exclusive). */
  end?: number | null;
  id: string;
  note: string | null;
  /** A few characters just before the quote. */
  prefix?: string | null;
  quote: string;
  /** `reader`, `api` or `import`; accept values this SDK doesn't know. */
  source: string;
  /** Where the quote starts in the article's reader text, in UTF-16 units. */
  start?: number | null;
  /** A few characters just after the quote. */
  suffix?: string | null;
  updatedAt: number;
}

/** A highlight just made, and whether it merged with ones it overlapped. */
export interface CreatedHighlight extends Highlight {
  /** Servers that predate it leave it out. */
  merged?: boolean;
}

export interface CreateHighlightInput {
  /**
   * With `start` and `end`: the article they count in, as an anchored
   * highlight's `articleKey` names it. All three highlight that exact span.
   */
  articleKey?: string;
  /** Where the quote ends (exclusive). */
  end?: number;
  note?: string;
  /** Text just before the quote, to pick one of its repeats. */
  prefix?: string;
  /** Text from the article; whitespace, curly quotes and case needn't match. */
  quote: string;
  /** Where the quote starts in the article's reader text, in UTF-16 units. */
  start?: number;
  /** Text just after the quote, to pick one of its repeats. */
  suffix?: string;
}

export interface FolderCardsResult {
  failedIds: string[];
  /** Failed cards that are already in the most folders a card can be in. */
  folderLimitIds: string[];
  updatedIds: string[];
}
export interface CreateCardInput {
  /**
   * Optional card type: `text`, `link`, `image`, `video`, `audio`,
   * `document`, `palette` or `quote`. Set it to `text` to store raw Markdown
   * exactly; omit it to keep automatic URL, quote, and palette detection.
   * @default inferred
   */
  cardType?: CardType;
  /**
   * Markdown or plain text body for the card. Prefer this for notes; use `url`
   * when saving a link.
   */
  content?: string;
  /** The `ETag` the upload `PUT` returned, for a file card. */
  fileEtag?: string;
  /** The `fileKey` from `uploads.create`, for a file card. */
  fileKey?: string;
  /** The uploaded file's name, for a file card. */
  fileName?: string;
  /** The uploaded file's size in bytes, for a file card. */
  fileSize?: number;
  /** The uploaded file's MIME type, for a file card. */
  mimeType?: string;
  /** Free-form notes attached to the card. */
  notes?: string | null;
  /**
   * The `fileKey` from `pageSnapshots.createUpload`: the page as the browser
   * showed it, which becomes a link's saved copy. Ignored when it isn't one
   * of your snapshot uploads.
   */
  pageSnapshotKey?: string;
  /**
   * A free label for what saved the card (extension, CLI, API, and so on),
   * kept in its metadata. For the page the card came from, use `sourceUrl`.
   */
  source?: string;
  /** The page's title, beside `sourceUrl`; cut to 300 characters. */
  sourceTitle?: string;
  /**
   * The page the card came from, such as the page a quote was selected on:
   * an http or https URL of at most 2,048 characters. Unlike `url`, it never
   * makes the card a link.
   */
  sourceUrl?: string;
  /** Tags to apply on create. */
  tags?: string[];
  /**
   * For a link whose card is in Trash: `report` saves nothing and answers
   * `status: "inTrash"`; `restore` brings that card back (`wasTrashed`).
   * Left out, the link makes a new card.
   */
  trashedDuplicate?: "report" | "restore";
  /**
   * URL to save as a link card. Teak may classify the type automatically when
   * `cardType` is omitted.
   */
  url?: string;
}
/** A checklist item to tick or untick, by its text. */
export interface TaskEdit {
  checked: boolean;
  /** The line it's on, from 0, to tell apart items with the same text. */
  line?: number;
  /** Its text after the checkbox, as Markdown or plain words. */
  text: string;
}
export interface UpdateCardInput {
  /** Palette cards only: hex codes to add, such as `#FF5500`. */
  addColors?: string[];
  content?: string;
  /** Replaces the card's folders; an empty list takes it out of every folder. */
  folderIds?: string[];
  isArchived?: boolean;
  metadataTitle?: string | null;
  notes?: string | null;
  /** AI tags to drop. `tags` replaces only the card's own tags. */
  removeAiTags?: string[];
  /** Palette cards only: hex codes to remove. Removes apply before `addColors`. */
  removeColors?: string[];
  tags?: string[];
  /** Text cards only: checklist items to tick or untick, in order. */
  tasks?: TaskEdit[];
  url?: string;
}
export interface Me {
  cardCount: number;
  /** Null on Pro, which has no card limit. */
  cardLimit: number | null;
  email: string;
  id: string;
  /**
   * The account's Teak language, chosen in Settings: a BCP 47 code such as
   * `en`, `de` or `pt-BR`. More may be added, so treat an unknown code as
   * English.
   */
  locale: string;
  name?: string;
  plan: "free" | "pro";
  settingsUrl: string;
}
export interface ExportJob {
  cardCount: number | null;
  completedAt: number | null;
  createdAt: number;
  downloadUrl: string | null;
  expiresAt: number | null;
  failureClass: string | null;
  filesIncluded: number | null;
  filesOmitted: number | null;
  id: string;
  processedCount: number | null;
  sizeBytes: number | null;
  stage: "snapshotting" | "archiving" | null;
  status: "pending" | "running" | "ready" | "failed" | "canceled" | "expired";
  updatedAt: number;
}
export interface LatestExport {
  canStartNew: boolean;
  job: ExportJob | null;
  nextAvailableAt: number | null;
}
export interface RequestOptions {
  /** Makes a retried create or bulk request safe to repeat. */
  idempotencyKey?: string;
  /** Cancels the request; it rejects with a TIMEOUT `TeakApiError`. */
  signal?: AbortSignal;
}
/** A file upload that finished, kept to create its card again without re-uploading. */
export interface UploadedFile {
  fileEtag?: string;
  fileKey: string;
}
/** A file to save as a card with `cards.createFromFile`. */
export interface CreateCardFromFileInput extends Omit<
  CreateCardInput,
  | "fileEtag"
  | "fileKey"
  | "fileName"
  | "fileSize"
  | "mimeType"
  | "pageSnapshotKey"
  | "url"
> {
  bytes: Blob | ArrayBuffer | ArrayBufferView;
  fileName: string;
  /** Its MIME type; read from a Blob or the file name when left out. */
  mimeType?: string;
  /** Called once the bytes are uploaded, before the card is created. */
  onUploaded?: (uploaded: UploadedFile) => unknown;
  /** An earlier attempt's finished upload: the card is created from it. */
  uploaded?: UploadedFile;
}
/** The card an upload becomes, sent before its file. */
export interface UploadCardInput extends Pick<
  CreateCardInput,
  "cardType" | "content" | "notes" | "tags"
> {
  /**
   * Your own ID for this save, at most 100 characters: trying the whole
   * upload again with it never makes a second card.
   */
  saveId?: string;
}
export interface CreateUploadInput {
  /** Teak makes this card itself once the file is in. */
  card?: UploadCardInput;
  fileName: string;
  fileSize: number;
  mimeType: string;
}
/** A link image upload: JPEG, PNG, WebP, GIF or AVIF, under 20 MB. */
export interface CreatePageSnapshotUploadInput {
  /** The gzipped page's exact size; at most 20 MiB. */
  bytes: number;
}
export interface CreateThumbnailUploadInput {
  fileSize: number;
  mimeType: string;
}
/** The card made from an uploaded file, once there is one. */
export interface UploadedCard {
  appUrl?: string;
  cardId?: string;
}
/** What `uploads.putFile` answers: the file's ETag, and its card if made. */
export interface PutFileResult extends UploadedCard {
  fileEtag?: string;
}
export interface CreateUploadResponse extends UploadedCard {
  expiresIn: number;
  fileKey: string;
  maxFileSize: number;
  method: "PUT";
  uploadUrl: string;
}
export interface CreateCardResponse {
  appUrl: string;
  card?: Card;
  cardId: string;
  /**
   * True when the link was already in Teak: no card was made, and that card
   * (`cardId`) moved to the top. Tags and notes sent with the save were not
   * applied; update the card to add them.
   */
  resaved?: true;
  /**
   * `created`, also for a re-save. `inTrash` only with
   * `trashedDuplicate: "report"`: nothing was saved and `cardId` is the card
   * in Trash.
   */
  status: "created" | "inTrash";
  /** True when the re-saved card was archived; it is back in the library. */
  wasArchived?: true;
  /** True when `trashedDuplicate: "restore"` brought the card back. */
  wasTrashed?: true;
}
export interface RefreshCardResponse {
  cardId: string;
  requestedAt: number;
  status: "queued";
}
/** An arXiv link's PDF saved as a document card (POST /v1/cards/:id/save-pdf). */
export interface SavedPdf {
  /** The document card holding the PDF. */
  cardId: string;
  /** False when an earlier save already made that card. */
  created: boolean;
}
/** The kinds of stored text a card can have. */
export type CardContentKind = (typeof CARD_CONTENT_KINDS)[number];

/** A card's full stored text (GET /v1/cards/:id/content). */
export interface CardContent {
  cardId: string;
  /** Characters in the full stored text. */
  charCount: number;
  /**
   * document: extracted from the card's file; transcript: its speech;
   * content: a text or quote card's written text; article: a link's article
   * as Markdown, with image links valid for 7 days. A kind this SDK doesn't
   * know yet comes through as a string rather than an error.
   */
  kind: CardContentKind | (string & {});
  text: string;
  /** The document is longer than Teak keeps. */
  truncated: boolean;
}
export type BulkCardsOperation = ContractBulkCardOperation;
/** One bulk item's outcome; `index` is its place in the items sent. */
export type BulkCardResult =
  | {
      cardId: string;
      index: number;
      /** A create that found the link already saved. */
      resaved?: true;
      status: "success";
      wasArchived?: true;
    }
  | { code: string; error: string; index: number; status: "error" };
export interface BulkCardsResponse {
  /** The `cardId` of every item that failed, to retry just those. */
  failedIds: string[];
  operation: BulkCardsOperation;
  results: BulkCardResult[];
  summary: { failed: number; succeeded: number; total: number };
}
/** Archived cards outside Trash: left out by default. */
export type ArchivedFilter = ContractArchivedFilter;

/** How a client reaches Teak. */
export interface TeakClientOptions {
  baseUrl?: string;
  fetch?: FetchLike;
  /**
   * How many times to send a read (or a write with an idempotency key) again
   * after a busy (429, 502, 503, 504) or unreachable service. Defaults to 2.
   */
  retries?: number;
  timeoutMs?: number;
  tokenProvider: TokenProvider;
  /**
   * Promise client only: export each call's spans as OTLP/JSON traces to
   * this URL, such as `https://teakvault.com/api/otlp/v1/traces`. Defaults
   * to the `TEAK_OTLP_URL` environment variable; unset, nothing is sent.
   * Spans keep only methods, statuses, hosts and `teak.*` names.
   */
  traceUrl?: string;
  userAgent?: string;
}

export const staticTokenProvider = (token: string): TokenProvider => ({
  getAccessToken: () => token,
});

/**
 * A page size the API takes: a whole number from 1 to its maximum.
 * @deprecated `buildCardsSearchParams` and the client clamp `limit`
 * themselves; this stays for older callers.
 */
export const normalizeLimit = (limit?: number): number => {
  if (!Number.isFinite(limit)) {
    return PUBLIC_API_DEFAULT_LIMIT;
  }
  return Math.max(
    1,
    Math.min(
      Math.trunc(limit ?? PUBLIC_API_DEFAULT_LIMIT),
      PUBLIC_API_MAX_LIMIT
    )
  );
};

/**
 * The filters `cards.list` and its siblings take: the API's card list
 * parameters (`CARD_LIST_PARAMS` in the public contract), with `q` named
 * `query`.
 */
export interface CardListInput {
  archived?: ArchivedFilter;
  createdAfter?: number;
  createdBefore?: number;
  cursor?: string;
  /**
   * When cards were saved, in English words: `last week`, `june 2024`,
   * `2024-06-05 to 2024-07-01`. Read by the calendar of `timeZone`.
   */
  date?: string;
  favorited?: boolean;
  /** Only cards in this folder id. */
  folder?: string;
  hex?: string | readonly string[];
  hue?: string | readonly string[];
  /** Comma-separated: `content`, `metadata`, `processing`. */
  include?: string;
  limit?: number;
  /** How `query` finds cards; the API defaults to `hybrid`. */
  mode?: SearchMode;
  /**
   * Only cards pinned to the top of the library. Without `query`, they come
   * back in their pinned order as one page.
   */
  pinned?: boolean;
  /**
   * Search text with qualifiers such as `tag:design`, `type:link`,
   * `is:done`, `site:github.com`, `-tag:old` and `a OR b`;
   * `SEARCH_QUERY_HELP` lists every one.
   */
  query?: string;
  /** Required with `sort: "shuffle"`: the same seed gives the same order. */
  shuffleSeed?: number;
  /** A card id: only the cards closest to it in meaning. */
  similarTo?: string;
  sort?: CardSort;
  style?: string | readonly string[];
  tag?: string;
  /**
   * Your IANA time zone, such as `Europe/Paris`, for `date`; UTC without it.
   * Without a date, it also reads one at the start or end of `query`.
   */
  timeZone?: string;
  trashed?: boolean;
  type?: CardType | string | readonly (CardType | string)[];
}

export const parseTags = (value: string | undefined): string[] | undefined =>
  value === undefined
    ? undefined
    : Array.from(
        new Set(
          value
            .split(",")
            .map((tag) => tag.trim())
            .filter(Boolean)
        )
      );
export const isCardType = (value: string): value is CardType =>
  (CARD_TYPES as readonly string[]).includes(value);
