// Publishes one Teak Android release to Google Play: the signed bundle and its
// R8 mapping to the internal and production tracks, plus the store listing
// from apps/android/store/store.config.json. android-release.yml runs it.
//   bun --no-env-file scripts/release/play-publish.ts publish --version <x.y.z> \
//     --bundle <aab> --mapping <mapping.txt> --dry-run <true|false> \
//     [--proof <out.json>] [--error-file <out.txt>]
// PLAY_SERVICE_ACCOUNT_JSON holds the service account key; RELEASE_NOTES
// overrides whatsNew for this run.
import path from "node:path";
import {
  Clock,
  Console,
  Context,
  Data,
  Effect,
  FileSystem,
  Layer,
  Redacted,
  Ref,
  Schema,
} from "effect";
import { Digest } from "effect/crypto";
import {
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http";
import { Jwk, Jwt } from "effect/jose";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { sanitizeAscOutput } from "./apple-release-issue.ts";
import {
  errorMessage,
  parseArguments,
  pollUntil,
  required,
} from "./release-cli.ts";
import { releaseVersion } from "./release-version.ts";

/** A release this script refuses to publish, or a store config it refuses. */
export class PlayPublishFailed extends Data.TaggedError("PlayPublishFailed")<{
  readonly message: string;
}> {}

/** A Play Developer API or Google sign-in call that failed. */
export class PlayCallFailed extends Data.TaggedError("PlayCallFailed")<{
  readonly message: string;
  /** The HTTP status, when Play answered. */
  readonly status?: number;
}> {}

const StoreListing = Schema.Struct({
  fullDescription: Schema.String,
  shortDescription: Schema.String,
  title: Schema.String,
});

type StoreListing = typeof StoreListing.Type;

/** apps/android/store/store.config.json */
const StoreConfig = Schema.Struct({
  graphics: Schema.optional(
    Schema.Struct({
      featureGraphic: Schema.optional(Schema.String),
      icon: Schema.optional(Schema.String),
    })
  ),
  listing: Schema.optional(
    Schema.Struct({
      fullDescription: Schema.optional(Schema.String),
      shortDescription: Schema.optional(Schema.String),
      title: Schema.optional(Schema.String),
    })
  ),
  locale: Schema.String,
  packageName: Schema.String,
  screenshots: Schema.optional(
    Schema.Struct({ phone: Schema.optional(Schema.Array(Schema.String)) })
  ),
  whatsNew: Schema.String,
});

type StoreConfig = typeof StoreConfig.Type;

export interface ImageSet {
  files: string[];
  type: string;
}

export type PlayConfig = StoreConfig & {
  imageSets: ImageSet[];
  listing: StoreListing;
};

const VersionCode = Schema.Union([Schema.Number, Schema.String]);

const PlayRelease = Schema.Struct({
  name: Schema.optional(Schema.String),
  releaseNotes: Schema.optional(
    Schema.Array(
      Schema.Struct({
        language: Schema.optional(Schema.String),
        text: Schema.optional(Schema.String),
      })
    )
  ),
  status: Schema.optional(Schema.String),
  versionCodes: Schema.optional(Schema.Array(VersionCode)),
});

type PlayRelease = typeof PlayRelease.Type;

/** The fields of Play Developer API replies this script reads. */
const PlayReply = Schema.StructWithRest(
  Schema.Struct({
    bundles: Schema.optional(
      Schema.Array(
        Schema.Struct({
          sha256: Schema.optional(Schema.String),
          versionCode: Schema.optional(VersionCode),
        })
      )
    ),
    id: Schema.optional(Schema.String),
    images: Schema.optional(
      Schema.Array(Schema.Struct({ sha256: Schema.optional(Schema.String) }))
    ),
    releases: Schema.optional(Schema.Array(PlayRelease)),
    sha256: Schema.optional(Schema.String),
    versionCode: Schema.optional(VersionCode),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)]
);

export type PlayReply = typeof PlayReply.Type;

type Method = "DELETE" | "GET" | "PATCH" | "POST" | "PUT";

/** The Play Developer API for one app, signed in. */
export class PlayApi extends Context.Service<
  PlayApi,
  {
    readonly call: (
      method: Method,
      route: string,
      options?: { body?: unknown; query?: Record<string, string> }
    ) => Effect.Effect<PlayReply, PlayCallFailed>;
    readonly upload: (
      route: string,
      bytes: Uint8Array,
      contentType: string,
      options?: { resumable?: boolean }
    ) => Effect.Effect<PlayReply, PlayCallFailed>;
  }
>()("@teak/scripts/release/PlayApi") {
  /** Play for `packageName`, authorized with `token`. */
  static readonly layer = ({
    packageName,
    token,
  }: {
    packageName: string;
    token: Redacted.Redacted<string>;
  }) =>
    Layer.effect(
      PlayApi,
      Effect.gen(function* () {
        const http = (yield* HttpClient.HttpClient).pipe(
          HttpClient.mapRequest(
            HttpClientRequest.bearerToken(Redacted.value(token))
          )
        );
        const app = `applications/${encodeURIComponent(packageName)}`;
        const send = (request: HttpClientRequest.HttpClientRequest) =>
          http
            .execute(request)
            .pipe(
              Effect.mapError(
                (error) => new PlayCallFailed({ message: error.message })
              )
            );
        const reply = (
          response: HttpClientResponse.HttpClientResponse,
          what: string
        ) =>
          response.text.pipe(
            Effect.flatMap((text) =>
              Schema.decodeUnknownEffect(Schema.fromJsonString(PlayReply))(
                text || "{}"
              )
            ),
            Effect.mapError(
              (error) =>
                new PlayCallFailed({
                  message: `Play API ${what} answered an unexpected reply: ${error.message}`,
                })
            )
          );

        const call = Effect.fnUntraced(function* (
          method: Method,
          route: string,
          {
            body,
            query,
          }: { body?: unknown; query?: Record<string, string> } = {}
        ) {
          const request = HttpClientRequest.make(method)(
            `${apiRoot}/${app}/${route}`,
            { urlParams: query }
          );
          const response = yield* send(
            body ? HttpClientRequest.bodyJsonUnsafe(request, body) : request
          );
          if (response.status >= 300) {
            return yield* playError(response, `${method} ${route}`);
          }
          return yield* reply(response, `${method} ${route}`);
        });

        /** One resumable upload: start a session, then send the bytes to it. */
        const resumableUpload = Effect.fnUntraced(function* (
          route: string,
          bytes: Uint8Array,
          contentType: string
        ) {
          const start = yield* send(
            HttpClientRequest.post(`${uploadRoot}/${app}/${route}`, {
              urlParams: { uploadType: "resumable" },
              headers: {
                "X-Upload-Content-Type": contentType,
                "X-Upload-Content-Length": String(bytes.length),
              },
            })
          );
          if (start.status >= 300) {
            return yield* playError(start, `start upload ${route}`);
          }
          const session = uploadSession(start.headers.location ?? null);
          if (!session) {
            return yield* new PlayCallFailed({
              message: `Play didn't return an upload session for ${route}.`,
            });
          }
          const response = yield* send(
            HttpClientRequest.put(session).pipe(
              HttpClientRequest.bodyUint8Array(bytes, contentType)
            )
          );
          if (response.status >= 300) {
            return yield* new UploadSessionFailed({
              failure: yield* playError(response, `upload ${route}`).pipe(
                Effect.flip
              ),
            });
          }
          return yield* reply(response, `upload ${route}`);
        });

        const upload = Effect.fnUntraced(function* (
          route: string,
          bytes: Uint8Array,
          contentType: string,
          { resumable = false }: { resumable?: boolean } = {}
        ) {
          if (!resumable) {
            const response = yield* send(
              HttpClientRequest.post(`${uploadRoot}/${app}/${route}`, {
                urlParams: { uploadType: "media" },
              }).pipe(HttpClientRequest.bodyUint8Array(bytes, contentType))
            );
            if (response.status >= 300) {
              return yield* playError(response, `upload ${route}`);
            }
            return yield* reply(response, `upload ${route}`);
          }
          // A server error or an expired session (404, 410) starts a new
          // upload, three tries in all.
          return yield* resumableUpload(route, bytes, contentType).pipe(
            Effect.retry({
              times: 2,
              while: (error) =>
                error._tag === "UploadSessionFailed" &&
                retryableSession(error.failure.status),
            }),
            Effect.catchTag("UploadSessionFailed", (error) =>
              Effect.fail(error.failure)
            )
          );
        });

        return PlayApi.of({ call, upload });
      })
    );
}

/** The upload session refused the bytes. */
class UploadSessionFailed extends Data.TaggedError("UploadSessionFailed")<{
  readonly failure: PlayCallFailed;
}> {}

const retryableSession = (status: number | undefined) =>
  status !== undefined && (status >= 500 || status === 404 || status === 410);

const ServiceAccount = Schema.Struct({
  client_email: Schema.optional(Schema.String),
  private_key: Schema.optional(Schema.String),
  token_uri: Schema.optional(Schema.String),
});

type ServiceAccount = typeof ServiceAccount.Type;

export const configPath = "apps/android/store/store.config.json";
export const genericReleaseNotes =
  "Small fixes and polish to keep saving and organizing your ideas smooth and reliable.";
// Play Console's limits; the API doesn't publish them.
export const limits = {
  title: 30,
  shortDescription: 80,
  fullDescription: 4000,
  releaseNotes: 500,
};
export const releaseTracks = ["internal", "production"];
const apiRoot = "https://androidpublisher.googleapis.com/androidpublisher/v3";
const uploadRoot =
  "https://androidpublisher.googleapis.com/upload/androidpublisher/v3";
const tokenUrl = "https://oauth2.googleapis.com/token";
const scope = "https://www.googleapis.com/auth/androidpublisher";
// A rerun after a newer release must never move a track backwards.
const servingStatuses = new Set(["completed", "inProgress", "halted"]);

const refused = (message: string) => new PlayPublishFailed({ message });

/** Play's version code for a release version: 1.2.3 is 1002003. */
export const versionCodeFor = (version: string) =>
  Effect.fromResult(releaseVersion(version)).pipe(
    Effect.map(
      ({ major, minor, patch }) => major * 1_000_000 + minor * 1000 + patch
    ),
    Effect.mapError((error) => refused(error.message))
  );

/** The store config, checked against Play's limits, with its image files. */
export const loadConfig = Effect.fn("loadConfig")(function* (repoRoot: string) {
  const fs = yield* FileSystem.FileSystem;
  const config = yield* fs.readFileString(path.join(repoRoot, configPath)).pipe(
    Effect.flatMap(
      Schema.decodeUnknownEffect(Schema.fromJsonString(StoreConfig))
    ),
    Effect.mapError((error) => refused(`${configPath}: ${error.message}`))
  );
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(config.packageName)) {
    return yield* refused(`${configPath}: invalid packageName.`);
  }
  if (!/^[a-z]{2,3}(-[A-Z]{2})?$/.test(config.locale)) {
    return yield* refused(`${configPath}: invalid locale.`);
  }
  for (const field of [
    "title",
    "shortDescription",
    "fullDescription",
  ] as const) {
    const value = config.listing?.[field];
    if (typeof value !== "string" || value.trim() === "") {
      return yield* refused(`${configPath}: listing.${field} is required.`);
    }
    if (value.length > limits[field]) {
      return yield* refused(
        `${configPath}: listing.${field} is ${value.length} characters; Play allows ${limits[field]}.`
      );
    }
  }
  yield* releaseNotesFor("", config);
  const graphics = path.join(
    repoRoot,
    "apps/android/store/listing",
    config.locale,
    "graphics"
  );
  const phone = config.screenshots?.phone ?? [];
  if (phone.length === 1 || phone.length > 8) {
    return yield* refused(
      `${configPath}: Play takes 2 to 8 phone screenshots, not ${phone.length}.`
    );
  }
  const imageSets: ImageSet[] = [
    { type: "icon", files: [config.graphics?.icon] },
    { type: "featureGraphic", files: [config.graphics?.featureGraphic] },
    { type: "phoneScreenshots", files: phone },
  ]
    .map(({ type, files }) => ({
      type,
      files: files
        .filter((name): name is string => Boolean(name))
        .map((name) =>
          path.join(
            graphics,
            type === "phoneScreenshots" ? "phone-screenshots" : "",
            path.basename(name)
          )
        ),
    }))
    .filter(({ files }) => files.length > 0);
  for (const { files } of imageSets) {
    for (const file of files) {
      if (!(yield* fs.exists(file))) {
        return yield* refused(`${configPath}: missing image ${file}.`);
      }
    }
  }
  return {
    ...config,
    imageSets,
    listing: config.listing as StoreListing,
  } satisfies PlayConfig;
});

