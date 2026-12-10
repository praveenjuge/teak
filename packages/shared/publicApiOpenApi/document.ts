import { accountOperations } from "./account";
import { cardHelperOperations } from "./cardHelpers";
import { cardOperations } from "./cards";
import { COMPONENT_SCHEMAS, securitySchemes } from "./components";
import { exportOperations } from "./exports";
import { folderOperations } from "./folders";
import { buildOperations } from "./fromZod";
import { highlightOperations } from "./highlights";
import { metaOperations } from "./meta";
import { organizingOperations } from "./organizing";
import { tagOperations } from "./tags";
import { transferOperations } from "./transfers";

/**
 * Every `/v1` operation's description, query and answer, as each area
 * declares them. The web app reads its types from these (`publicApiOperations.ts`).
 */
export const API_OPERATIONS = {
  ...metaOperations,
  ...cardOperations,
  ...tagOperations,
  ...folderOperations,
  ...highlightOperations,
  ...exportOperations,
  ...accountOperations,
  ...cardHelperOperations,
  ...transferOperations,
  ...organizingOperations,
};

/**
 * The public API's OpenAPI document, which every backend that serves `/v1`
 * answers at `/openapi.json`. `devApiUrl` is the third server it lists: the
 * API a development deployment serves.
 */
export const buildPublicApiOpenApi = (devApiUrl?: string) => {
  const { paths, schemas } = buildOperations(API_OPERATIONS, COMPONENT_SCHEMAS);
  return {
    openapi: "3.1.0",
    info: {
      title: "Teak API",
      version: "v1",
      description:
        "Public API for creating, querying, and syncing Teak cards. A 429 response carries Retry-After, RateLimit-Remaining, and RateLimit-Reset in seconds, plus RateLimit-Limit when the limit is known. A 503 SERVICE_UNAVAILABLE response means the service was briefly busy; retry after its Retry-After seconds.",
    },
    servers: [
      { url: "https://teakvault.com/api" },
      { url: "https://api.teakvault.com" },
      ...(devApiUrl ? [{ url: devApiUrl }] : []),
    ],
    components: { schemas, securitySchemes },
    paths,
  };
};
