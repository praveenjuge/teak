import { Context } from "effect";

// Kept apart from ./tracing.ts so the `/v1` client reads it without pulling
// the OTLP exporter into every app's bundle.

/** Whether `/v1` calls in this scope carry trace headers. Off by default. */
export const V1TracePropagation = Context.Reference<boolean>(
  "@teak/api/tracing/V1TracePropagation",
  { defaultValue: () => false }
);
