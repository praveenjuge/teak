import { ExportStarted, LatestExport } from "../publicApiSchemas/library";
import type { ApiOperations } from "./fromZod";

export const exportOperations = {
  startExport: {
    summary: "Start a ZIP export of every card and original file",
    description:
      "One export can run at a time, and one can be started every 7 days. Poll GET /v1/exports/latest for progress and the download URL. The ZIP holds manifest.json, cards.json, the original files under files/, bookmarks.html (Netscape bookmark format) and cards.csv. manifest.json reports `schemaVersion: 2`: each card in cards.json also has `aiTags`, `aiSummary`, `metadataTitle`, `isArchived` and `folders` (names). A card saved from a page also has `sourceUrl` and `sourceTitle`.",
    status: 202,
    response: ExportStarted,
    responseDescription: "Export started",
    errors: {
      409: "An export is already running; body includes `job`",
      429: "An export already ran in the last 7 days; `retryAt` and Retry-After say when the next can start",
    },
  },
  getLatestExport: {
    summary: "Get the latest export and its download URL",
    response: LatestExport,
    responseDescription: "Latest export, or null if there has never been one",
  },
} satisfies ApiOperations;
