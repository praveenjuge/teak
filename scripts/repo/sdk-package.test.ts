import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve, spawn } from "bun";
import { Effect } from "effect";

// Building, packing and npm-installing the SDK takes seconds, too slow for the
// commit hook. CI runs it: Unit Tests on every push, and npm Release against
// the exact tarball it publishes (TEAK_SDK_RELEASE_ARTIFACT).
const ciTest = test.skipIf(
  !(process.env.CI || process.env.TEAK_SDK_RELEASE_ARTIFACT)
);

ciTest(
  "packed SDK installs and discovers both providers outside the monorepo",
  () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const artifact = mkdtempSync(join(tmpdir(), "teak-sdk-package-"));
        const consumer = join(artifact, "consumer");
        mkdirSync(consumer);
        const config = join(artifact, "empty.npmrc");
        writeFileSync(config, "");
        const run = Effect.fnUntraced(function* (
          command: string[],
          cwd: string,
          extraEnv: Record<string, string> = {},
          timeout = 60_000
        ) {
          const child = spawn(command, {
            cwd,
            env: {
              PATH: process.env.PATH,
              HOME: process.env.HOME,
              NPM_CONFIG_USERCONFIG: config,
              ...Object.fromEntries(
                Object.entries(process.env).filter(
                  ([key, value]) =>
                    value !== undefined &&
                    /^(https?_proxy|no_proxy|node_extra_ca_certs|npm_config_(https_)?proxy|npm_config_noproxy)$/i.test(
                      key
                    )
                )
              ),
              ...extraEnv,
            },
            stdout: "pipe",
            stderr: "pipe",
            timeout,
          });
          const [code, stdout, stderr] = yield* Effect.all(
            [
              Effect.promise(() => child.exited),
              Effect.promise(() => new Response(child.stdout).text()),
              Effect.promise(() => new Response(child.stderr).text()),
            ],
            { concurrency: "unbounded" }
          );
          expect({ code, output: code ? stdout + stderr : "" }).toEqual({
            code: 0,
            output: "",
          });
          return stdout;
        });
        const root = fileURLToPath(new URL("../..", import.meta.url));
        const workspace = join(root, "packages/sdk");
        let tarball = process.env.TEAK_SDK_RELEASE_ARTIFACT;
        if (tarball) {
          tarball = resolve(tarball);
        } else {
          yield* run(
            [process.execPath, "--no-env-file", "run", "build"],
            workspace,
            {},
            180_000
          );
          yield* run(
            ["npm", "pack", "--ignore-scripts", "--pack-destination", artifact],
            join(workspace, "dist")
          );
          const { version } = JSON.parse(
            readFileSync(join(workspace, "package.json"), "utf8")
          );
          tarball = join(artifact, `teak-sdk-${version}.tgz`);
        }
        writeFileSync(
          join(consumer, "package.json"),
          JSON.stringify({
            private: true,
            type: "module",
            dependencies: { "teak-sdk": `file:${tarball}` },
          })
        );
        yield* run(
          [
            "npm",
            "install",
            "--package-lock-only",
            "--ignore-scripts",
            "--audit=false",
            "--fund=false",
          ],
          consumer
        );
        yield* run(
          ["npm", "ci", "--ignore-scripts", "--audit=false", "--fund=false"],
          consumer
        );
        writeFileSync(
          join(consumer, "types.ts"),
          `
import { discoverAuthServer, createTeakClient, type AuthDiscovery } from "teak-sdk";
const auth: AuthDiscovery = await discoverAuthServer("https://example.com");
const client = createTeakClient({ tokenProvider: { getAccessToken: () => null } });
const surface: string = auth.clients.raycast;
void client; void surface;
`
        );
        yield* run(
          [
            join(root, "node_modules/.bin/effect-tsgo"),
            "tsc",
            "types.ts",
            "--strict",
            "--noEmit",
            "--moduleResolution",
            "bundler",
            "--module",
            "esnext",
            "--target",
            "es2022",
            "--skipLibCheck",
          ],
          consumer
        );
        yield* run(
          [
            join(root, "node_modules/.bin/effect-tsgo"),
            "tsc",
            "types.ts",
            "--strict",
            "--noEmit",
            "--moduleResolution",
            "nodenext",
            "--module",
            "nodenext",
            "--target",
            "es2022",
          ],
          consumer
        );
        const server: ReturnType<typeof serve> = serve({
          port: 0,
          fetch(request): Response {
            const path = new URL(request.url).pathname;
            const issuer = `${server.url.origin}/workos`;
            if (path === "/.well-known/teak-oauth-clients.json") {
              return Response.json({
                issuer,
                clients: Object.fromEntries(
                  ["cli", "raycast", "chrome", "firefox"].map((surface) => [
                    surface,
                    `client_${surface.toUpperCase()}`,
                  ])
                ),
                resource: "https://teakvault.com/mcp",
                authorization_endpoint: `${issuer}/authorize`,
                token_endpoint: `${issuer}/token`,
                code_challenge_methods_supported: ["S256"],
              });
            }
            return new Response("Not found", { status: 404 });
          },
        });
        yield* Effect.gen(function* () {
          writeFileSync(
            join(consumer, "runtime.mjs"),
            `
import { discoverAuthServer } from "teak-sdk";
const auth = await discoverAuthServer(${JSON.stringify(server.url.origin)});
console.log(JSON.stringify(auth));
`
          );
          const auth = JSON.parse(
            yield* run(["node", "runtime.mjs"], consumer)
          );
          expect(auth.issuer).toBe(`${server.url.origin}/workos`);
          expect(auth.clients.raycast).toBe("client_RAYCAST");
          expect(auth.tokenEndpoint).toBe(`${server.url.origin}/workos/token`);
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              server.stop();
            })
          )
        );
      })
    ),
  420_000
);
