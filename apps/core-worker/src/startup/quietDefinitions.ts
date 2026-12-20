// src/index.ts imports this first, for its side effect, so it runs before
// any other module.
//
// `Effect.fn` captures a stack trace where each function is defined, to name
// the definition in its spans, unless `Error.stackTraceLimit` is 0. The
// Worker defines over a thousand at module load, and capturing those stacks
// was about 40% of its startup CPU (`wrangler check startup`: about 500 ms
// down to 290 ms on a laptop). `restoreStackTraces` puts the limit back once
// every module has loaded, so errors and functions made later keep their stacks.

const startupStackTraceLimit = Error.stackTraceLimit;

Error.stackTraceLimit = 0;

/** Puts stack traces back; src/index.ts calls it once every module has loaded. */
export const restoreStackTraces = () => {
  Error.stackTraceLimit = startupStackTraceLimit;
};
