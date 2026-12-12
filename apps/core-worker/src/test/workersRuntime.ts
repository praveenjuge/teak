import { mock } from "bun:test";
import { Effect } from "effect";

class FixedLengthStream extends TransformStream<Uint8Array, Uint8Array> {
  constructor(_expectedLength: number) {
    super();
  }
}

const cacheThatNeverHits: Cache = {
  delete: () => Effect.runPromise(Effect.succeed(false)),
  match: () => Effect.runPromise(Effect.succeed(undefined)),
  put: () => Effect.runPromise(Effect.void),
};

const runtime = globalThis as Record<string, unknown>;
runtime.FixedLengthStream ??= FixedLengthStream;
runtime.caches ??= { default: cacheThatNeverHits };
// The live socket's keep-alive pair (vault/live.ts); tests only build it.
runtime.WebSocketRequestResponsePair ??= class {
  readonly request: string;
  readonly response: string;
  constructor(request: string, response: string) {
    this.request = request;
    this.response = response;
  }
};

// The Workers runtime modules Bun cannot resolve. Workflow code only needs
// NonRetryableError's name and the WorkflowEntrypoint base class. Tests reach
// a vault through a stub namespace, so DurableObject and RpcTarget only have
// to exist.

class NonRetryableError extends Error {
  constructor(message: string, name = "NonRetryableError") {
    super(message);
    this.name = name;
  }
}

class WorkflowEntrypoint<Env = unknown> {
  protected readonly ctx: unknown;
  protected readonly env: Env;
  constructor(ctx: unknown, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
}

mock.module("cloudflare:workflows", () => ({ NonRetryableError }));
// The same `ctx` and `env` fields.
class WorkerEntrypoint<Env = unknown> extends WorkflowEntrypoint<Env> {}
class DurableObject<Env = unknown> extends WorkflowEntrypoint<Env> {}
// The vault hands each pipeline's methods to its run as an RpcTarget.
class RpcTarget {}

mock.module("cloudflare:workers", () => ({
  DurableObject,
  RpcTarget,
  WorkerEntrypoint,
  WorkflowEntrypoint,
}));
