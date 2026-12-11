import { readResponseTextWithinLimit } from "@teak/shared/boundedResponse";
import { OAUTH_SURFACES, type OAuthSurface } from "@teak/shared/oauthSurfaces";
import {
  isLoopbackHostname as loopback,
  validateOAuthUrl,
} from "@teak/shared/oauthUrl";
import {
  PRODUCTION_WORKOS_RESOURCES,
  workosResourcesFor,
} from "@teak/shared/workosResources";
import { Effect, Exit, Fiber } from "effect";
import type { AuthDiscovery, DiscoveryOptions } from "./authDiscovery";
import {
  type OAuthForeignFailure,
  OAuthInvalid,
  type OAuthTimedOut,
  oauthFetch,
} from "./oauthHttp";

export type AuthDiscoveryError =
  | OAuthForeignFailure
  | OAuthInvalid
  | OAuthTimedOut;

const caches = new WeakMap<
  typeof fetch,
  Map<
    string,
    {
      expiresAt: number;
      run: Fiber.Fiber<AuthDiscovery, AuthDiscoveryError>;
    }
  >
>();

const invalid = (message: string) => new OAuthInvalid({ message });

/** A check that throws, as an Effect that fails in the check's words. */
const checked = <A>(check: () => A): Effect.Effect<A, OAuthInvalid> =>
  Effect.try({
    try: check,
    catch: (error) =>
      invalid(error instanceof Error ? error.message : String(error)),
  });

const object = (
  value: unknown
): Effect.Effect<Record<string, unknown>, OAuthInvalid> =>
  !value || typeof value !== "object" || Array.isArray(value)
    ? Effect.fail(invalid("Invalid OAuth discovery document"))
    : Effect.succeed(value as Record<string, unknown>);

const readDocument = (
  url: string,
  options: { fetch: typeof fetch; fresh: boolean; timeoutMs: number }
) =>
  oauthFetch(
    // A forced refresh asks the server again rather than reuse a copy the
    // browser cached (the documents allow five minutes).
    { url, headers: { Accept: "application/json" }, fresh: options.fresh },
    async (response) => {
      if (!response.ok) {
        return {
          ok: false,
          message: "OAuth discovery request failed",
        } as const;
      }
      const text = await readResponseTextWithinLimit(response, 64 * 1024);
      if (text === null) {
        return {
          ok: false,
          message: "OAuth discovery document is too large",
        } as const;
      }
      return { ok: true, text } as const;
    },
    {
      fetch: options.fetch,
      timeoutMs: options.timeoutMs,
      what: "OAuth discovery",
    }
  ).pipe(
    Effect.flatMap((answer) =>
      answer.ok
        ? checked(() => JSON.parse(answer.text) as unknown)
        : Effect.fail(invalid(answer.message))
    ),
    Effect.flatMap(object)
  );