/** This run's release notes: its override, then whatsNew, then the generic note. */
export const releaseNotesFor = (
  override: string | undefined,
  config: { whatsNew?: string }
): Effect.Effect<string, PlayPublishFailed> => {
  const notes =
    String(override ?? "").trim() ||
    String(config.whatsNew ?? "").trim() ||
    genericReleaseNotes;
  return notes.length > limits.releaseNotes
    ? Effect.fail(
        refused(
          `Release notes are ${notes.length} characters; Play allows ${limits.releaseNotes}.`
        )
      )
    : Effect.succeed(notes);
};

const AssertionClaims = Schema.Struct({
  aud: Schema.String,
  exp: Schema.Number,
  iat: Schema.Number,
  iss: Schema.String,
  scope: Schema.String,
});

/** The RS256 JWT that trades the service account's key for an access token. */
export const signedAssertion = Effect.fn("signedAssertion")(
  function* (serviceAccount: ServiceAccount | undefined, nowSeconds: number) {
    if (!(serviceAccount?.client_email && serviceAccount.private_key)) {
      return yield* refused(
        "PLAY_SERVICE_ACCOUNT_JSON isn't a service account key."
      );
    }
    if ((serviceAccount.token_uri ?? tokenUrl) !== tokenUrl) {
      return yield* refused(
        `The service account's token_uri must be ${tokenUrl}.`
      );
    }
    const key = yield* Jwk.importPkcs8(
      Redacted.make(serviceAccount.private_key),
      "RS256"
    );
    return yield* Jwt.sign(
      AssertionClaims,
      {
        iss: serviceAccount.client_email,
        scope,
        aud: tokenUrl,
        iat: nowSeconds,
        exp: nowSeconds + 3600,
      },
      key,
      { typ: "JWT" }
    );
  },
  Effect.mapError((error) =>
    error._tag === "PlayPublishFailed"
      ? error
      : refused(`The service account's key can't sign JWTs: ${error.message}`)
  )
);

