import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  describe,
  expect,
  it,
  layer,
  test,
} from "@teak/shared/testing/effectTest";
import { Effect, Layer, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import { ScriptServices } from "../lib/runtime.ts";
import {
  genericReleaseNotes,
  limits,
  loadConfig,
  PlayApi,
  publish,
  releaseNotesFor,
  signedAssertion,
  uploadSession,
} from "./play-publish.ts";

interface FakeRelease {
  name?: string;
  releaseNotes?: { language: string; text: string }[];
  status: string;
  versionCodes: string[];
}

interface FakeBundle {
  sha256: string;
  versionCode: number;
}

type ImageHashes = Record<string, { id?: string; sha256: string }[]>;

const repoRoot = path.resolve(import.meta.dir, "../..");
const config = await Effect.runPromise(
  loadConfig(repoRoot).pipe(Effect.provide(ScriptServices))
);
const sha256 = (bytes: Uint8Array) =>
  Bun.CryptoHasher.hash("sha256", bytes, "hex");
const imageHashes: ImageHashes = Object.fromEntries(
  config.imageSets.map(({ type, files }) => [
    type,
    files.map((file) => ({ id: file, sha256: sha256(fs.readFileSync(file)) })),
  ])
);

function fakePlay({
  production = [],
  bundles = [],
  listing = config.listing,
  images = imageHashes,
}: {
  bundles?: FakeBundle[];
  images?: ImageHashes;
  listing?: typeof config.listing;
  production?: FakeRelease[];
} = {}) {
  const state = {
    tracks: { production, internal: [] } as Record<string, FakeRelease[]>,
    bundles: [...bundles],
    listing: { ...listing },
    images: structuredClone(images),
    calls: [] as string[],
    committed: [] as { behavior: string | null; edit: string }[],
    deleted: [] as string[],
  };
  let edits = 0;
  const json = (body: unknown, status = 200, headers = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json", ...headers },
    });
  const respond = (request: Request, body: string) => {
    const url = new URL(request.url);
    const method = request.method;
    const route = url.pathname.replace(
      /^\/(upload\/)?androidpublisher\/v3\/applications\/com\.praveenjuge\.teak\//,
      ""
    );
    state.calls.push(`${method} ${route}${url.search}`);
    if (url.hostname === "upload.session.googleapis.com") {
      const target = url.searchParams.get("target");
      if (target === "bundles") {
        state.bundles.push({ versionCode: 1_000_093, sha256: "abc" });
        return json({ versionCode: 1_000_093, sha256: "abc" });
      }
      return json({ deobfuscationFile: { symbolType: "proguard" } });
    }
    if (url.searchParams.get("uploadType") === "resumable") {
      const target = route.endsWith("/bundles") ? "bundles" : "mapping";
      return new Response(null, {
        status: 200,
        headers: {
          location: `https://upload.session.googleapis.com/s?target=${target}`,
        },
      });
    }
    if (method === "POST" && route === "edits") {
      edits += 1;
      return json({ id: `edit-${edits}` });
    }
    const [, edit, rest = ""] = /^edits\/([^/:]+)(.*)$/.exec(route) ?? [];
    if (method === "DELETE" && rest === "") {
      state.deleted.push(edit);
      return json({});
    }
    if (rest === ":validate") {
      return json({ id: edit });
    }
    if (rest === ":commit") {
      state.committed.push({
        edit,
        behavior: url.searchParams.get("changesInReviewBehavior"),
      });
      return json({ id: edit });
    }
    if (rest === "/bundles") {
      return json({
        bundles: state.bundles,
      });
    }
    const track = /^\/tracks\/(\w+)$/.exec(rest)?.[1];
    if (track) {
      if (method === "PUT") {
        state.tracks[track] = JSON.parse(body).releases;
      }
      return json({ track, releases: state.tracks[track] });
    }
    if (rest === "/listings/en-US") {
      if (method === "PATCH") {
        state.listing = JSON.parse(body);
      }
      return json(state.listing);
    }
    const imageType = /^\/listings\/en-US\/(\w+)$/.exec(rest)?.[1];
    if (imageType) {
      if (method === "DELETE") {
        state.images[imageType] = [];
        return json({});
      }
      if (method === "POST") {
        state.images[imageType].push({ sha256: "uploaded" });
        return json({ image: {} });
      }
      return json({ images: state.images[imageType] });
    }
    return json(
      { error: { message: `No fake route for ${method} ${route}` } },
      404
    );
  };
  const fetch = (input: string | URL | Request, init?: RequestInit) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const request = new Request(input, init);
        return respond(request, yield* Effect.promise(() => request.text()));
      })
    );
  return {
    state,
    layer: PlayApi.layer({
      token: Redacted.make("t"),
      packageName: config.packageName,
    }).pipe(
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(
        Layer.succeed(FetchHttpClient.Fetch, fetch as typeof globalThis.fetch)
      ),
      Layer.merge(ScriptServices)
    ),
  };
}