// One document from the Teak deployment names the issuer, its endpoints,
// the clients and the resource. The deployment already chose the issuer, so
// trusting it for the endpoints too gives it no new reach as long as they
// sit on the issuer's origin: codes and refresh tokens only ever go there.
const readAuthServer = Effect.fn("teak.oauth.discovery")(function* (
  site: URL,
  validateUrl: (raw: unknown) => URL,
  options: { fetch: typeof fetch; fresh: boolean; timeoutMs: number }
) {
  const document = yield* readDocument(
    `${site.origin}/.well-known/teak-oauth-clients.json`,
    options
  );
  const issuer = yield* checked(() => validateUrl(document.issuer));
  if (issuer.search) {
    return yield* invalid("Invalid OAuth issuer");
  }
  const issuerEndpoint = (raw: unknown) =>
    checked(() => validateUrl(raw)).pipe(
      Effect.flatMap((url) =>
        url.origin === issuer.origin
          ? Effect.succeed(url.href)
          : Effect.fail(invalid("OAuth endpoint is not on the issuer's origin"))
      )
    );
  const authorizationEndpoint = yield* issuerEndpoint(
    document.authorization_endpoint
  );
  const tokenEndpoint = yield* issuerEndpoint(document.token_endpoint);
  const codeChallengeMethods = document.code_challenge_methods_supported;
  if (
    !(
      Array.isArray(codeChallengeMethods) &&
      codeChallengeMethods.includes("S256")
    )
  ) {
    return yield* invalid("OAuth server does not support S256 PKCE");
  }
  const clients = yield* object(document.clients);
  for (const surface of OAUTH_SURFACES) {
    if (
      typeof clients[surface] !== "string" ||
      !(clients[surface] as string).trim()
    ) {
      return yield* invalid("Missing OAuth client registration");
    }
  }
  // The production resource, or this deployment's own (RFC 9728): never a
  // third party's audience.
  if (
    document.resource !== PRODUCTION_WORKOS_RESOURCES.mcp &&
    document.resource !== workosResourcesFor(site.origin).mcp
  ) {
    return yield* invalid("OAuth resource mismatch");
  }
  return Object.freeze({
    issuer: document.issuer as string,
    authorizationEndpoint,
    tokenEndpoint,
    resource: document.resource as string,
    clients: Object.freeze(
      Object.fromEntries(
        OAUTH_SURFACES.map((surface) => [surface, clients[surface]])
      ) as Record<OAuthSurface, string>
    ),
  }) satisfies AuthDiscovery;
});

/**
 * The deployment's sign-in server, clients and resource, read from its
 * `teak-oauth-clients.json`. Answers are shared for a minute per deployment
 * and transport; pass `forceRefresh` after a sign-in or refresh failure so a
 * client registration change needs no release.
 */
export const authServer = (
  siteUrl: string,
  options: DiscoveryOptions = {}
): Effect.Effect<AuthDiscovery, AuthDiscoveryError> =>
  Effect.suspend(() => {
    const site = validateOAuthUrl(siteUrl, true);
    const siteIsLocal = loopback(site.hostname);
    const permittedLocalIssuer =
      options.localIssuer === undefined
        ? undefined
        : validateOAuthUrl(options.localIssuer, true);
    if (permittedLocalIssuer && !loopback(permittedLocalIssuer.hostname)) {
      return Effect.fail(invalid("Development issuer must use loopback"));
    }
    const local = siteIsLocal || permittedLocalIssuer !== undefined;
    const validateUrl = (raw: unknown) => {
      const url = validateOAuthUrl(raw, local);
      if (
        loopback(url.hostname) &&
        !siteIsLocal &&
        url.origin !== permittedLocalIssuer?.origin
      ) {
        throw new Error("Unapproved loopback OAuth server");
      }
      return url;
    };
    const cacheKey = `${site.origin}|${permittedLocalIssuer?.href ?? ""}`;
    const fetchImpl = options.fetch ?? fetch;
    let cache = caches.get(fetchImpl);
    if (!cache) {
      cache = new Map();
      caches.set(fetchImpl, cache);
    }
    const previous = cache.get(cacheKey);
    if (!options.forceRefresh && previous && previous.expiresAt > Date.now()) {
      return Fiber.join(previous.run);
    }
    if (cache.size >= 16 && !cache.has(cacheKey)) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) {
        cache.delete(oldest);
      }
    }
    // Runs on its own, so a caller that gives up doesn't stop the read the
    // others share.
    const run = Effect.runFork(
      readAuthServer(site, validateUrl, {
        fetch: fetchImpl,
        fresh: options.forceRefresh ?? false,
        timeoutMs: options.timeoutMs ?? 10_000,
      })
    );
    const entry = { expiresAt: Date.now() + 60_000, run };
    const entries = cache;
    run.addObserver((exit) => {
      if (Exit.isFailure(exit) && entries.get(cacheKey) === entry) {
        entries.delete(cacheKey);
      }
    });
    entries.set(cacheKey, entry);
    return Fiber.join(run);
  }).pipe(
    Effect.catchDefect((defect) =>
      Effect.fail(
        invalid(defect instanceof Error ? defect.message : String(defect))
      )
    )
  );
