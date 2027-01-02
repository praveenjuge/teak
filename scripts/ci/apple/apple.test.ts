import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, layer, test } from "@teak/shared/testing/effectTest";
import { ConfigProvider, Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ScriptServices } from "../../lib/runtime.ts";
import {
  Asc,
  AscFailed,
  type AscReply,
} from "../../release/apple-latest-review.ts";
import { Gh } from "../../release/gh.ts";
import { Actions, exec } from "../actions.ts";
import {
  allocateBuildNumber,
  ascKey,
  buildNumber,
  manifestProves,
  readState,
  recordState,
  state,
} from "./build.ts";
import { matrixFor, PLATFORMS, pick } from "./shared.ts";
import {
  arrayHas,
  bundleIdFor,
  bundleProblem,
  certificateKeyHash,
  commonName,
  exportOptions,
  matchingCertificate,
  privateKeyHash,
  profileName,
} from "./sign.ts";
import { MAX_ATTEMPTS, retry } from "./retry.ts";
import { macReleaseRan, storefrontVersion, versionsToCheck } from "./status.ts";
import {
  ageRating,
  appInfoId,
  appStoreVersion,
  declaresNoSocialMedia,
  handoffProblem,
  prove,
  reviewDetailsArgs,
  submitProblem,
} from "./submit.ts";

const withEnv = (values: Record<string, string>) =>
  Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(values)));

const fakeAsc = (
  reply: (args: readonly string[]) => unknown,
  calls: string[][] = []
) =>
  Layer.succeed(Asc, {
    run: (args) => {
      calls.push(args);
      const answer = reply(args);
      return answer instanceof AscFailed
        ? Effect.fail(answer)
        : Effect.succeed(answer as AscReply);
    },
  });

const fakeGh = (
  reply: (args: readonly string[]) => { status: number; stdout?: string },
  calls: string[][] = []
) =>
  Layer.succeed(Gh, {
    run: (args) => {
      calls.push([...args]);
      const { status, stdout = "" } = reply(args);
      return Effect.succeed({ status, stderr: "", stdout });
    },
  });

const has = (args: readonly string[], ...words: string[]) =>
  words.every((word) => args.includes(word));

