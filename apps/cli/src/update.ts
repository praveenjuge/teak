import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import {
  Effect,
  FileSystem,
  Layer,
  Path,
  Result,
  Schema,
  SemVer,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { configDir } from "./configDir";
import { text } from "./i18n";
import { isInteractive } from "./mode";
import { VERSION } from "./runtime";

// Once a day at most, a person at a terminal hears that a newer teak-cli is
// out. The check asks the npm registry for the latest version and sends
// nothing else; it never installs anything, and it stays quiet in JSON, a
// pipe, CI and an agent's shell, or with TEAK_NO_UPDATE_CHECK set.

const DAY_MS = 24 * 60 * 60 * 1000;
const REGISTRY_URL = "https://registry.npmjs.org/teak-cli/latest";
const CHECK_TIMEOUT_MS = 1500;

export interface UpdateState {
  checkedAt?: number;
  latest?: string;
  notifiedAt?: number;
}

const UpdateStateJson = Schema.fromJsonString(
  Schema.Struct({
    checkedAt: Schema.optionalKey(Schema.Number),
    latest: Schema.optionalKey(Schema.String),
    notifiedAt: Schema.optionalKey(Schema.Number),
  })
);

/** Whether `candidate` is a later release than `current`, by semver order. */
export const isNewer = (candidate: string, current: string) => {
  const next = SemVer.parse(candidate);
  const now = SemVer.parse(current);
  return (
    Result.isSuccess(next) &&
    Result.isSuccess(now) &&
    SemVer.isGreaterThan(next.success, now.success)
  );
};

/**
 * One update check: asks for the latest version when the last answer is a day
 * old, and words a notice when it's newer and none was shown today. An
 * unreachable registry counts as asked, so an offline machine doesn't wait on
 * it every run.
 */
export const checkForUpdate = Effect.fnUntraced(function* <R>(input: {
  current: string;
  fetchLatest: Effect.Effect<string | undefined, unknown, R>;
  now: number;
  state: UpdateState;
}) {
  const state = { ...input.state };
  if (!state.checkedAt || input.now - state.checkedAt >= DAY_MS) {
    state.checkedAt = input.now;
    state.latest =
      (yield* input.fetchLatest.pipe(Effect.orElseSucceed(() => undefined))) ??
      state.latest;
  }
  const due = !state.notifiedAt || input.now - state.notifiedAt >= DAY_MS;
  if (!(state.latest && due && isNewer(state.latest, input.current))) {
    return { state } as { notice?: string; state: UpdateState };
  }
  state.notifiedAt = input.now;
  return {
    notice: text("update.available", {
      latest: state.latest,
      current: input.current,
    }),
    state,
  };
});

const statePath = Effect.map(Path.Path, (path) =>
  path.join(configDir(), "update-check.json")
);

const readState = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(yield* statePath);
  return yield* Schema.decodeUnknownEffect(UpdateStateJson)(text);
}).pipe(Effect.orElseSucceed((): UpdateState => ({})));

// Written beside the target, then renamed over it, so a reader never sees
// half a file; a failed write leaves nothing behind.
const writeState = (state: UpdateState) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const target = yield* statePath;
    const temporary = `${target}.${process.pid}.part`;
    yield* Effect.gen(function* () {
      yield* fs.makeDirectory(path.dirname(target), {
        mode: 0o700,
        recursive: true,
      });
      yield* fs.writeFileString(temporary, JSON.stringify(state), {
        mode: 0o600,
      });
      yield* fs.rename(temporary, target);
    }).pipe(
      Effect.catch(() => fs.remove(temporary, { force: true })),
      Effect.ignore
    );
  });

const LatestVersion = Schema.Struct({ version: Schema.String });

/** The registry's latest teak-cli version, or nothing within 1.5 seconds. */
export const fetchLatest = Effect.gen(function* () {
  const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
  const response = yield* client.get(REGISTRY_URL);
  const { version } =
    yield* HttpClientResponse.schemaBodyJson(LatestVersion)(response);
  return version;
}).pipe(
  Effect.timeout(CHECK_TIMEOUT_MS),
  Effect.provideService(HttpClient.TracerPropagationEnabled, false)
);

const isSet = (value: string | undefined) =>
  value !== undefined && value !== "" && value !== "0" && value !== "false";

const updateLayer = Layer.mergeAll(
  NodeFileSystem.layer,
  NodePath.layer,
  FetchHttpClient.layer
);

/** The day's check, when one is due and someone will read it. */
export const updateNotice = (json: boolean) =>
  Effect.gen(function* () {
    if (
      json ||
      !isInteractive() ||
      isSet(process.env.TEAK_NO_UPDATE_CHECK) ||
      VERSION === "0.0.0"
    ) {
      return;
    }
    const { notice, state } = yield* checkForUpdate({
      current: VERSION,
      fetchLatest,
      now: Date.now(),
      state: yield* readState,
    });
    yield* writeState(state);
    return notice;
  }).pipe(
    Effect.orElseSucceed(() => undefined),
    Effect.provide(updateLayer)
  );

/**
 * Starts the day's check beside the command; resolves to the notice to print
 * once the command is done.
 */
export const startUpdateCheck = (json: boolean) =>
  Effect.runPromise(updateNotice(json));
