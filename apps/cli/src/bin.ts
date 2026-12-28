#!/usr/bin/env node
// The `teak` command, kept apart from the CLI bundle (dist/cli.js) to skip two
// startup costs before that bundle loads:
//
// - Node's compile cache keeps compiled code on disk for modules loaded after
//   it is turned on, which is why the bundle is a separate file. Node 22.1+;
//   NODE_DISABLE_COMPILE_CACHE=1 turns it off.
// - `Effect.fn` captures a stack trace for every function it defines unless
//   `Error.stackTraceLimit` is 0, so it is 0 while the bundle loads.
import nodeModule from "node:module";

nodeModule.enableCompileCache?.();

const stackTraceLimit = Error.stackTraceLimit;
Error.stackTraceLimit = 0;
const cli: typeof import("./index") = await import(
  new URL("./cli.js", import.meta.url).href
);
Error.stackTraceLimit = stackTraceLimit;

await cli.run();
