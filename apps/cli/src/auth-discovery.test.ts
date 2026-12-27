import { afterAll, beforeEach, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it, runTest } from "@teak/effect-test";
import { env, serve, spawn } from "bun";
import { Deferred, Effect, Fiber } from "effect";
import { TeakClient } from "teak-sdk/effect";

const listTags = Effect.flatMap(TeakClient, (client) => client.tags.list());
/** A script that runs `calls` with one signed-in client named `c`. */
const clientScript = (calls: string) => `
  import { Effect } from "effect";
  import { TeakClient } from "teak-sdk/effect";
  import { teakClientLayer } from "./src/runtime.ts";
  await Effect.runPromise(
    Effect.flatMap(TeakClient, (c) => ${calls}).pipe(Effect.provide(teakClientLayer({})))
  );
`;

const directory = mkdtempSync(join(tmpdir(), "teak-discovery-"));
mkdirSync(join(directory, "teak"));
writeFileSync(join(directory, "security"), "#!/bin/sh\nexit 1\n", {
  mode: 0o700,
});
let environment: "alpha" | "beta" = "alpha";
let tokenStatus = 200;
let tokenBody: Record<string, unknown> | undefined;
let refreshes = 0;
let exchanges = 0;
let disconnects = 0;
let applicationRevoked = false;
let rejectRefreshReplay = false;
let apiRequests = 0;
let holdFirstApi = false;
let rotateAccessToken = false;
let apiStarted: Promise<void>;
let apiReleased: Promise<void>;
let notifyApiStarted = () => undefined;
let releaseApi = () => undefined;
let discoveryRequests = 0;
let transmitted: URLSearchParams | null = null;
let unsafeTokenEndpoint: string | undefined;
let tokenPath = "/oauth2/token";
let moveTokenEndpoint = false;
let metadataIssuerOrigin: string | undefined;
const clients = () =>
  Object.fromEntries(
    ["cli", "raycast", "chrome", "firefox"].map((surface) => [
      surface,
      `client_01${environment.toUpperCase()}${surface.toUpperCase()}`,
    ])
  );
