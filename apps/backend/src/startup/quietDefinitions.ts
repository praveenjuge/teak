// src/index.ts imports this first, so it runs before any other module.
// `Effect.fn` captures a stack trace where each function is defined unless
// `Error.stackTraceLimit` is 0, and for the Worker's thousand-odd definitions
// that was about 40% of its startup CPU. `restoreStackTraces` puts the limit
// back once every module has loaded.

const startupStackTraceLimit = Error.stackTraceLimit;

Error.stackTraceLimit = 0;

/** Puts stack traces back; src/index.ts calls it once every module has loaded. */
export const restoreStackTraces = () => {
  Error.stackTraceLimit = startupStackTraceLimit;
};