const TokenAnswer = Schema.Struct({
  access_token: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  error_description: Schema.optional(Schema.String),
});

/** Signs in as the service account; answers a Play access token. */
export const accessToken = Effect.fn("accessToken")(function* (
  serviceAccount: ServiceAccount
) {
  const now = yield* Clock.currentTimeMillis;
  const assertion = yield* signedAssertion(
    serviceAccount,
    Math.floor(now / 1000)
  );
  const http = yield* HttpClient.HttpClient;
  const response = yield* http
    .execute(
      HttpClientRequest.post(tokenUrl).pipe(
        HttpClientRequest.bodyUrlParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion: Redacted.value(assertion),
        })
      )
    )
    .pipe(
      Effect.mapError(
        (error) =>
          new PlayCallFailed({
            message: `Google sign-in for the service account failed: ${error.message}`,
          })
      )
    );
  const body = yield* response.json.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(TokenAnswer)),
    Effect.orElseSucceed(() => ({}) as typeof TokenAnswer.Type)
  );
  if (!(response.status < 300 && body.access_token)) {
    return yield* new PlayCallFailed({
      message: `Google sign-in for the service account failed (${response.status}): ${body.error_description ?? body.error ?? "no detail"}`,
      status: response.status,
    });
  }
  return Redacted.make(body.access_token);
});