const server = serve({
  port: 0,
  fetch(request): Promise<Response> {
    return Effect.runPromise(
      Effect.gen(function* () {
        const url = new URL(request.url);
        const issuer = `${metadataIssuerOrigin ?? server.url.origin}/${environment}`;
        if (url.pathname.startsWith("/.well-known/")) {
          discoveryRequests++;
        }
        if (url.pathname === "/.well-known/teak-oauth-clients.json") {
          return Response.json({
            issuer,
            clients: clients(),
            resource: "https://teakvault.com/mcp",
            authorization_endpoint: `${issuer}/oauth2/authorize`,
            token_endpoint: unsafeTokenEndpoint ?? `${issuer}${tokenPath}`,
            code_challenge_methods_supported: ["S256"],
          });
        }
        if (url.pathname === `/${environment}${tokenPath}`) {
          const body = new URLSearchParams(
            yield* Effect.promise(() => request.text())
          );
          transmitted = body;
          expect(body.get("client_id")).toBe(clients().cli ?? null);
          expect(body.get("resource")).toBe("https://teakvault.com/api");
          if (body.get("grant_type") === "refresh_token") {
            if (
              rejectRefreshReplay &&
              body.get("refresh_token") !== `refresh-${refreshes}`
            ) {
              return Response.json({ error: "invalid_grant" }, { status: 400 });
            }
            refreshes++;
          } else {
            exchanges++;
            expect(body.get("code_verifier")?.length).toBeGreaterThanOrEqual(
              43
            );
          }
          return Response.json(
            tokenBody ?? {
              access_token: rotateAccessToken
                ? `access-${refreshes}`
                : "access",
              refresh_token: `refresh-${refreshes}`,
              expires_in: 3600,
            },
            { status: tokenStatus }
          );
        }
        if (url.pathname === "/v1/oauth/disconnect") {
          expect(request.method).toBe("POST");
          disconnects++;
          applicationRevoked = true;
          return new Response(null, { status: 204 });
        }
        if (url.pathname === "/v1/me") {
          return Response.json({
            data: { id: "verified-owner", email: "fixture@example.com" },
          });
        }
        if (url.pathname === "/v1/tags") {
          if (applicationRevoked) {
            return new Response(null, { status: 401 });
          }
          apiRequests++;
          if (holdFirstApi && apiRequests === 1) {
            notifyApiStarted();
            yield* Effect.promise(() => apiReleased);
            return Response.json(
              { error: { code: "UNAUTHORIZED", message: "Stale response" } },
              { status: 401 }
            );
          }
          expect(request.headers.get("authorization")).toBe(
            rotateAccessToken ? `Bearer access-${refreshes}` : "Bearer access"
          );
          return Response.json({ items: [] });
        }
        return new Response("Not found", { status: 404 });
      })
    );
  },
});
afterAll(() => server.stop());
const file = join(
  directory,
  "teak",
  `credentials-${Bun.CryptoHasher.hash("sha256", server.url.origin, "hex")}.json`
);
const childEnv = () => ({
  ...env,
  PATH: `${directory}:${env.PATH}`,
  XDG_CONFIG_HOME: directory,
  TEAK_API_URL: server.url.origin,
  TEAK_API_KEY: "",
  TEAK_AUTH_URL: "",
});
const run = (args: string[]) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const child = spawn(
        [process.execPath, "--no-env-file", "run", "src/index.ts", ...args],
        {
          cwd: new URL("..", import.meta.url).pathname,
          env: childEnv(),
          stdout: "pipe",
          stderr: "pipe",
          timeout: 10_000,
        }
      );
      const [code, stdout, stderr] = yield* Effect.all(
        [
          Effect.promise(() => child.exited),
          Effect.promise(() => new Response(child.stdout).text()),
          Effect.promise(() => new Response(child.stderr).text()),
        ],
        { concurrency: "unbounded" }
      );
      return { code, stdout, stderr };
    })
  );