const run = (
  play: ReturnType<typeof fakePlay>,
  overrides: Partial<Parameters<typeof publish>[0]> = {}
) =>
  publish({
    config,
    version: "1.0.93",
    bundle: Buffer.from("aab"),
    mapping: Buffer.from("map"),
    releaseNotes: "Notes",
    dryRun: false,
    log: () => Effect.void,
    ...overrides,
  }).pipe(Effect.provide(play.layer));

const runFailure = (
  play: ReturnType<typeof fakePlay>,
  overrides: Partial<Parameters<typeof publish>[0]> = {}
) =>
  publish({
    config,
    version: "1.0.93",
    bundle: Buffer.from("aab"),
    mapping: Buffer.from("map"),
    releaseNotes: "Notes",
    dryRun: false,
    log: () => Effect.void,
    ...overrides,
  }).pipe(
    Effect.flip,
    Effect.map((error) => error.message),
    Effect.provide(play.layer)
  );

const notes = (override: string | undefined, whatsNew: string | undefined) =>
  Effect.runSync(
    releaseNotesFor(override, { whatsNew }).pipe(
      Effect.catch((error) => Effect.succeed(`failed: ${error.message}`))
    )
  );

describe("Play store config", () => {
  test("the committed config fits Play's limits and every image exists", () => {
    expect(config.packageName).toBe("com.praveenjuge.teak");
    for (const field of [
      "title",
      "shortDescription",
      "fullDescription",
    ] as const) {
      expect(config.listing[field].length).toBeLessThanOrEqual(limits[field]);
    }
    expect(config.imageSets.map(({ type }) => type)).toEqual([
      "icon",
      "featureGraphic",
      "phoneScreenshots",
    ]);
  });

  test("release notes: the run's override, then whatsNew, then the generic note", () => {
    expect(notes(" Run note ", "Config")).toBe("Run note");
    expect(notes("", " Config ")).toBe("Config");
    expect(notes(undefined, "  ")).toBe(genericReleaseNotes);
    expect(notes("x".repeat(501), undefined)).toContain("Play allows 500");
  });
});

