import {
  DiscoveryResponse,
  HealthResponse,
  Me,
} from "../publicApiSchemas/meta";
import type { ApiOperations } from "./fromZod";

export const metaOperations = {
  disconnectOAuthConsent: {
    summary: "Disconnect this WorkOS Connect application",
    description:
      "No request body. Revokes this application on all installations for the signed-in user, while other applications stay connected. Old consent receipts remain permanently denied and successful retries return 204 without revoking a later grant. Works after authentication rollback. Reconnect may wait up to 305 seconds while old access tokens expire. Preserve local credentials unless 204 is returned; refresh an expired access token after 401 and retry.",
    security: "connect",
    responseDescription:
      "Application disconnected or completed old receipt replayed",
    errors: {
      401: "Invalid or expired token, or conflicting consent binding",
      503: "Disconnect pending or unavailable; preserve credentials and retry",
    },
  },
  getMe: {
    summary: "Get the authenticated Teak identity",
    response: Me,
    responseDescription: "Permanent Teak owner ID and current profile",
    errors: {
      401: "Missing, invalid, expired, or revoked credential",
      429: "Rate limit exceeded",
      500: "Profile or authorization service unavailable",
    },
  },
  getHealth: {
    summary: "Health check",
    security: "none",
    response: HealthResponse,
    responseDescription: "Service health",
  },
  getApiDiscovery: {
    summary: "List v1 endpoints",
    security: "none",
    response: DiscoveryResponse,
    responseDescription: "API discovery",
  },
} satisfies ApiOperations;