const login = Effect.fnUntraced(function* (
  flip = false,
  invalidState = false,
  signoutBeforeCallback = false,
  unsafeLock = false,
  json = false
) {
  const child = spawn(
    [
      process.execPath,
      "--no-env-file",
      "run",
      "src/index.ts",
      ...(json ? ["--json"] : []),
      "login",
      "--no-browser",
    ],
    {
      cwd: new URL("..", import.meta.url).pathname,
      env: childEnv(),
      stdout: "pipe",
      stderr: "pipe",
      timeout: 10_000,
    }
  );
  const urlReader = child.stderr.getReader();
  let urlText = "";
  while (!urlText.includes("\n")) {
    const chunk = yield* Effect.promise(() => urlReader.read());
    if (chunk.done) {
      throw new Error("Missing authorization URL");
    }
    urlText += new TextDecoder().decode(chunk.value);
  }
  const authorization = new URL(urlText.split("\n")[0]!);
  expect(authorization.pathname).toBe(`/${environment}/oauth2/authorize`);
  expect(authorization.searchParams.get("client_id")).toBe(
    clients().cli ?? null
  );
  expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
  expect(authorization.searchParams.get("scope")).toBe(
    "openid profile email offline_access"
  );
  expect(authorization.searchParams.get("resource")).toBe(
    "https://teakvault.com/api"
  );
  const callback = new URL(authorization.searchParams.get("redirect_uri")!);
  if (signoutBeforeCallback) {
    expect((yield* Effect.promise(() => run(["logout"]))).code).toBe(0);
  }
  if (moveTokenEndpoint) {
    tokenPath = "/moved-token";
  }
  if (invalidState) {
    callback.searchParams.set(
      "state",
      "é".repeat(authorization.searchParams.get("state")!.length)
    );
    expect((yield* Effect.promise(() => fetch(callback))).status).toBe(400);
  }
  if (flip) {
    environment = environment === "alpha" ? "beta" : "alpha";
  }
  callback.searchParams.set("state", authorization.searchParams.get("state")!);
  callback.searchParams.set("code", "code");
  if (unsafeLock) {
    writeFileSync(file.replace(/\.json$/, ".lock"), "unsafe");
  }
  const response = yield* Effect.promise(() => fetch(callback));
  let rest = "";
  while (true) {
    const chunk = yield* Effect.promise(() => urlReader.read());
    if (chunk.done) {
      break;
    }
    rest += new TextDecoder().decode(chunk.value);
  }
  const stdout = yield* Effect.promise(() => new Response(child.stdout).text());
  return {
    code: yield* Effect.promise(() => child.exited),
    callbackStatus: response.status,
    stdout,
    stderr: urlText + rest,
  };
});
beforeEach(() => {
  environment = "alpha";
  tokenStatus = 200;
  tokenBody = undefined;
  refreshes = 0;
  exchanges = 0;
  disconnects = 0;
  applicationRevoked = false;
  rejectRefreshReplay = false;
  apiRequests = 0;
  holdFirstApi = false;
  rotateAccessToken = false;
  apiStarted = new Promise((resolve) => {
    notifyApiStarted = resolve;
  });
  apiReleased = new Promise((resolve) => {
    releaseApi = resolve;
  });
  transmitted = null;
  unsafeTokenEndpoint = undefined;
  tokenPath = "/oauth2/token";
  moveTokenEndpoint = false;
  metadataIssuerOrigin = undefined;
  discoveryRequests = 0;
  writeFileSync(file, "", { mode: 0o600 });
});
it.live("CLI signs in with WorkOS and disconnects on logout", () =>
  Effect.gen(function* () {
    const result = yield* login();
    expect(result.code).toBe(0);
    expect(result.callbackStatus).toBe(200);
    expect(JSON.parse(readFileSync(file, "utf8")).binding).toEqual({
      apiUrl: server.url.origin,
      issuer: `${server.url.origin}/alpha`,
      clientId: "client_01ALPHACLI",
      ownerId: "verified-owner",
    });
    expect(
      (yield* Effect.promise(() => run(["auth", "status", "--json"]))).code
    ).toBe(0);
    expect((yield* Effect.promise(() => run(["logout"]))).code).toBe(0);
    expect(disconnects).toBe(1);
    expect(readFileSync(file, "utf8")).toBe("");
  })
);
it.live("--json login prints only JSON on stdout", () =>
  Effect.gen(function* () {
    const result = yield* login(false, false, false, false, true);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toBe("Logged in to Teak.");
    expect(result.stderr).toContain("/oauth2/authorize");
    expect((yield* Effect.promise(() => run(["logout"]))).code).toBe(0);
  })
);
test.if(platform() === "darwin")(
  "CLI hands tokens to the Keychain over stdin, never as arguments",
  () =>
    runTest(
      Effect.gen(function* () {
        const args = join(directory, "security-args");
        const input = join(directory, "security-input");
        writeFileSync(
          join(directory, "security"),
          `#!/bin/sh\nif [ "$1" = "-i" ]; then echo "$@" >> "${args}"; cat >> "${input}"; fi\nexit 1\n`,
          { mode: 0o700 }
        );
        yield* Effect.gen(function* () {
          expect((yield* login()).code).toBe(0);
          const saved = JSON.parse(readFileSync(file, "utf8"));
          expect(readFileSync(args, "utf8").trim()).toBe("-i");
          const command = readFileSync(input, "utf8").trim();
          expect(command).not.toContain(saved.accessToken);
          const hex = command.match(/ -X ([0-9a-f]+)$/)?.[1] ?? "";
          expect(
            JSON.parse(Buffer.from(hex, "hex").toString("utf8"))
          ).toMatchObject({
            accessToken: saved.accessToken,
            refreshToken: saved.refreshToken,
          });
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              writeFileSync(
                join(directory, "security"),
                "#!/bin/sh\nexit 1\n",
                {
                  mode: 0o700,
                }
              );
            })
          )
        );
      })
    )
);
it.live(
  "CLI rejects a client registration change during browser login without exchanging the old code",
  () =>
    Effect.gen(function* () {
      const result = yield* login(true);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("Authentication changed");
      expect(exchanges).toBe(0);
      expect(readFileSync(file, "utf8")).toBe("");
    })
);
it.live(
  "CLI rejects Unicode callback state and still accepts the valid callback",
  () =>
    Effect.gen(function* () {
      expect((yield* login(false, true)).code).toBe(0);
      expect(exchanges).toBe(1);
    })
);
it.live(
  "CLI sends a fresh saved token without discovering the auth server",
  () =>
    Effect.gen(function* () {
      expect((yield* login()).code).toBe(0);
      discoveryRequests = 0;
      expect((yield* Effect.promise(() => run(["tags"]))).code).toBe(0);
      expect((yield* Effect.promise(() => run(["tags"]))).code).toBe(0);
      expect(apiRequests).toBe(2);
      expect(discoveryRequests).toBe(0);
    })
);
it.live(
  "CLI stops using credentials from a previous client registration once they need a refresh",
  () =>
    Effect.gen(function* () {
      expect((yield* login()).code).toBe(0);
      environment = "beta";
      expect((yield* Effect.promise(() => run(["tags"]))).code).toBe(0);
      expect(apiRequests).toBe(1);
      const saved = JSON.parse(readFileSync(file, "utf8"));
      saved.expiresAt = 0;
      const expired = JSON.stringify(saved);
      writeFileSync(file, expired);
      const result = yield* Effect.promise(() => run(["tags"]));
      expect(result.code).toBe(3);
      expect(refreshes).toBe(0);
      expect(apiRequests).toBe(1);
      expect(readFileSync(file, "utf8")).toBe(expired);
      expect((yield* Effect.promise(() => run(["logout"]))).code).toBe(0);
      expect(disconnects).toBe(1);
      expect(readFileSync(file, "utf8")).toBe("");
    })
);
it.live(
  "CLI checks the provider again when the API rejects a fresh token",
  () =>
    Effect.gen(function* () {
      expect((yield* login()).code).toBe(0);
      const saved = readFileSync(file, "utf8");
      environment = "beta";
      applicationRevoked = true;
      discoveryRequests = 0;
      const result = yield* Effect.promise(() => run(["tags"]));
      expect(result.code).toBe(3);
      expect(discoveryRequests).toBe(1);
      expect(refreshes).toBe(0);
      expect(readFileSync(file, "utf8")).toBe(saved);
    })
);
it.live(
  "CLI discovers before sending a fresh token saved for another TEAK_AUTH_URL",
  () =>
    Effect.gen(function* () {
      expect((yield* login()).code).toBe(0);
      discoveryRequests = 0;
      const child = spawn(
        [process.execPath, "--no-env-file", "run", "src/index.ts", "tags"],
        {
          cwd: new URL("..", import.meta.url).pathname,
          env: { ...childEnv(), TEAK_AUTH_URL: `${server.url.origin}/beta` },
          stdout: "pipe",
          stderr: "pipe",
          timeout: 10_000,
        }
      );
      const stderr = yield* Effect.promise(() =>
        new Response(child.stderr).text()
      );
      expect(yield* Effect.promise(() => child.exited)).toBe(1);
      expect(stderr).toContain("does not match TEAK_AUTH_URL");
      expect(discoveryRequests).toBe(1);
      expect(apiRequests).toBe(0);
    })
);
it.live(
  "CLI rotates expired credentials once for concurrent API requests",
  () =>
    Effect.gen(function* () {
      expect((yield* login()).code).toBe(0);
      const saved = JSON.parse(readFileSync(file, "utf8"));
      saved.expiresAt = 0;
      writeFileSync(file, JSON.stringify(saved));
      const script = clientScript(
        'Effect.all([c.tags.list(), c.tags.list()], { concurrency: "unbounded" })'
      );
      const child = spawn([process.execPath, "--no-env-file", "-e", script], {
        cwd: new URL("..", import.meta.url).pathname,
        env: childEnv(),
        stdout: "pipe",
        stderr: "pipe",
        timeout: 10_000,
      });
      const error = yield* Effect.promise(() =>
        new Response(child.stderr).text()
      );
      expect(error).toBe("");
      expect(yield* Effect.promise(() => child.exited)).toBe(0);
      expect(refreshes).toBe(1);
      expect(JSON.parse(readFileSync(file, "utf8")).refreshToken).toBe(
        "refresh-1"
      );
      expect(transmitted?.get("resource")).toBe("https://teakvault.com/api");
    })
);
it.live(
  "CLI preserves expired refresh credentials across a service outage",
  () =>
    Effect.gen(function* () {
      expect((yield* login()).code).toBe(0);
      const saved = JSON.parse(readFileSync(file, "utf8"));
      saved.expiresAt = 0;
      writeFileSync(file, JSON.stringify(saved));
      tokenStatus = 503;
      expect((yield* Effect.promise(() => run(["auth", "status"]))).code).toBe(
        3
      );
      expect(JSON.parse(readFileSync(file, "utf8")).refreshToken).toBe(
        saved.refreshToken
      );
      tokenStatus = 200;
      expect((yield* Effect.promise(() => run(["auth", "status"]))).code).toBe(
        0
      );
    })
);