const PlayErrorBody = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.optional(
      Schema.Struct({ message: Schema.optional(Schema.String) })
    ),
  })
);

/** Play's refusal, with its own message when it gave one. */
const playError = (
  response: HttpClientResponse.HttpClientResponse,
  what: string
) =>
  response.text.pipe(
    Effect.orElseSucceed(() => ""),
    Effect.flatMap((text) =>
      Schema.decodeUnknownEffect(PlayErrorBody)(text).pipe(
        Effect.map((body) => body.error?.message ?? text),
        Effect.orElseSucceed(() => text)
      )
    ),
    Effect.flatMap(
      (detail) =>
        new PlayCallFailed({
          message: `Play API ${what} failed (${response.status}): ${detail || "no detail"}`,
          status: response.status,
        })
    )
  );

// The bearer token only ever goes to Google's own upload hosts.
export function uploadSession(location: string | null) {
  try {
    const url = new URL(String(location));
    const googleHost =
      url.hostname === "googleapis.com" ||
      url.hostname.endsWith(".googleapis.com");
    return url.protocol === "https:" && googleHost ? url : null;
  } catch {
    return null;
  }
}

/** The lowercase hex SHA-256 of `bytes`, as Play reports it. */
export const sha256 = Effect.fnUntraced(function* (bytes: Uint8Array) {
  const digest = yield* Digest.Digest;
  return yield* digest.digestHex(Digest.sha256, bytes);
});