describe("Play publish", () => {
  it.live(
    "uploads, points both tracks at the version, and commits replacing any review",
    () =>
      Effect.gen(function* () {
        const play = fakePlay({
          production: [{ status: "completed", versionCodes: ["1000092"] }],
        });
        const result = yield* run(play);
        expect(result.committed).toBe(true);
        expect(play.state.committed).toEqual([
          { edit: "edit-1", behavior: "CANCEL_IN_REVIEW_AND_SUBMIT" },
        ]);
        for (const track of ["internal", "production"]) {
          expect(play.state.tracks[track]).toEqual([
            {
              name: "1.0.93",
              versionCodes: ["1000093"],
              status: "completed",
              releaseNotes: [{ language: "en-US", text: "Notes" }],
            },
          ]);
        }
        expect(play.state.calls).toContain(
          "POST edits/edit-1/apks/1000093/deobfuscationFiles/proguard?uploadType=resumable"
        );
        expect(play.state.deleted).toEqual([]);
      })
  );

  it.live("never moves production backwards on a rerun of an older tag", () =>
    Effect.gen(function* () {
      const play = fakePlay({
        production: [{ status: "completed", versionCodes: ["1000094"] }],
      });
      const result = yield* run(play);
      expect(result).toMatchObject({
        skipped: true,
        productionVersionCode: 1_000_094,
      });
      expect(play.state.committed).toEqual([]);
      expect(play.state.deleted).toEqual(["edit-1"]);
      expect(play.state.calls.some((call) => call.includes("uploadType"))).toBe(
        false
      );
    })
  );

  it.live(
    "refuses a different bundle Play already has for the version code",
    () =>
      Effect.gen(function* () {
        const play = fakePlay({
          bundles: [{ versionCode: 1_000_093, sha256: "someone-elses-build" }],
        });
        expect(yield* runFailure(play)).toContain(
          "different bundle with version code 1000093"
        );
        expect(play.state.calls.some((call) => call.includes("proguard"))).toBe(
          false
        );
        expect(play.state.committed).toEqual([]);
      })
  );

  it.live(
    "a dry run validates and throws the edit away without committing",
    () =>
      Effect.gen(function* () {
        const play = fakePlay();
        const result = yield* run(play, { dryRun: true });
        expect(result.dryRun).toBe(true);
        expect(play.state.calls).toContain("POST edits/edit-1:validate");
        expect(play.state.committed).toEqual([]);
        expect(play.state.deleted).toEqual(["edit-1"]);
      })
  );

  it.live("rejects a bundle whose version code isn't the release's", () =>
    Effect.gen(function* () {
      const play = fakePlay();
      expect(yield* runFailure(play, { version: "1.0.94" })).toContain(
        "version code 1000093, not 1000094"
      );
      expect(play.state.deleted).toEqual(["edit-1"]);
    })
  );
});

layer(ScriptServices, { excludeTestServices: true })((it) => {
  describe("Play sign-in", () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    const serviceAccount = {
      client_email: "teak-play-publisher@example.iam.gserviceaccount.com",
      private_key: String(privateKey.export({ type: "pkcs8", format: "pem" })),
      token_uri: "https://oauth2.googleapis.com/token",
    };

    it.effect("signs an RS256 assertion for the androidpublisher scope", () =>
      Effect.gen(function* () {
        const token = yield* signedAssertion(serviceAccount, 1000);
        const [header, claims, signature] = Redacted.value(token).split(".");
        expect(
          crypto.verify(
            "RSA-SHA256",
            Buffer.from(`${header}.${claims}`),
            publicKey,
            Buffer.from(signature, "base64url")
          )
        ).toBe(true);
        expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual(
          {
            alg: "RS256",
            typ: "JWT",
          }
        );
        expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual(
          {
            iss: serviceAccount.client_email,
            scope: "https://www.googleapis.com/auth/androidpublisher",
            aud: "https://oauth2.googleapis.com/token",
            iat: 1000,
            exp: 4600,
          }
        );
      })
    );

    it.effect("refuses a key that points its token exchange elsewhere", () =>
      Effect.gen(function* () {
        const error = yield* signedAssertion(
          { ...serviceAccount, token_uri: "https://example.com/token" },
          1
        ).pipe(Effect.flip);
        expect(error.message).toContain("token_uri");
      })
    );

    test("only sends the token to Google upload hosts", () => {
      expect(
        uploadSession("https://androidpublisher.googleapis.com/upload/x")
      ).not.toBeNull();
      expect(uploadSession("https://evil.example.com/upload")).toBeNull();
      expect(
        uploadSession("https://googleapis.com.evil.example/upload")
      ).toBeNull();
      expect(
        uploadSession("http://androidpublisher.googleapis.com/upload")
      ).toBeNull();
      expect(uploadSession(null)).toBeNull();
    });
  });
});
