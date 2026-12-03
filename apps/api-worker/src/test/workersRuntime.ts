import { mock } from "bun:test";

// The Workers runtime module Bun cannot resolve. Tests reach a vault through
// a stub namespace, so the base class only has to exist.
class DurableObject<Env = unknown> {
  protected readonly ctx: unknown;
  protected readonly env: Env;
  constructor(ctx: unknown, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
}

mock.module("cloudflare:workers", () => ({ DurableObject }));
