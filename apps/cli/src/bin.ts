#!/usr/bin/env node
// The `teak` command. Kept tiny and separate from the CLI bundle (dist/cli.js)
// so two startup costs can be skipped before that bundle loads:
//
// - Node's compile cache keeps V8's compiled code for dist/cli.js on disk
//   (in the OS temp folder), so later runs skip parsing and compiling 1 MB of
//   JavaScript. It only covers modules loaded after it is turned on, which is
//   why the bundle is a separate file. Node 22.1+; older Node just skips it,
//   and NODE_DISABLE_COMPILE_CACHE=1 turns it off.
// - `Effect.fn` captures a stack trace for every function it defines unless
//   `Error.stackTraceLimit` is 0. The CLI defines hundreds at module load, so
//   the limit is 0 while the bundle loads and back before any command runs,
//   as the Core Worker does (apps/core-worker/src/startup/quietDefinitions.ts).
import nodeModule from "node:module";

nodeModule.enableCompileCache?.();

const stackTraceLimit = Error.stackTraceLimit;
Error.stackTraceLimit = 0;
const cli: typeof import("./index") = await import(
  new URL("./cli.js", import.meta.url).href
);
Error.stackTraceLimit = stackTraceLimit;

await cli.run();