it.live(
  "CLI discovers the auth server once when it refreshes expired credentials",
  () =>
    Effect.gen(function* () {
      expect((yield* login()).code).toBe(0);
      const saved = JSON.parse(readFileSync(file, "utf8"));
      saved.expiresAt = 0;
      writeFileSync(file, JSON.stringify(saved));
      discoveryRequests = 0;
      const script = clientScript("c.tags.list()");
      const child = spawn([process.execPath, "--no-env-file", "-e", script], {
        cwd: new URL("..", import.meta.url).pathname,
        env: childEnv(),
        stdout: "pipe",
        stderr: "pipe",
        timeout: 10_000,
      });
      expect(yield* Effect.promise(() => child.exited)).toBe(0);
      expect(refreshes).toBe(1);
      expect(apiRequests).toBe(1);
      expect(discoveryRequests).toBe(1);
      expect(JSON.parse(readFileSync(file, "utf8")).refreshToken).toBe(
        "refresh-1"
      );
    })
);

it.live(
  "CLI uses fresh token metadata when an endpoint moves during browser sign-in",
  () =>
    Effect.gen(function* () {
      moveTokenEndpoint = true;
      expect((yield* login()).code).toBe(0);
      expect(exchanges).toBe(1);
    })
);

it.live("CLI clears a revoked refresh token and asks for a new sign-in", () =>
  Effect.gen(function* () {
    expect((yield* login()).code).toBe(0);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    saved.expiresAt = 0;
    writeFileSync(file, JSON.stringify(saved));
    tokenStatus = 400;
    tokenBody = { error: "invalid_grant" };
    const result = yield* Effect.promise(() => run(["auth", "status"]));
    expect(result.code).toBe(3);
    expect(result.stderr).toContain("teak login");
    expect(readFileSync(file, "utf8")).toBe("");
  })
);

