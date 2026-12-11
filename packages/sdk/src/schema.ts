/**
 * `teak-sdk/schema`: the Teak API's answers as Effect Schemas, the same
 * contract the API is served from and the SDK reads with. Decode a value
 * you got elsewhere (a cache, a webhook, a tool's input) with
 * `Schema.decodeUnknownEffect(Card)`, or pick the fields a view needs with
 * `Card.mapFields`.
 *
 * `effect` is a peer dependency of this entry.
 */
export {
  BulkCardsResponse,
  Card,
  CardChangesResponse,
  CardLinkRef,
  CardListItem,
  CardPageInfo,
  CardsPageResponse,
  CreateCardResponse,
  PinnedCardsResponse,
  SavedPdf,
} from "@teak/api/schemas/cards";
export {
  ExportJob,
  Folder,
  FolderCardsResult,
  FolderList,
  FolderRuleRun,
  Highlight,
  HighlightList,
  LatestExport,
  TagCount,
  TagOperation,
  TagsResponse,
} from "@teak/api/schemas/library";
