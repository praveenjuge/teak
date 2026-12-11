#!/usr/bin/env bun
/**
 * After the build: no built page's header would show Login, Register and
 * Open Teak together (lib/header-visibility.ts).
 */
import { join, relative } from "node:path";
import { runScript, ScriptFailure } from "@teak/scripts/lib/runtime";
import { Console, Effect, FileSystem } from "effect";
import { headerVisibilityProblems } from "../lib/header-visibility";

const DIST = join(import.meta.dir, "../dist");

const check = Effect.fn("checkHeaderVisibility")(function* (dist: string) {
  const fs = yield* FileSystem.FileSystem;
  const stylesheets = new Map<string, string>();
  // An external or missing stylesheet hides nothing.
  const stylesheet = Effect.fnUntraced(function* (href: string) {
    const cached = stylesheets.get(href);
    if (cached !== undefined) {
      return cached;
    }
    const css = yield* fs
      .readFileString(join(dist, href.split(/[?#]/)[0] ?? ""))
      .pipe(Effect.orElseSucceed(() => ""));
    stylesheets.set(href, css);
    return css;
  });
  const pageCss = Effect.fnUntraced(function* (html: string) {
    const linked = yield* Effect.forEach(
      [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]*>/g)].flatMap(
        (match) => {
          const href = /href="(\/[^"]+)"/.exec(match[0])?.[1];
          return href ? [href] : [];
        }
      ),
      stylesheet
    );
    return [
      ...[...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(
        (match) => match[1] ?? ""
      ),
      ...linked,
    ].join("\n");
  });

  const files = (yield* fs.glob("**/*.html", { root: dist })).sort();
  let checked = 0;
  const failures: string[] = [];
  for (const file of files) {
    const path = join(dist, file);
    const html = yield* fs.readFileString(path);
    if (html.includes("data-signed-in-only")) {
      checked += 1;
    }
    for (const problem of headerVisibilityProblems(
      html,
      yield* pageCss(html)
    )) {
      failures.push(`${relative(dist, path)}: ${problem}`);
    }
  }
  if (failures.length > 0) {
    return yield* new ScriptFailure({
      message: `The header would show Login, Register and Open Teak together:\n${failures.join("\n")}`,
    });
  }
  if (checked === 0) {
    return yield* new ScriptFailure({
      message: "No built page has the header; is dist/ empty?",
    });
  }
  yield* Console.log(`Header links: ${checked} pages show one set.`);
});

if (import.meta.main) {
  runScript(check(DIST));
}