function highestServingCode(track: PlayReply) {
  let highest = 0;
  for (const release of track.releases ?? []) {
    if (!servingStatuses.has(release.status ?? "")) {
      continue;
    }
    for (const code of release.versionCodes ?? []) {
      highest = Math.max(highest, Number(code));
    }
  }
  return highest;
}

type Log = (line: string) => Effect.Effect<void>;

const syncImages = Effect.fnUntraced(function* (
  edit: string | undefined,
  locale: string,
  imageSet: ImageSet,
  log: Log
) {
  const play = yield* PlayApi;
  const fs = yield* FileSystem.FileSystem;
  const route = `edits/${edit}/listings/${locale}/${imageSet.type}`;
  const current = (yield* play.call("GET", route)).images ?? [];
  const files = yield* Effect.forEach(imageSet.files, (file) =>
    fs.readFile(file)
  );
  const wanted = yield* Effect.forEach(files, sha256);
  if (
    current.length === wanted.length &&
    current.every((image, index) => image.sha256 === wanted[index])
  ) {
    yield* log(`- ${imageSet.type}: unchanged (${wanted.length})`);
    return "unchanged";
  }
  yield* play.call("DELETE", route);
  for (const bytes of files) {
    yield* play.upload(route, bytes, "image/png");
  }
  yield* log(
    `- ${imageSet.type}: replaced ${current.length} with ${wanted.length}`
  );
  return "replaced";
});

