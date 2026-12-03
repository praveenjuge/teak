import { env, httpAction } from "../../_generated/server";
import { resolveTeakDevApiUrl } from "../../devUrls";
import { buildPublicApiOpenApi } from "../../shared/publicApiOpenApi/document";
import { withPublicApiGatewayHeaders } from "../http/meta";

// The operations' descriptions live in `shared/publicApiOpenApi/`, so
// teak-api serves the same document.
export const openApiSpec = buildPublicApiOpenApi(resolveTeakDevApiUrl(env));

export const openApiV1 = httpAction(async () =>
  withPublicApiGatewayHeaders(
    new Response(JSON.stringify(openApiSpec), {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
      },
    })
  )
);