describe("Apple release rules", () => {
  test("the matrix has one entry per platform asked for", () => {
    expect(matrixFor("ios")?.include).toEqual([PLATFORMS.ios]);
    expect(matrixFor("both")?.include.map((p) => p.slug)).toEqual([
      "ios",
      "macos",
    ]);
    expect(matrixFor("watchos")).toBeUndefined();
    expect(matrixFor("toString")).toBeUndefined();
  });

  test("pick reads the first present path, like jq's //", () => {
    const value = { data: { id: "", nextBuildNumber: 104 }, id: "x" };
    expect(pick(value, ["data", "id"], ["id"])).toBe("x");
    expect(pick(value, ["data", "nextBuildNumber"])).toBe("104");
    expect(pick(value, ["missing", "path"])).toBeUndefined();
    expect(pick({ a: false }, ["a"])).toBe("false");
  });

  test("the build number follows the shared history and never goes back", () => {
    expect(allocateBuildNumber("120", "118", "iOS")).toEqual({ number: "120" });
    expect(allocateBuildNumber("120", "121", "iOS")).toEqual({
      problem: expect.stringContaining("upload may be in flight"),
    });
    expect(allocateBuildNumber("12", "1", "iOS")).toEqual({
      problem: expect.stringContaining("below 90"),
    });
    expect(allocateBuildNumber("120", undefined, "iOS")).toEqual({
      problem: expect.stringContaining("asc nothing"),
    });
  });

  test("a build is reused only when the release manifest proves it", () => {
    const manifest = {
      build: { id: "b1", number: "120" },
      artifact: { sha256: "abc" },
    };
    expect(manifestProves(manifest, { id: "b1", number: "120" })).toBe(true);
    expect(manifestProves(manifest, { id: "b1", number: "121" })).toBe(false);
    expect(
      manifestProves(
        { ...manifest, artifact: { sha256: "" } },
        { id: "b1", number: "120" }
      )
    ).toBe(false);
  });

  test("bundle IDs and profiles are found by platform and certificate", () => {
    const bundles = {
      data: [
        {
          id: "mac",
          attributes: { identifier: "com.x", platform: "MAC_OS" },
        },
        {
          id: "any",
          attributes: { identifier: "com.y", platform: "UNIVERSAL" },
        },
      ],
    };
    expect(bundleIdFor(bundles, "com.x", "IOS")).toBeUndefined();
    expect(bundleIdFor(bundles, "com.x", "MAC_OS")).toBe("mac");
    expect(bundleIdFor(bundles, "com.y", "IOS")).toBe("any");
    expect(profileName(PLATFORMS.macos, "App", "ABCDEFGH12345678")).toBe(
      "Teak Apple macOS App 12345678"
    );
    expect(arrayHas("Array {\n    group.a\n    group.b\n}", "group.b")).toBe(
      true
    );
    expect(arrayHas("Array {\n    group.bb\n}", "group.b")).toBe(false);
  });

  test("export options sign by hand, with the installer only on the Mac", () => {
    const options = (platform: typeof PLATFORMS.ios) =>
      exportOptions({
        platform,
        signingIdentity: "Apple Distribution: T & Co",
        installerIdentity: "3rd Party Mac Developer Installer: T",
        profiles: { "com.praveenjuge.teak": "Teak App" },
      });
    expect(options(PLATFORMS.ios)).toContain(
      "<key>signingCertificate</key>\n\t<string>Apple Distribution: T &amp; Co</string>"
    );
    expect(options(PLATFORMS.ios)).not.toContain("installerSigningCertificate");
    expect(options(PLATFORMS.macos)).toContain("installerSigningCertificate");
    expect(options(PLATFORMS.ios)).toContain(
      "<key>com.praveenjuge.teak</key>\n\t\t<string>Teak App</string>"
    );
    expect(options(PLATFORMS.ios)).toContain(
      "<key>manageAppVersionAndBuildNumber</key>\n\t<false/>"
    );
  });

  test("a signed bundle carries its identity and production settings", () => {
    const info = {
      bundleId: "com.praveenjuge.teak",
      version: "1.2.3",
      buildNumber: "120",
      appApiUrl: "https://teakvault.com/api",
      environment: "production",
      posthogToken: "phc_x",
    };
    const app = {
      bundleId: "com.praveenjuge.teak",
      version: "1.2.3",
      buildNumber: "120",
    };
    expect(bundleProblem(info, app)).toBeUndefined();
    expect(bundleProblem({ ...info, buildNumber: "119" }, app)).toContain(
      "identity mismatch"
    );
    expect(
      bundleProblem({ ...info, environment: "development" }, app)
    ).toContain("production runtime configuration");
    expect(bundleProblem({ ...info, posthogToken: undefined }, app)).toContain(
      "no TeakPostHogToken"
    );
    const widgets = { ...app, bundleId: "com.praveenjuge.teak.widgets" };
    expect(
      bundleProblem({ ...info, bundleId: widgets.bundleId }, widgets)
    ).toContain("must not carry TeakPostHogToken");
    expect(
      bundleProblem(
        { ...info, bundleId: widgets.bundleId, posthogToken: undefined },
        widgets
      )
    ).toBeUndefined();
  });

  test("the handoff must match the package exactly", () => {
    const expected = {
      version: "1.2.3",
      platform: "IOS",
      buildNumber: "120",
      fileName: "Teak-1.2.3-ios.ipa",
      sha256: "abc",
    };
    expect(handoffProblem(expected, expected)).toBeUndefined();
    expect(handoffProblem({ ...expected, sha256: "abd" }, expected)).toBe(
      "Signed package handoff digest mismatch."
    );
    expect(
      handoffProblem({ ...expected, buildNumber: "121" }, expected)
    ).toContain("buildNumber");
  });

  test("review details copy contacts and notes, never demo credentials", () => {
    const source = {
      data: {
        attributes: {
          contactFirstName: "Ada",
          contactEmail: "a@example.com",
          notes: "",
          demoAccountRequired: false,
        },
      },
    };
    expect(reviewDetailsArgs(source, "v1")).toEqual({
      args: [
        "review",
        "details-create",
        "--version-id",
        "v1",
        "--contact-first-name",
        "Ada",
        "--contact-email",
        "a@example.com",
        "--demo-account-required=false",
      ],
    });
    expect(
      reviewDetailsArgs(
        { data: { attributes: { demoAccountRequired: true } } },
        "v1"
      )
    ).toEqual({ problem: expect.stringContaining("demo credentials") });
  });

  test("the age rating goes on the app info in flight", () => {
    const infos = {
      data: [
        { id: "live", attributes: { state: "READY_FOR_DISTRIBUTION" } },
        { id: "next", attributes: { state: "PREPARE_FOR_SUBMISSION" } },
      ],
    };
    expect(appInfoId(infos)).toBe("next");
    expect(appInfoId({ data: [infos.data[0]] })).toBe("live");
    expect(
      declaresNoSocialMedia({
        data: {
          attributes: { socialMedia: false, socialMediaAgeRestricted: false },
        },
      })
    ).toBe(true);
    expect(
      declaresNoSocialMedia({ data: { attributes: { socialMedia: false } } })
    ).toBe(false);
  });

  test("a submission must name the version and, when reused, the same build", () => {
    const reply = { buildId: "b1", submissionId: "s1", versionId: "v1" };
    expect(submitProblem(reply, "v1", undefined)).toBeUndefined();
    expect(submitProblem(reply, "v2", undefined)).toContain("didn't submit");
    expect(
      submitProblem({ ...reply, submissionId: "" }, "v1", undefined)
    ).toContain("didn't submit");
    expect(submitProblem(reply, "v1", "b0")).toContain("changed unexpectedly");
  });

  test("the status run checks main's version and every open release", () => {
    expect(versionsToCheck("1.0.5", true, "1.0.9", ["1.0.8"])).toEqual([
      "1.0.5",
    ]);
    expect(
      versionsToCheck(undefined, true, "1.0.9", ["1.0.8", "1.0.9"])
    ).toEqual(["1.0.8", "1.0.9"]);
    expect(versionsToCheck(undefined, false, "1.0.9", ["1.0.8"])).toEqual([
      "1.0.9",
    ]);
    expect(macReleaseRan(["Apple iOS 1.0.9 (release)"], "1.0.9")).toBe(false);
    expect(macReleaseRan(["Apple Mac 1.0.9 (release)"], "1.0.9")).toBe(true);
    expect(macReleaseRan(["Apple iOS + Mac 1.0.9 (release)"], "1.0.9")).toBe(
      true
    );
  });
});

