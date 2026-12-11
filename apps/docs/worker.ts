/**
 * The docs site's Worker. It runs before the static assets
 * (run_worker_first) so Markdown clients get content negotiation; every
 * other request goes straight to the assets (lib/markdownNegotiation.ts).
 * It is an HttpEffect: the ASSETS binding is provided per request as
 * SiteAssets, and the web Response it answers is passed through untouched.
 */
import { Context, Effect } from "effect";
import { HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  SiteAssets,
  serveSite,
  siteAssetsFrom,
} from "./lib/markdownNegotiation";

interface Env {
  ASSETS: { fetch: (input: Request) => Promise<Response> };
}

export const site = HttpServerRequest.HttpServerRequest.pipe(
  Effect.flatMap(HttpServerRequest.toWeb),
  Effect.flatMap(serveSite),
  Effect.map((response) => HttpServerResponse.fromWeb(response, { raw: true }))
);

const handler = HttpEffect.toWebHandlerWith<
  never,
  HttpServerRequest.HttpServerRequest | SiteAssets
>(Context.empty())(site);

export default {
  fetch: (request: Request, env: Env): Promise<Response> =>
    handler(request, Context.make(SiteAssets, siteAssetsFrom(env.ASSETS))),
};
