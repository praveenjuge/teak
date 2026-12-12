import { FILES_UPLOAD_MAX_BYTES } from "@teak/shared/files/storage";
import { Data, Effect, Result } from "effect";
import {
  RENDERER_ERROR_STATUS,
  RENDERER_PROTOCOL,
} from "../../container/src/protocol";
import { OpFailure, runOpEffect } from "../opFailure";
import { Containers } from "../services/containers";
import {
  CONTAINER_START_ALLOWANCE_MS,
  type ContainerError,
  containerStep,
  RendererUnavailable,
  withFixedLength,
} from "./containerPool";
import { discardResponse as discard } from "./linkFetcher";

export interface RendererEnv {
  MEDIA_RENDERER?: DurableObjectNamespace;
  MEDIA_RENDERER_INSTANCES?: string;
}

export class RendererDeclined extends OpFailure {
  readonly reason: string;
  constructor(reason: string) {
    super("renderer_declined", { message: `renderer_declined:${reason}` });
    this.reason = reason;
  }
}

/**
 * The renderer refused the request as malformed (400): a bug on this side.
 * The op answers INTERNAL and reports `cause`.
 */
export class RendererBadRequest extends Data.TaggedError("RendererBadRequest")<{
  readonly cause: Error;
}> {}

/** What a renderer call fails with. */
export type RendererError = ContainerError | RendererBadRequest;

export interface RendererSource {
  body: ReadableStream;
  contentType?: string;
  size: number;
}

export type RendererPartKind = "jpeg" | "mp3" | "png" | "text";

export interface RendererPartSpec {
  kind: RendererPartKind;
  maxBytes: number;
  required: boolean;
}

export interface RendererManifest {
  facts: Record<string, unknown> | null;
  parts: Array<{ length: number; name: string; type: string }>;
  protocol: number;
  [field: string]: unknown;
}

export interface RendererResult {
  manifest: RendererManifest;
  parts: Map<string, Uint8Array>;
}

const MAX_MANIFEST_CHARS = 64 * 1024;

const SIGNATURES: Record<
  Exclude<RendererPartKind, "text">,
  (bytes: Uint8Array) => boolean
