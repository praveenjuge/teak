#!/usr/bin/env bun
/**
 * After the build: no built page's header would show Login, Register and
 * Open Teak together (lib/header-visibility.ts).
 */
import { readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { headerVisibilityProblems } from "../lib/header-visibility";
import { htmlFiles, runScript } from "./run-script";

const DIST = join(import.meta.dir, "../dist");

async function check(dist: string): Promise<void> {
  const stylesheets = new Map<string, string>();
  // An external or missing stylesheet hides nothing.
  const stylesheet = async (href: string): Promise<string> => {
    const cached = stylesheets.get(href);
    if (cached !== undefined) {
      return cached;
    }
    const css = await readFile(
      join(dist, href.split(/[?#]/)[0] ?? ""),
      "utf8"
    ).catch(() => "");
    stylesheets.set(href, css);
    return css;
  };
  const pageCss = async (html: string): Promise<string> => {
    const linked = await Promise.all(
      [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]*>/g)].flatMap(
        (match) => {
          const href = /href="(\/[^"]+)"/.exec(match[0])?.[1];
          return href ? [stylesheet(href)] : [];
        }
      )
    );
    return [
      ...[...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(
        (match) => match[1] ?? ""
      ),
      ...linked,
    ].join("\n");
  };

  let checked = 0;
  const failures: string[] = [];
  for (const file of await htmlFiles(dist)) {
    const path = join(dist, file);
    const html = await readFile(path, "utf8");
    if (html.includes("data-signed-in-only")) {
      checked += 1;
    }
    for (const problem of headerVisibilityProblems(html, await pageCss(html))) {
      failures.push(`${relative(dist, path)}: ${problem}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `The header would show Login, Register and Open Teak together:\n${failures.join("\n")}`
    );
  }
  if (checked === 0) {
    throw new Error("No built page has the header; is dist/ empty?");
  }
  console.log(`Header links: ${checked} pages show one set.`);
}

if (import.meta.main) {
  await runScript(() => check(DIST));
}
