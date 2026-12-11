import { Effect, FileSystem } from "effect";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import type { ReleaseProof } from "./apple-release-proof.ts";
import { attempt, parseArguments, readJson, required } from "./release-cli.ts";

interface ReleaseContext {
  appId?: string;
  artifactName?: string;
  artifactSha?: string;
  ascVersion?: string;
  generatedAt?: string;
  sourceSha?: string;
  tag?: string;
  workflow?: string;
}

export interface ReleaseManifest
  extends Omit<
    ReleaseProof,
    "buildId" | "buildNumber" | "submissionId" | "submissionState"
  > {
  appId: string;
  artifact: { name: string; sha256: string };
  ascVersion: string;
  build: { id: string; number: string };
  generatedAt: string;
  sourceSha: string;
  sourceWorkflow: string;
  submission: { id: string; state: string };
  tag: string;
  verifiedAt: string;
  workflow: string;
}

function verifyPrior(
  prior: Partial<ReleaseManifest>,
  proof: ReleaseProof,
  context: { appId: string; tag: string }
) {
  const pairs = [
    [prior.version, proof.version, "version"],
    [prior.platform, proof.platform, "platform"],
    [prior.tag, context.tag, "tag"],
    [prior.appId, context.appId, "app ID"],
    [prior.build?.id, proof.buildId, "build ID"],
    [prior.build?.number, proof.buildNumber, "build number"],
    [prior.submission?.id, proof.submissionId, "submission ID"],
  ];
  for (const [actual, expected, label] of pairs) {
    if (
      required(actual, `prior ${label}`) !==
      required(expected, `current ${label}`)
    ) {
      throw new Error(`Prior manifest ${label} does not match current proof.`);
    }
  }
}

export function createReleaseManifest({
  proof,
  prior,
  context,
}: {
  context: ReleaseContext;
  prior?: Partial<ReleaseManifest>;
  proof: ReleaseProof;
}): ReleaseManifest {
  const now = required(context.generatedAt, "verification time");
  const tag = required(context.tag, "tag");
  const appId = required(context.appId, "app ID");
  if (prior) {
    verifyPrior(prior, proof, { tag, appId });
  }

  const artifact = prior?.artifact ?? {
    name: required(context.artifactName, "artifact name"),
    sha256: required(context.artifactSha, "artifact SHA-256"),
  };
  const sourceWorkflow =
    prior?.sourceWorkflow ??
    prior?.workflow ??
    required(context.workflow, "workflow URL");

  const {
    buildId,
    buildNumber,
    submissionId,
    submissionState,
    ...proofFields
  } = proof;
  const manifest: ReleaseManifest = {
    ...proofFields,
    tag,
    sourceSha: prior?.sourceSha ?? required(context.sourceSha, "source SHA"),
    sourceWorkflow,
    appId,
    artifact,
    ascVersion:
      prior?.ascVersion ?? required(context.ascVersion, "asc version"),
    workflow: required(context.workflow, "workflow URL"),
    generatedAt: prior?.generatedAt ?? now,
    verifiedAt: now,
    build: { id: buildId, number: buildNumber },
    submission: { id: submissionId, state: submissionState },
  };
  return manifest;
}

const main = Effect.fn("appleReleaseManifest")(function* (argv: string[]) {
  const fs = yield* FileSystem.FileSystem;
  const [command, ...args] = argv;
  if (command !== "create") {
    return yield* new ScriptFailure({ message: "Expected create command." });
  }
  const values = yield* attempt(() => parseArguments(args));
  const proof = yield* readJson<ReleaseProof>(values.proof, "release proof");
  const prior = values.prior
    ? yield* readJson<Partial<ReleaseManifest>>(values.prior, "prior manifest")
    : undefined;
  const manifest = yield* attempt(() =>
    createReleaseManifest({
      proof,
      prior,
      context: {
        tag: values.tag,
        sourceSha: values["source-sha"],
        appId: values["app-id"],
        artifactName: values["artifact-name"],
        artifactSha: values["artifact-sha"],
        ascVersion: values["asc-version"],
        workflow: values.workflow,
        generatedAt: values["generated-at"],
      },
    })
  );
  const output = yield* attempt(() => required(values.output, "output path"));
  yield* fs.writeFileString(output, `${JSON.stringify(manifest, null, 2)}\n`, {
    mode: 0o600,
  });
});

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