test.each([
  "https://169.254.169.254/token",
  "http://untrusted.example/token",
  "https://user:password@untrusted.example/token",
])(
  "CLI rejects unsafe token metadata before sending credentials (%s)",
  (endpoint) =>
    runTest(
      Effect.gen(function* () {
        expect((yield* login()).code).toBe(0);
        const saved = JSON.parse(readFileSync(file, "utf8"));
        saved.expiresAt = 0;
        const credentials = JSON.stringify(saved);
        writeFileSync(file, credentials);
        unsafeTokenEndpoint = endpoint;
        const result = yield* Effect.promise(() => run(["tags"]));
        expect(result.code).toBe(1);
        expect(result.stderr).toContain("Unsafe OAuth discovery URL");
        expect(refreshes).toBe(0);
        expect(readFileSync(file, "utf8")).toBe(credentials);
      })
    )
);

test.each([
  '"wrong"',
  '{"accessToken":"access","expiresAt":"never"}',
  '{"accessToken":"access","binding":true}',
])("CLI ignores corrupt cached credentials (%s)", (corrupt) =>
  runTest(
    Effect.gen(function* () {
      writeFileSync(file, corrupt);
      expect((yield* Effect.promise(() => run(["auth", "status"]))).code).toBe(
        3
      );
      expect(exchanges).toBe(0);
      expect(refreshes).toBe(0);
    })
  )
);
it.live(
  "CLI local development never uses or clears the legacy production credential file",
  () =>
    Effect.gen(function* () {
      const legacyFile = join(directory, "teak", "credentials.json");
      const legacy = JSON.stringify({
        accessToken: "production",
        refreshToken: "production-refresh",
        expiresAt: Date.now() + 3_600_000,
      });
      writeFileSync(legacyFile, legacy);
      expect((yield* Effect.promise(() => run(["auth", "status"]))).code).toBe(
        3
      );
      expect(readFileSync(legacyFile, "utf8")).toBe(legacy);
      expect(exchanges).toBe(0);
      expect(refreshes).toBe(0);
    })
);
it.live(
  "CLI falls back to the registered second loopback port without keeping the first timeout alive",
  () =>
    Effect.gen(function* () {
      let occupied: ReturnType<typeof serve> | undefined;
      try {
        occupied = serve({
          hostname: "127.0.0.1",
          port: 14_210,
          fetch: () => new Response("occupied"),
        });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") {
          throw error;
        }
      }
      yield* Effect.gen(function* () {
        expect((yield* login()).code).toBe(0);
        expect(exchanges).toBe(1);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            occupied?.stop();
          })
        )
      );
    })
);

