#!/usr/bin/env bun
// Rewrites src/config/shard-timings.json, the seconds each Chromium spec file
// took, from the junit.xml of every shard of one CI run:
//   gh run download <run-id> -p 'e2e-pr-shard-*' -D /tmp/shards
//   bun src/scripts/shard-timings.ts /tmp/shards/*/packages/tests/.e2e/chromium/junit.xml
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Parser } from "htmlparser2";

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("Pass the junit.xml of every Chromium shard.");
  process.exit(1);
}

const seconds = new Map<string, number>();
for (const file of files) {
  const parser = new Parser(
    {
      onopentag(name, attributes) {
        if (name === "testcase" && attributes.classname) {
          const spec = attributes.classname;
          seconds.set(
            spec,
            (seconds.get(spec) ?? 0) + Number(attributes.time ?? 0)
          );
        }
      },
    },
    { xmlMode: true }
  );
  parser.end(readFileSync(file, "utf8"));
}

const timings = Object.fromEntries(
  [...seconds.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([spec, total]) => [spec, Math.round(total)])
);
const target = join(import.meta.dir, "../config/shard-timings.json");
writeFileSync(target, `${JSON.stringify(timings, null, 2)}\n`);
console.log(`Wrote ${Object.keys(timings).length} spec timings to ${target}`);