> = {
  jpeg: (bytes) => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  // An ID3 tag or an MPEG audio frame sync (11 set bits: 0xFF, then >= 0xE0).
  mp3: (bytes) =>
    (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
    (bytes[0] === 0xff && (bytes[1] ?? 0) >= 0xe0),
  png: (bytes) =>
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every(
      (value, index) => bytes[index] === value
    ),
};

const readErrorCode = Effect.fnUntraced(function* (
  response: Response
): Effect.fn.Return<string> {
  const body = (yield* Effect.tryPromise(() => response.json()).pipe(
    Effect.catch(() => Effect.succeed(null))
  )) as {
    error?: unknown;
    message?: unknown;
  } | null;
  const code = typeof body?.error === "string" ? body.error : "";
  const message = typeof body?.message === "string" ? body.message : "";
  return message ? `${code}:${message}`.slice(0, 200) : code;
});

const parseManifest = (header: string | null): RendererManifest => {
  if (!header || header.length > MAX_MANIFEST_CHARS) {
    throw new RendererUnavailable("manifest_missing");
  }
  const manifestResult = Result.try(
    () => JSON.parse(header) as RendererManifest
  );
  if (Result.isFailure(manifestResult)) {
    throw new RendererUnavailable("manifest_invalid");
  }
  const manifest: RendererManifest = manifestResult.success;
  if (
    !manifest ||
    typeof manifest !== "object" ||
    manifest.protocol !== RENDERER_PROTOCOL ||
    !Array.isArray(manifest.parts) ||
    manifest.parts.some(
      (part) =>
        !part ||
        typeof part.name !== "string" ||
        typeof part.type !== "string" ||
        !Number.isSafeInteger(part.length) ||
        part.length < 0
    ) ||
    !(manifest.facts === null || typeof manifest.facts === "object")
  ) {
    throw new RendererUnavailable("manifest_invalid");
  }
  return manifest;
};

const readBodyExactly = (
  response: Response,
  length: number
): Effect.Effect<Uint8Array, ContainerError> =>
  Effect.gen(function* () {
    const bytes = new Uint8Array(length);
    let offset = 0;
    const reader = response.body?.getReader();
    if (!reader) {
      if (length === 0) {
        return bytes;
      }
      return yield* new RendererUnavailable("output_truncated");
    }
    while (true) {
      const { done, value } = yield* containerStep(() => reader.read());
      if (done) {
        break;
      }
      if (offset + value.byteLength > length) {
        yield* Effect.promise(() => reader.cancel().catch(() => undefined));
        return yield* new RendererUnavailable("output_overflow");
      }
      bytes.set(value, offset);
      offset += value.byteLength;
    }
    if (offset !== length) {
      return yield* new RendererUnavailable("output_truncated");
    }
    return bytes;
  });

/** The renderer's answer, split into the parts `specs` allows and checked. */
export const rendererOutputs = (
  response: Response,
  specs: Record<string, RendererPartSpec>
): Effect.Effect<RendererResult, ContainerError> =>
  Effect.gen(function* () {
    const manifest = yield* Effect.try({
      try: () => parseManifest(response.headers.get("x-teak-manifest")),
      catch: (error) => error as RendererUnavailable,
    });
    let total = 0;
    for (const part of manifest.parts) {
      const spec = specs[part.name];
      if (!spec || part.length === 0 || part.length > spec.maxBytes) {
        yield* discard(response);
        return yield* new RendererUnavailable(`output_invalid:${part.name}`);
      }
      total += part.length;
    }
    if (
      new Set(manifest.parts.map((part) => part.name)).size !==
      manifest.parts.length
    ) {
      yield* discard(response);
      return yield* new RendererUnavailable("output_invalid:duplicate");
    }
    const body = yield* readBodyExactly(response, total);
    const parts = new Map<string, Uint8Array>();
    let offset = 0;
    for (const part of manifest.parts) {
      const bytes = body.subarray(offset, offset + part.length);
      offset += part.length;
      const kind = specs[part.name]?.kind;
      if (kind && kind !== "text" && !SIGNATURES[kind](bytes)) {
        return yield* new RendererUnavailable(`output_invalid:${part.name}`);
      }
      parts.set(part.name, bytes);
    }
    for (const [name, spec] of Object.entries(specs)) {
      if (spec.required && !parts.has(name)) {
        return yield* new RendererUnavailable(`output_missing:${name}`);
      }
    }
    return { manifest, parts };
  });

/** `rendererOutputs` for async code, throwing what it threw before. */
export const readRendererOutputs = (
  response: Response,
  specs: Record<string, RendererPartSpec>
): Promise<RendererResult> => runOpEffect(rendererOutputs(response, specs));

export interface RendererJob {
  openSource: () => Promise<RendererSource>;
  outputs: Record<string, RendererPartSpec>;
  path: string;
  timeoutMs: number;
}

/**
 * One job on the media renderer. Fails with RENDERER_UNAVAILABLE when no
 * instance answers, `RendererDeclined` when the renderer can't do this file,
 * `source_too_large`, or `RendererBadRequest`.
 */
export const rendererJob = (
  job: RendererJob
): Effect.Effect<RendererResult, RendererError, Containers> =>
  Effect.gen(function* () {
    const containers = yield* Containers;
    const response = yield* containers.post("renderer", {
      body: () =>
        Effect.gen(function* () {
          const source = yield* containerStep(job.openSource);
          if (source.size > FILES_UPLOAD_MAX_BYTES) {
            yield* Effect.tryPromise(() => source.body.cancel()).pipe(
              Effect.ignore
            );
            return yield* new OpFailure("source_too_large");
          }
          return {
            body: withFixedLength(source.body, source.size),
            contentType: "application/octet-stream",
          };
        }),
      busyReason: (busy) =>
        readErrorCode(busy).pipe(Effect.map((code) => code || "unavailable")),
      path: job.path,
      timeoutMs: job.timeoutMs + CONTAINER_START_ALLOWANCE_MS,
    });
    if (response.ok) {
      return yield* rendererOutputs(response, job.outputs);
    }
    const reason = yield* readErrorCode(response);
    switch (response.status) {
      case RENDERER_ERROR_STATUS.too_large:
        return yield* new OpFailure("source_too_large");
      case RENDERER_ERROR_STATUS.unsupported:
        return yield* new RendererDeclined(reason || "unsupported");
      case RENDERER_ERROR_STATUS.timeout:
        return yield* new RendererDeclined(reason || "timeout");
      case RENDERER_ERROR_STATUS.bad_request:
        return yield* new RendererBadRequest({
          cause: new Error(`renderer_bad_request:${reason}`),
        });
      default:
        return yield* new RendererUnavailable(
          `status_${String(response.status)}${reason ? `:${reason}` : ""}`
        );
    }
  });

/** `rendererJob` with the Containers from `env`. */
export const renderer = (
  env: RendererEnv,
  job: RendererJob,
  random: () => number = Math.random
): Effect.Effect<RendererResult, RendererError> =>
  rendererJob(job).pipe(Effect.provide(Containers.layer(env, random)));

/** `renderer` for async code, throwing what it threw before. */
export const callRenderer = (
  env: RendererEnv,
  job: RendererJob,
  random: () => number = Math.random
): Promise<RendererResult> => runOpEffect(renderer(env, job, random));

export const checkRendererHealth = (
  env: RendererEnv
): Promise<{ rendererHealthy: boolean; rendererProtocol: number | null }> =>
  runOpEffect(
    Effect.gen(function* () {
      const containers = yield* Containers;
      const response = yield* containers.probe(
        "renderer",
        "/health",
        CONTAINER_START_ALLOWANCE_MS
      );
      const health = response
        ? ((yield* Effect.promise(() => response.json().catch(() => null))) as {
            protocol?: unknown;
          } | null)
        : null;
      const protocol =
        typeof health?.protocol === "number" ? health.protocol : null;
      return {
        rendererHealthy:
          response?.ok === true && protocol === RENDERER_PROTOCOL,
        rendererProtocol: protocol,
      };
    }).pipe(Effect.provide(Containers.layer(env)))
  );