it.live("CLI coordinates expired refreshes across separate processes", () =>
  Effect.gen(function* () {
    rejectRefreshReplay = true;
    expect((yield* login()).code).toBe(0);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    saved.expiresAt = 0;
    writeFileSync(file, JSON.stringify(saved));
    const results = yield* Effect.all(
      [
        Effect.promise(() => run(["tags"])),
        Effect.promise(() => run(["tags"])),
      ],
      { concurrency: "unbounded" }
    );
    expect(results.map((result) => result.code)).toEqual([0, 0]);
    expect(refreshes).toBe(1);
    expect(JSON.parse(readFileSync(file, "utf8")).refreshToken).toBe(
      "refresh-1"
    );
  })
);
it.live(
  "CLI supports an explicit .localhost issuer with a hosted development API",
  () =>
    Effect.gen(function* () {
      const apiUrl = `https://${crypto.randomUUID()}.example`;
      const issuerOrigin = "http://app.localhost:3000";
      metadataIssuerOrigin = issuerOrigin;
      const options = { apiUrl, authUrl: `${issuerOrigin}/alpha` };
      const credentials = join(
        directory,
        "teak",
        `credentials-${Bun.CryptoHasher.hash("sha256", apiUrl, "hex")}.json`
      );
      writeFileSync(
        credentials,
        JSON.stringify({
          accessToken: "access",
          refreshToken: "refresh",
          expiresAt: Date.now() + 3_600_000,
          binding: { apiUrl, issuer: options.authUrl, clientId: clients().cli },
        })
      );
      const originalFetch = globalThis.fetch;
      const originalConfig = env.XDG_CONFIG_HOME;
      const originalPath = env.PATH;
      yield* Effect.gen(function* () {
        env.XDG_CONFIG_HOME = directory;
        env.PATH = `${directory}:${originalPath}`;
        globalThis.fetch = ((input, init) =>
          Effect.runPromise(
            Effect.gen(function* () {
              const url = new URL(String(input));
              expect([apiUrl, issuerOrigin]).toContain(url.origin);
              return yield* Effect.promise(() =>
                originalFetch(
                  new URL(url.pathname + url.search, server.url),
                  init
                )
              );
            })
          )) as typeof fetch;
        const { teakClientLayer } = yield* Effect.promise(
          () => import("./runtime")
        );
        expect(
          yield* listTags.pipe(Effect.provide(teakClientLayer(options)))
        ).toEqual({ items: [], recent: [] });
        expect(apiRequests).toBe(1);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            globalThis.fetch = originalFetch;
            if (originalConfig === undefined) {
              Reflect.deleteProperty(env, "XDG_CONFIG_HOME");
            } else {
              env.XDG_CONFIG_HOME = originalConfig;
            }
            env.PATH = originalPath;
          })
        )
      );
    })
);