const syncListing = Effect.fnUntraced(function* (
  edit: string | undefined,
  config: PlayConfig,
  log: Log
) {
  const play = yield* PlayApi;
  const route = `edits/${edit}/listings/${config.locale}`;
  const current: PlayReply = yield* play.call("GET", route).pipe(
    Effect.catchIf(
      (error) => error.status === 404,
      () => Effect.succeed({})
    )
  );
  const listing: Record<string, string> = { ...config.listing };
  const changed = Object.keys(listing).filter(
    (field) => (current[field] ?? "") !== listing[field]
  );
  if (changed.length === 0) {
    yield* log(`- Listing (${config.locale}): unchanged`);
    return [];
  }
  yield* play.call("PATCH", route, {
    body: { language: config.locale, ...config.listing },
  });
  for (const field of changed) {
    yield* log(
      `- Listing ${field}: changed\n\n  Play now:\n\n${quote(current[field])}\n\n  From the repo:\n\n${quote(listing[field])}\n`
    );
  }
  return changed;
});

function quote(value: unknown) {
  return String(value ?? "(empty)")
    .split("\n")
    .map((line) => `    > ${line}`)
    .join("\n");
}

export interface PublishResult {
  committed: boolean;
  dryRun?: boolean;
  images?: Record<string, string>;
  listingChanges?: string[];
  productionVersionCode?: number;
  releaseNotes?: string;
  skipped?: boolean;
  version: string;
  versionCode: number;
}

/**
 * One Play edit: guard against going backwards, upload the bundle (once per
 * version code) and mapping, sync the listing, point both tracks at this
 * version, validate, then commit or (dry run) throw the edit away. Committing
 * cancels any review in progress, so only the newest release is reviewed.
 */
export const publish = Effect.fn("publish")(function* ({
  config,
  version,
  bundle,
  mapping,
  releaseNotes,
  dryRun,
  log = Console.log,
}: {
  bundle: Uint8Array;
  config: PlayConfig;
  dryRun: boolean;
  log?: Log;
  mapping: Uint8Array;
  releaseNotes: string;
  version: string;
}) {
  const play = yield* PlayApi;
  const versionCode = yield* versionCodeFor(version);
  const edit = (yield* play.call("POST", "edits", { body: {} })).id;
  const committed = yield* Ref.make(false);
  const inEdit = Effect.gen(function* () {
    const production = yield* play.call(
      "GET",
      `edits/${edit}/tracks/production`
    );
    const highest = highestServingCode(production);
    if (highest >= versionCode && dryRun) {
      yield* log(
        `- Production already serves version code ${highest}; a real run would skip ${version}. Checking the rest anyway.`
      );
    } else if (highest >= versionCode) {
      yield* log(
        `Production already serves version code ${highest}, so ${version} (${versionCode}) isn't published.`
      );
      return {
        version,
        versionCode,
        skipped: true,
        committed: false,
        productionVersionCode: highest,
      } satisfies PublishResult;
    }

    const bundles =
      (yield* play.call("GET", `edits/${edit}/bundles`)).bundles ?? [];
    const existing = bundles.find(
      (item) => Number(item.versionCode) === versionCode
    );
    if (existing) {
      // The mapping only fits the exact bundle it came from.
      if (existing.sha256 !== (yield* sha256(bundle))) {
        return yield* refused(
          `Play already has a different bundle with version code ${versionCode}; its mapping wouldn't match. Ship the next patch version instead.`
        );
      }
      yield* log(`- Bundle ${versionCode}: already uploaded, reused`);
    } else {
      const uploaded = yield* play.upload(
        `edits/${edit}/bundles`,
        bundle,
        "application/octet-stream",
        { resumable: true }
      );
      if (Number(uploaded.versionCode) !== versionCode) {
        return yield* refused(
          `The bundle has version code ${uploaded.versionCode}, not ${versionCode}.`
        );
      }
      yield* log(
        `- Bundle ${versionCode}: uploaded (sha256 ${uploaded.sha256})`
      );
    }
    yield* play.upload(
      `edits/${edit}/apks/${versionCode}/deobfuscationFiles/proguard`,
      mapping,
      "application/octet-stream",
      { resumable: true }
    );
    yield* log("- R8 mapping: uploaded");

    const listingChanges = yield* syncListing(edit, config, log);
    const images: Record<string, string> = {};
    for (const imageSet of config.imageSets) {
      images[imageSet.type] = yield* syncImages(
        edit,
        config.locale,
        imageSet,
        log
      );
    }

    for (const track of releaseTracks) {
      yield* play.call("PUT", `edits/${edit}/tracks/${track}`, {
        body: {
          track,
          releases: [
            {
              name: version,
              versionCodes: [String(versionCode)],
              status: "completed",
              releaseNotes: [{ language: config.locale, text: releaseNotes }],
            },
          ],
        },
      });
    }
    yield* log(
      `- Tracks: ${releaseTracks.join(" and ")} set to ${versionCode}, full rollout`
    );
    yield* log(`- Release notes:\n\n${quote(releaseNotes)}\n`);

    yield* play.call("POST", `edits/${edit}:validate`);
    yield* log("- Edit validated by Play");
    if (dryRun) {
      return {
        version,
        versionCode,
        dryRun: true,
        committed: false,
        listingChanges,
        images,
        releaseNotes,
      } satisfies PublishResult;
    }
    yield* play.call("POST", `edits/${edit}:commit`, {
      query: { changesInReviewBehavior: "CANCEL_IN_REVIEW_AND_SUBMIT" },
    });
    yield* Ref.set(committed, true);
    yield* log("- Committed and sent for review");
    return {
      version,
      versionCode,
      committed: true,
      listingChanges,
      images,
      releaseNotes,
    } satisfies PublishResult;
  });
  return yield* inEdit.pipe(
    Effect.ensuring(
      Ref.get(committed).pipe(
        Effect.flatMap((done) =>
          done
            ? Effect.void
            : play.call("DELETE", `edits/${edit}`).pipe(Effect.ignore)
        )
      )
    )
  );
});