layer(ScriptServices, { excludeTestServices: true })(
  "Apple release steps",
  (it) => {
    it.live("the distribution certificate is matched by its key", () =>
      Effect.gen(function* () {
        const dir = mkdtempSync(join(tmpdir(), "apple-cert-"));
        const certificate = (name: string) =>
          exec([
            "openssl",
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-keyout",
            join(dir, `${name}.key`),
            "-out",
            join(dir, `${name}.der`),
            "-outform",
            "DER",
            "-days",
            "1",
            "-subj",
            `/CN=Apple Distribution: ${name} (LW385M78LW)`,
          ]);
        yield* certificate("Ours");
        yield* certificate("Other");
        const ours = readFileSync(join(dir, "Ours.der"));
        const other = readFileSync(join(dir, "Other.der"));
        const hash = privateKeyHash(
          readFileSync(join(dir, "Ours.key"), "utf8")
        );
        expect(certificateKeyHash(ours)).toBe(hash);
        expect(commonName(ours)).toBe("Apple Distribution: Ours (LW385M78LW)");
        const rows = {
          data: [
            {
              id: "broken",
              attributes: { certificateContent: "bm90IGEgY2VydA==" },
            },
            {
              id: "other",
              attributes: { certificateContent: other.toString("base64") },
            },
            {
              id: "ours",
              attributes: { certificateContent: ours.toString("base64") },
            },
          ],
        };
        expect((yield* matchingCertificate(rows, hash))?.id).toBe("ours");
        expect(yield* matchingCertificate({ data: [rows.data[1]] }, hash)).toBe(
          undefined
        );
      })
    );

    it.live("the App Store Connect key is written for later steps", () =>
      Effect.gen(function* () {
        const dir = mkdtempSync(join(tmpdir(), "apple-key-"));
        const into = {
          outputs: {},
          summary: [],
          env: {} as Record<string, string>,
        };
        yield* ascKey(false).pipe(
          Effect.provide(Actions.memory(into)),
          withEnv({
            RUNNER_TEMP: dir,
            ASC_KEY_ID: "KEY1",
            ASC_ISSUER_ID: "issuer",
            APPLE_API_KEY_P8: "-----BEGIN PRIVATE KEY-----",
          })
        );
        expect(into.env.ASC_PRIVATE_KEY_PATH).toBe(
          join(dir, "AuthKey_KEY1.p8")
        );
        expect(readFileSync(join(dir, "AuthKey_KEY1.p8"), "utf8")).toBe(
          "-----BEGIN PRIVATE KEY-----"
        );
        const missing = yield* ascKey(false).pipe(
          Effect.provide(Actions.memory(into)),
          withEnv({ RUNNER_TEMP: dir, ASC_KEY_ID: "KEY1" }),
          Effect.flip
        );
        expect(missing.message).toContain("ASC_ISSUER_ID APPLE_API_KEY_P8");
      })
    );

    it.live(
      "a dry run plans the release without changing App Store Connect",
      () =>
        Effect.gen(function* () {
          const outputs: Record<string, string> = {};
          const summary: string[] = [];
          const calls: string[][] = [];
          yield* state().pipe(
            Effect.provide(
              Layer.merge(
                Actions.memory({ outputs, summary }),
                fakeAsc(
                  () => ({
                    data: [
                      {
                        id: "old",
                        attributes: {
                          versionString: "1.2.2",
                          appVersionState: "READY_FOR_DISTRIBUTION",
                        },
                      },
                    ],
                  }),
                  calls
                )
              )
            ),
            withEnv({
              PLATFORM: "IOS",
              VERSION: "1.2.3",
              ASC_APP_ID: "6756574989",
              DRY_RUN: "true",
            })
          );
          expect(outputs).toEqual({
            target_id: "",
            target_state: "",
            source_version: "1.2.2",
            mutate: "false",
          });
          expect(calls).toHaveLength(1);
          expect(summary.join("\n")).toContain("### iOS dry run");
        })
    );

    it.live("a release no Mac was free for starts again from its tag", () =>
      Effect.gen(function* () {
        const started = (attempt: number, latest = "v1.2.3") =>
          Effect.gen(function* () {
            const runs: (readonly string[])[] = [];
            const exit = yield* Effect.exit(
              retry().pipe(
                Effect.provide(
                  Layer.mergeAll(
                    Actions.memory({ outputs: {}, summary: [] }),
                    fakeGh((args) => {
                      if (args[0] === "workflow") {
                        runs.push(args);
                      }
                      return { status: 0, stdout: `${latest}\n` };
                    })
                  )
                ),
                withEnv({
                  ATTEMPT: String(attempt),
                  PLATFORMS: "macos",
                  VERSION: "1.2.3",
                })
              )
            );
            return { ok: exit._tag === "Success", runs };
          });
        const first = yield* started(1);
        expect(first.runs).toHaveLength(1);
        expect(first.runs[0]?.join(" ")).toBe(
          "workflow run apple-release.yml --ref v1.2.3 -f version=1.2.3 -f platforms=macos -f dry_run=false -f attempt=2"
        );
        // It gives up in the open, and never starts a replaced version.
        expect(yield* started(MAX_ATTEMPTS)).toEqual({ ok: false, runs: [] });
        expect(yield* started(Number.NaN)).toEqual({ ok: false, runs: [] });
        expect(yield* started(1, "v1.2.4")).toEqual({ ok: true, runs: [] });
      })
    );

    it.live("only a build no Mac took is tried again", () =>
      Effect.sync(() => {
        const workflow = Bun.YAML.parse(
          readFileSync(
            join(
              import.meta.dir,
              "../../../.github/workflows/apple-release.yml"
            ),
            "utf8"
          )
        ) as {
          jobs: Record<
            string,
            { if?: string; needs?: unknown; permissions?: unknown }
          >;
          on: { workflow_dispatch: { inputs: Record<string, unknown> } };
        };
        expect(workflow.on.workflow_dispatch.inputs.attempt).toMatchObject({
          default: "1",
        });
        const job = workflow.jobs.retry;
        expect(job?.needs).toBe("build");
        expect(job?.permissions).toMatchObject({ actions: "write" });
        for (const condition of [
          "!cancelled()",
          "inputs.dry_run == false",
          "needs.build.result == 'cancelled'",
        ]) {
          expect(job?.if).toContain(condition);
        }
      })
    );

    it.live("a new build takes the next number across both platforms", () =>
      Effect.gen(function* () {
        const outputs: Record<string, string> = {};
        const builds = (versions: string[]) => ({
          data: versions.map((version) => ({ attributes: { version } })),
        });
        yield* buildNumber().pipe(
          Effect.provide(
            Layer.mergeAll(
              Actions.memory({ outputs, summary: [] }),
              fakeGh(() => ({ status: 1 })),
              fakeAsc((args) => {
                if (has(args, "--processing-state")) {
                  return { data: [] };
                }
                if (has(args, "next-build-number")) {
                  return { nextBuildNumber: 118 };
                }
                return has(args, "IOS")
                  ? builds(["110", "119"])
                  : builds(["120"]);
              })
            )
          ),
          withEnv({
            PLATFORM: "MAC_OS",
            VERSION: "1.2.3",
            ASC_APP_ID: "6756574989",
            RUNNER_TEMP: tmpdir(),
          })
        );
        expect(outputs).toEqual({
          reuse: "false",
          build_id: "",
          build_number: "121",
        });
      })
    );

    it.live("a VALID build the manifest proves is reused", () =>
      Effect.gen(function* () {
        const outputs: Record<string, string> = {};
        const dir = mkdtempSync(join(tmpdir(), "apple-reuse-"));
        yield* buildNumber().pipe(
          Effect.provide(
            Layer.mergeAll(
              Actions.memory({ outputs, summary: [] }),
              fakeGh((args) => {
                writeFileSync(
                  args[args.indexOf("--output") + 1] ?? "",
                  JSON.stringify({
                    build: { id: "b7", number: "120" },
                    artifact: { sha256: "abc" },
                  })
                );
                return { status: 0 };
              }),
              fakeAsc(() => ({
                data: [{ id: "b7", attributes: { version: "120" } }],
              }))
            )
          ),
          withEnv({
            PLATFORM: "IOS",
            VERSION: "1.2.3",
            ASC_APP_ID: "6756574989",
            RUNNER_TEMP: dir,
          })
        );
        expect(outputs).toEqual({
          reuse: "true",
          build_id: "b7",
          build_number: "120",
        });
      })
    );

    it.live("the build state reaches the submit job intact", () =>
      Effect.gen(function* () {
        const dir = mkdtempSync(join(tmpdir(), "apple-state-"));
        const values = {
          RUNNER_TEMP: dir,
          VERSION: "1.2.3",
          PLATFORM: "IOS",
          MUTATE: "true",
          REUSE: "false",
          BUILD_NUMBER: "121",
          TARGET_ID: "v1",
        };
        yield* recordState().pipe(withEnv(values));
        const outputs: Record<string, string> = {};
        yield* readState().pipe(
          Effect.provide(Actions.memory({ outputs, summary: [] })),
          withEnv(values)
        );
        expect(outputs).toEqual({
          mutate: "true",
          reuse: "false",
          build_id: "",
          build_number: "121",
          source_version: "",
          target_id: "v1",
          target_state: "",
        });
        const wrong = yield* readState().pipe(
          Effect.provide(Actions.memory({ outputs, summary: [] })),
          withEnv({ ...values, PLATFORM: "MAC_OS" }),
          Effect.flip
        );
        expect(wrong.message).toContain("isn't for MAC_OS 1.2.3");
      })
    );

    it.live("a new version gets review details from the last live one", () =>
      Effect.gen(function* () {
        const outputs: Record<string, string> = {};
        const calls: string[][] = [];
        yield* appStoreVersion().pipe(
          Effect.provide(
            Layer.merge(
              Actions.memory({ outputs, summary: [] }),
              fakeAsc((args) => {
                if (has(args, "create")) {
                  return { data: { id: "new" } };
                }
                if (has(args, "details-for-version", "new")) {
                  return new AscFailed({ message: "not found" });
                }
                if (has(args, "details-for-version", "src")) {
                  return {
                    data: {
                      attributes: { contactFirstName: "Ada", notes: "Hi" },
                    },
                  };
                }
                if (has(args, "list", "1.2.2")) {
                  return { data: [{ id: "src" }] };
                }
                return {};
              }, calls)
            )
          ),
          withEnv({
            PLATFORM: "IOS",
            VERSION: "1.2.3",
            ASC_APP_ID: "6756574989",
            SOURCE_VERSION: "1.2.2",
          })
        );
        expect(outputs).toEqual({ id: "new" });
        expect(calls[0]).toContain("--copy-metadata-from");
        expect(calls.at(-1)).toEqual([
          "review",
          "details-create",
          "--version-id",
          "new",
          "--contact-first-name",
          "Ada",
          "--notes",
          "Hi",
          "--demo-account-required=false",
        ]);
      })
    );

    it.live("the age rating is edited only when it's missing", () =>
      Effect.gen(function* () {
        let declared = false;
        const calls: string[][] = [];
        const asc = fakeAsc((args) => {
          if (has(args, "info")) {
            return { data: [{ id: "info1", attributes: {} }] };
          }
          if (has(args, "edit")) {
            declared = true;
            return {};
          }
          return {
            data: {
              attributes: {
                socialMedia: !declared,
                socialMediaAgeRestricted: false,
              },
            },
          };
        }, calls);
        const run = ageRating().pipe(
          Effect.provide(asc),
          withEnv({ PLATFORM: "IOS", ASC_APP_ID: "6756574989" })
        );
        yield* run;
        expect(calls.filter((args) => has(args, "edit"))).toHaveLength(1);
        yield* run;
        expect(calls.filter((args) => has(args, "edit"))).toHaveLength(1);
      })
    );

    it.live("the proof becomes the release manifest", () =>
      Effect.gen(function* () {
        const dir = mkdtempSync(join(tmpdir(), "apple-prove-"));
        const ghCalls: string[][] = [];
        const summary: string[] = [];
        const fixture = (name: string) =>
          JSON.parse(
            readFileSync(
              join(import.meta.dir, "../../fixtures/apple-release", name),
              "utf8"
            )
          );
        yield* prove().pipe(
          Effect.provide(
            Layer.mergeAll(
              Actions.memory({ outputs: {}, summary }),
              fakeGh(
                (args) =>
                  args[1] === "view"
                    ? { status: 0, stdout: '{"assets":[]}' }
                    : { status: 0 },
                ghCalls
              ),
              fakeAsc((args) => {
                if (has(args, "versions", "list")) {
                  return fixture("waiting-ios-version-list.json");
                }
                if (has(args, "versions", "view")) {
                  return fixture("waiting-ios-version-view.json");
                }
                return has(args, "builds")
                  ? fixture("waiting-ios-build.json")
                  : fixture("waiting-ios-submission.json");
              })
            )
          ),
          withEnv({
            PLATFORM: "IOS",
            VERSION: "1.0.61",
            ASC_APP_ID: "6756574989",
            ASC_VERSION: "5.14.0",
            MUTATE: "true",
            REUSE: "false",
            VERSION_ID: "ios-version-61",
            BUILD_ID: "ios-build-65",
            BUILD_NUMBER: "65",
            SUBMISSION_ID: "ios-submission-61",
            PACKAGE_SHA: "abc",
            RUNNER_TEMP: dir,
            GITHUB_SHA: "deadbeef",
            GITHUB_SERVER_URL: "https://github.com",
            GITHUB_REPOSITORY: "praveenjuge/teak",
            GITHUB_RUN_ID: "42",
          })
        );
        const manifest = JSON.parse(
          readFileSync(
            join(dir, "teak-apple-ios-1.0.61-app-store.json"),
            "utf8"
          )
        );
        expect(manifest).toMatchObject({
          tag: "v1.0.61",
          build: { id: "ios-build-65", number: "65" },
          submission: { id: "ios-submission-61" },
          artifact: { name: "Teak-1.0.61-ios.ipa", sha256: "abc" },
          workflow: "https://github.com/praveenjuge/teak/actions/runs/42",
        });
        expect(ghCalls.at(-1)?.slice(0, 3)).toEqual([
          "release",
          "upload",
          "v1.0.61",
        ]);
        expect(summary.join("\n")).toContain("WAITING_FOR_REVIEW");
      })
    );

    it.live("the storefront version comes from Apple's lookup", () =>
      Effect.gen(function* () {
        const urls: string[] = [];
        const lookup = (body: unknown) =>
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) => {
              urls.push(request.url);
              return Effect.succeed(
                HttpClientResponse.fromWeb(request, Response.json(body))
              );
            })
          );
        expect(
          yield* storefrontVersion("123").pipe(
            Effect.provide(lookup({ results: [{ version: "1.0.9" }] }))
          )
        ).toBe("1.0.9");
        expect(
          yield* storefrontVersion("123").pipe(
            Effect.provide(lookup({ results: [] }))
          )
        ).toBe("NOT_LIVE");
        expect(urls[0]).toContain("itunes.apple.com/lookup");
      })
    );
  }
);