it.live(
  "CLI does not refresh a newer credential because an older API response returns 401",
  () =>
    Effect.gen(function* () {
      expect((yield* login()).code).toBe(0);
      holdFirstApi = true;
      rejectRefreshReplay = true;
      const first = run(["tags"]);
      yield* Effect.gen(function* () {
        yield* Effect.promise(() => apiStarted);
        const saved = JSON.parse(readFileSync(file, "utf8"));
        saved.expiresAt = 0;
        writeFileSync(file, JSON.stringify(saved));
        expect((yield* Effect.promise(() => run(["tags"]))).code).toBe(0);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            releaseApi();
          })
        )
      );
      expect((yield* Effect.promise(() => first)).code).toBe(0);
      expect(refreshes).toBe(1);
      expect(JSON.parse(readFileSync(file, "utf8")).refreshToken).toBe(
        "refresh-1"
      );
    })
);
it.live(
  "CLI logout cancels a pending login in another process and discards its late grant",
  () =>
    Effect.gen(function* () {
      const result = yield* login(false, false, true);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("cancelled by logout");
      expect(disconnects).toBe(0);
      expect(readFileSync(file, "utf8")).toBe("");
    })
);

it.live(
  "CLI reconnect disconnects a previous client registration before replacing it",
  () =>
    Effect.gen(function* () {
      expect((yield* login()).code).toBe(0);
      environment = "beta";
      expect((yield* login()).code).toBe(0);
      expect(disconnects).toBe(1);
      expect(JSON.parse(readFileSync(file, "utf8")).binding.issuer).toBe(
        `${server.url.origin}/beta`
      );
    })
);

it.live(
  "CLI reuses a same-client refresh when an older concurrent request returns 401",
  () =>
    Effect.gen(function* () {
      rotateAccessToken = true;
      expect((yield* login()).code).toBe(0);
      holdFirstApi = true;
      const originalConfig = env.XDG_CONFIG_HOME;
      const originalPath = env.PATH;
      const originalKey = env.TEAK_API_KEY;
      yield* Effect.gen(function* () {
        env.XDG_CONFIG_HOME = directory;
        env.PATH = `${directory}:${originalPath}`;
        env.TEAK_API_KEY = "";
        const { teakClientLayer } = yield* Effect.promise(
          () => import("./runtime")
        );
        const api = yield* TeakClient.pipe(
          Effect.provide(teakClientLayer({ apiUrl: server.url.origin }))
        );
        const first = yield* Effect.forkChild(api.tags.list());
        yield* Effect.promise(() => apiStarted);
        const saved = JSON.parse(readFileSync(file, "utf8"));
        saved.expiresAt = 0;
        writeFileSync(file, JSON.stringify(saved));
        expect(yield* api.tags.list()).toEqual({ items: [], recent: [] });
        tokenStatus = 503;
        releaseApi();
        expect(yield* Fiber.join(first)).toEqual({ items: [], recent: [] });
        expect(refreshes).toBe(1);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            releaseApi();
            for (const [key, value] of Object.entries({
              XDG_CONFIG_HOME: originalConfig,
              PATH: originalPath,
              TEAK_API_KEY: originalKey,
            })) {
              if (value === undefined) {
                Reflect.deleteProperty(env, key);
              } else {
                env[key] = value;
              }
            }
          })
        )
      );
    })
);