/** Reads both tracks back in a throwaway edit and checks they serve this version. */
export const readProof = Effect.fn("readProof")(function* ({
  version,
  releaseNotes,
}: {
  releaseNotes: string;
  version: string;
}) {
  const play = yield* PlayApi;
  const versionCode = String(yield* versionCodeFor(version));
  const edit = (yield* play.call("POST", "edits", { body: {} })).id;
  const tracks: Record<
    string,
    Pick<PlayRelease, "status" | "versionCodes">
  > = {};
  yield* Effect.gen(function* () {
    for (const track of releaseTracks) {
      const result = yield* play.call("GET", `edits/${edit}/tracks/${track}`);
      const release = (result.releases ?? []).find((item) =>
        (item.versionCodes ?? []).map(String).includes(versionCode)
      );
      if (release?.status !== "completed") {
        return yield* refused(
          `The ${track} track doesn't serve ${versionCode} as a completed release.`
        );
      }
      if (release.releaseNotes?.[0]?.text !== releaseNotes) {
        return yield* refused(
          `The ${track} track's release notes don't match.`
        );
      }
      tracks[track] = {
        status: release.status,
        versionCodes: release.versionCodes,
      };
    }
  }).pipe(
    Effect.ensuring(play.call("DELETE", `edits/${edit}`).pipe(Effect.ignore))
  );
  return {
    version,
    versionCode: Number(versionCode),
    tracks,
    releaseNotes,
    checkedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
  };
});

