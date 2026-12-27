import { PUBLIC_API_BODIES } from "../bodies";
import {
  BulkCardsRequest,
  BulkCardsResponse,
  Card,
  CardChangesResponse,
  CardLinkRef,
  CardListItem,
  CardPageInfo,
  CardsPageResponse,
  CreateCardRequest,
  CreateCardResponse,
  CreateUploadResponse,
  PinnedCardsResponse,
  SavedPdf,
  SearchUnderstood,
  ThumbnailChanged,
  UpdateCardRequest,
  UploadCard,
} from "../schemas/cards";
import {
  ExportJob,
  Folder,
  FolderCardsResult,
  FolderRuleRun,
  FolderRules,
  Highlight,
  HighlightCreated,
  HighlightCreateRequest,
  HighlightUpdateRequest,
  LatestTagOperation,
  TagCount,
  TagOperation,
  TagOperationStarted,
  TagsResponse,
} from "../schemas/library";
import { ApiError, DiscoveryResponse, HealthResponse } from "../schemas/meta";

/**
 * The schemas the document names under `components.schemas`: written once
 * there, and a `$ref` wherever an operation or another schema uses them.
 * Teak's web app reads its types by these names (`V1Schema`).
 */
export const COMPONENT_SCHEMAS = {
  ApiError,
  CardLinkRef,
  Card,
  CardListItem,
  CardPageInfo,
  CreateCardRequest,
  CreateCardResponse,
  UploadCard,
  CreateUploadRequest: PUBLIC_API_BODIES.createUpload,
  CreatePageSnapshotUploadRequest: PUBLIC_API_BODIES.createPageSnapshotUpload,
  CreateUploadResponse,
  BulkCardsRequest,
  BulkCardsResponse,
  CardsPageResponse,
  SearchUnderstood,
  CardChangesResponse,
  TagOperation,
  TagOperationStarted,
  LatestTagOperation,
  Highlight,
  HighlightCreated,
  HighlightCreateRequest,
  HighlightUpdateRequest,
  Folder,
  FolderRules,
  FolderRuleRun,
  FolderCreateRequest: PUBLIC_API_BODIES.createFolder,
  FolderUpdateRequest: PUBLIC_API_BODIES.updateFolder,
  FolderCardsRequest: PUBLIC_API_BODIES.addCardsToFolder,
  FolderCardsResult,
  UpdateCardRequest,
  ExportJob,
  PinRequest: PUBLIC_API_BODIES.setCardPinned,
  PinOrderRequest: PUBLIC_API_BODIES.reorderPinnedCards,
  PinnedCardsResponse,
  FavoriteRequest: PUBLIC_API_BODIES.setCardFavorite,
  ThumbnailChanged,
  SavedPdf,
  TagSummary: TagCount,
  TagsResponse,
  HealthResponse,
  DiscoveryResponse,
};

export const securitySchemes = {
  session: {
    bearerFormat: "AuthKit session access token",
    description:
      "A Teak app's own sign-in. The account operations marked session-only take nothing else.",
    scheme: "bearer",
    type: "http",
  },
  connectRevocation: {
    bearerFormat: "WorkOS Connect API access JWT",
    description:
      "Signed Connect token for https://teakvault.com/api. New application-wide disconnects require a live access token. Expired tokens can replay a completed receipt or resume an already acknowledged operation; API keys, refresh tokens and session tokens are rejected.",
    scheme: "bearer",
    type: "http",
  },
  bearerAuth: {
    bearerFormat: "OAuth access token or teakapi_ API key",
    description:
      "Bearer token. Accepts either an OAuth 2.0 access token (obtained via browser sign-in; expires after 1 hour and is refreshable) or a teakapi_ API key.",
    scheme: "bearer",
    type: "http",
  },
};