it.live(
  "CLI refreshes a rejected token after joining an overlapping ordinary read",
  () =>
    Effect.gen(function* () {
      expect((yield* login()).code).toBe(0);
      const previous = {
        XDG_CONFIG_HOME: env.XDG_CONFIG_HOME,
        PATH: env.PATH,
        TEAK_API_KEY: env.TEAK_API_KEY,
      };
      const originalFetch = globalThis.fetch;
      const lockGate = yield* Deferred.make<void>();
      const releaseLock = () => {
        Effect.runSync(Deferred.succeed(lockGate, undefined));
      };
      let overlapping: Fiber.Fiber<unknown, unknown> | undefined;
      let held: Fiber.Fiber<unknown, unknown> | undefined;
      yield* Effect.gen(function* () {
        env.XDG_CONFIG_HOME = directory;
        env.PATH = `${directory}:${previous.PATH}`;
        env.TEAK_API_KEY = "";
        const { teakClientLayer } = yield* Effect.promise(
          () => import("./runtime")
        );
        const { credentialLock, credentialLockPath } = yield* Effect.promise(
          () => import("./credentialLock")
        );
        let firstApi = true;
        globalThis.fetch = ((input, init) =>
          Effect.runPromise(
            Effect.gen(function* () {
              const response = yield* Effect.promise(() =>
                originalFetch(input, init)
              );
              if (String(input).endsWith("/v1/tags") && firstApi) {
                firstApi = false;
                // Holding the credential lock keeps the overlapping read in flight
                // until the 401 below has joined it.
                const locked = yield* Deferred.make<void>();
                held = yield* Effect.forkDetach(
                  credentialLock(
                    credentialLockPath(
                      join(directory, "teak"),
                      Bun.CryptoHasher.hash("sha256", server.url.origin, "hex")
                    ),
                    Deferred.succeed(locked, undefined).pipe(
                      Effect.andThen(Deferred.await(lockGate))
                    )
                  ).pipe(Effect.provide(NodeFileSystem.layer))
                );
                yield* Deferred.await(locked);
                overlapping = yield* Effect.forkDetach(api.tags.list(), {
                  startImmediately: true,
                });
                class RejectedResponse extends Response {
                  override get status() {
                    queueMicrotask(releaseLock);
                    return 401;
                  }
                }
                return new RejectedResponse(
                  JSON.stringify({ error: "Rejected token" })
                );
              }
              return response;
            })
          )) as typeof fetch;
        const api = yield* TeakClient.pipe(
          Effect.provide(teakClientLayer({ apiUrl: server.url.origin }))
        );
        expect(yield* api.tags.list()).toEqual({ items: [], recent: [] });
        expect(
          yield* Effect.fromNullishOr(overlapping).pipe(
            Effect.flatMap(Fiber.join)
          )
        ).toEqual({ items: [], recent: [] });
        expect(refreshes).toBe(1);
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            releaseLock();
            if (held) {
              yield* Fiber.await(held);
            }
            globalThis.fetch = originalFetch;
            for (const [key, value] of Object.entries(previous)) {
              if (value === undefined) {
                Reflect.deleteProperty(env, key);
              } else {
                env[key] = value;
              }
            }
          })
        )
      );
    })
);

it.live(
  "CLI discards a new grant if unsafe storage prevents acquiring its commit lock",
  () =>
    Effect.gen(function* () {
      const lock = file.replace(/\.json$/, ".lock");
      yield* Effect.gen(function* () {
        const result = yield* login(false, false, false, true);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain("Unsafe credential lock");
        expect(exchanges).toBe(1);
        expect(disconnects).toBe(0);
        expect(readFileSync(file, "utf8")).toBe("");
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            unlinkSync(lock);
          })
        )
      );
    })
);

it.live(
  "verified same-owner WorkOS reconnect keeps the new application grant usable",
  () =>
    Effect.gen(function* () {
      expect((yield* login()).code).toBe(0);
      expect(JSON.parse(readFileSync(file, "utf8")).binding.ownerId).toBe(
        "verified-owner"
      );
      expect((yield* login()).code).toBe(0);
      expect(disconnects).toBe(0);
      expect((yield* Effect.promise(() => run(["tags", "list"]))).code).toBe(0);
    })
);