// Play has the release by now, so a failed read-back is a warning, not a
// failed release: the run stays green and no proof is attached.
const writeProof = Effect.fn("writeProof")(function* ({
  version,
  releaseNotes,
  path: proofPath,
  log,
}: {
  log: Log;
  path: string;
  releaseNotes: string;
  version: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  yield* pollUntil(() => readProof({ version, releaseNotes }), {
    attempts: 3,
    interval: "5 seconds",
    timeout: "1 minute",
    retryOn: () => true,
  }).pipe(
    Effect.flatMap((proof) =>
      fs
        .writeFileString(proofPath, `${JSON.stringify(proof, null, 2)}\n`)
        .pipe(
          Effect.andThen(
            log(`- Proof: internal and production serve ${proof.versionCode}`)
          )
        )
    ),
    Effect.catch((error) =>
      log(
        `- Proof: not attached, the read-back failed: ${sanitizeAscOutput(error.message)}`
      ).pipe(
        Effect.andThen(
          Console.log(
            `::warning::Play has ${version}, but reading the tracks back failed. Rerun to attach the proof.`
          )
        )
      )
    )
  );
});

const parseServiceAccount = (keyJson: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(ServiceAccount))(
    keyJson
  ).pipe(
    Effect.mapError(() =>
      refused("PLAY_SERVICE_ACCOUNT_JSON isn't valid JSON.")
    )
  );

const run = Effect.fn("playPublish")(function* (
  values: Record<string, string | undefined>
) {
  const fs = yield* FileSystem.FileSystem;
  if (!["true", "false"].includes(values["dry-run"] ?? "")) {
    return yield* refused("--dry-run must be true or false.");
  }
  const dryRun = values["dry-run"] === "true";
  const config = yield* loadConfig(process.cwd());
  const releaseNotes = yield* releaseNotesFor(
    process.env.RELEASE_NOTES,
    config
  );
  const keyJson = process.env.PLAY_SERVICE_ACCOUNT_JSON;
  if (!keyJson) {
    return yield* refused(
      'PLAY_SERVICE_ACCOUNT_JSON is missing. See "Android one-time setup" in .agents/runbooks/releases.md.'
    );
  }
  const token = yield* accessToken(yield* parseServiceAccount(keyJson));
  const summary = values.summary ?? process.env.GITHUB_STEP_SUMMARY;
  const log: Log = (line) =>
    Console.log(line).pipe(
      Effect.andThen(
        summary
          ? fs
              .writeFileString(summary, `${line}\n`, { flag: "a" })
              .pipe(Effect.ignore)
          : Effect.void
      )
    );
  const version = yield* Effect.try({
    try: () => required(values.version, "--version"),
    catch: (error) => refused(errorMessage(error)),
  });
  const read = (flag: string) =>
    Effect.try({
      try: () => required(values[flag], `--${flag}`),
      catch: (error) => refused(errorMessage(error)),
    }).pipe(Effect.flatMap((file) => fs.readFile(file)));
  yield* log(`### Google Play ${version}${dryRun ? " (dry run)" : ""}\n`);
  yield* Effect.gen(function* () {
    const result = yield* publish({
      config,
      version,
      bundle: yield* read("bundle"),
      mapping: yield* read("mapping"),
      releaseNotes,
      dryRun,
      log,
    });
    // A rerun of the version production already serves retries the proof.
    const submitted =
      result.committed || result.productionVersionCode === result.versionCode;
    if (!dryRun && submitted && values.proof) {
      yield* writeProof({ version, releaseNotes, path: values.proof, log });
    }
  }).pipe(
    Effect.provide(PlayApi.layer({ token, packageName: config.packageName }))
  );
});

const main = Effect.fn("main")(function* (argv: string[]) {
  const fs = yield* FileSystem.FileSystem;
  const [command, ...args] = argv;
  if (command !== "publish") {
    return yield* new ScriptFailure({
      message: "Expected the publish command.",
    });
  }
  const values = yield* Effect.try({
    try: () => parseArguments(args),
    catch: (error) => new ScriptFailure({ message: errorMessage(error) }),
  });
  yield* run(values).pipe(
    Effect.catch((error) => {
      const message = sanitizeAscOutput(error.message);
      const errorFile = values["error-file"];
      return (
        errorFile
          ? fs.writeFileString(errorFile, message).pipe(Effect.ignore)
          : Effect.void
      ).pipe(Effect.andThen(Effect.fail(new ScriptFailure({ message }))));
    })
  );
});

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
