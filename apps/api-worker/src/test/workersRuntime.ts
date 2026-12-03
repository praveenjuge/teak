import { mock } from "bun:test";

// The Workers runtime module Bun cannot resolve. Tests reach a vault through
// a stub namespace and call entrypoints directly, so the base classes only
// have to exist.
class WorkerEntrypoint<Env = unknown> {
  protected readonly ctx: unknown;
  protected readonly env: Env;
  constructor(ctx: unknown, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
}

class DurableObject<Env = unknown> extends WorkerEntrypoint<Env> {}

mock.module("cloudflare:workers", () => ({ DurableObject, WorkerEntrypoint }));
