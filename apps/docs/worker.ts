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
