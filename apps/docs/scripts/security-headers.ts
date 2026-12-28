import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { SITE_HEADERS } from "@teak/shared/web/siteHeaders";
import { htmlFiles, runScript } from "./run-script";

export { SITE_HEADERS } from "@teak/shared/web/siteHeaders";

const ATTRIBUTES = {
  as: /\sas="([^"]*)"/,
  href: /\shref="([^"]*)"/,
  rel: /\srel="([^"]*)"/,
  type: /\stype="([^"]*)"/,
} as const;

const attribute = (tag: string, name: keyof typeof ATTRIBUTES) =>
  tag.match(ATTRIBUTES[name])?.[1];

function pagePreloads(html: string): string[] {
  const links: string[] = [];
  for (const [tag] of html.matchAll(/<link\b[^>]*>/g)) {
    const rel = attribute(tag, "rel");
    const href = attribute(tag, "href");
    if (!href?.startsWith("/")) {
      continue;
    }
    if (rel === "stylesheet") {
      links.push(`<${href}>; rel=preload; as=style`);
    } else if (rel === "preload" && attribute(tag, "as") === "font") {
      const type = attribute(tag, "type");
      links.push(
        `<${href}>; rel=preload; as=font${type ? `; type="${type}"` : ""}; crossorigin`
      );
    }
  }
  return links;
}

export function sharedPreloads(pages: string[]): string[] {
  const [first, ...rest] = pages
    .map(pagePreloads)
    .filter((links) => links.length > 0);
  return (first ?? []).filter((link) =>
    rest.every((links) => links.includes(link))
  );
}

export interface Rule {
  lines: string[];
  path: string;
}

/**
 * One `Link` rule per top-level section (`/docs*`, `/blog*`) and one for the
 * home page, each with the preloads that section's pages share, and with
 * `Vary: Accept`, because a page asked for as Markdown answers with its
 * Markdown twin (apps/web/src/server/site). A rule per page would pass
 * Cloudflare's limit of 100 rules.
 */
export function pageRules(pages: { html: string; path: string }[]): Rule[] {
  const sections = new Map<string, string[]>();
  for (const { html, path: page } of pages) {
    // public/app only stands in for the app, which has its own headers.
    if (page.split("/")[1] === "app") {
      continue;
    }
    const section = page === "/" ? "/" : `/${page.split("/")[1]}*`;
    sections.set(section, [...(sections.get(section) ?? []), html]);
  }
  return [...sections].map(([section, htmls]) => ({
    path: section,
    lines: [
      "Vary: Accept",
      ...[sharedPreloads(htmls)].flatMap((links) =>
        links.length > 0 ? [`Link: ${links.join(", ")}`] : []
      ),
    ],
  }));
}

function parseRules(file: string): Rule[] {
  const rules: Rule[] = [];
  for (const line of file.split("\n")) {
    if (!line.trim()) {
      continue;
    }
    if (/^\s/.test(line)) {
      rules.at(-1)?.lines.push(line.trim());
    } else {
      rules.push({ path: line.trim(), lines: [] });
    }
  }
  return rules;
}

// Cloudflare joins a header that several matching rules set with a comma, and
// `*, *` is not a valid CORS value. A narrower rule that repeats one of these
// headers with the same value is redundant under `/*`, so drop the repeat.
export function withSiteHeaders(file: string, pages: Rule[] = []): string {
  const site = new Set(
    Object.entries(SITE_HEADERS).map(
      ([name, value]) => `${name.toLowerCase()}: ${value}`
    )
  );
  const rules = parseRules(file)
    .map((rule) => ({
      ...rule,
      lines: rule.lines.filter((line) => {
        const [name, ...value] = line.split(":");
        return !site.has(
          `${name.trim().toLowerCase()}: ${value.join(":").trim()}`
        );
      }),
    }))
    .filter((rule) => rule.lines.length > 0);

  rules.push({
    path: "/.well-known/openai-apps-challenge",
    lines: ["Content-Type: text/plain; charset=utf-8"],
  });
  rules.push(...pages, {
    path: "/*",
    lines: Object.entries(SITE_HEADERS).map(
      ([name, value]) => `${name}: ${value}`
    ),
  });

  return `${rules
    .map((rule) =>
      [rule.path, ...rule.lines.map((line) => `  ${line}`)].join("\n")
    )
    .join("\n")}\n`;
}

export async function writeSiteHeaders(dist: string): Promise<void> {
  const pages = await Promise.all(
    (await htmlFiles(dist)).map(async (name) => ({
      html: await readFile(path.join(dist, name), "utf8"),
      path: `/${name.replace(/(^|\/)index\.html$/, "").replace(/\.html$/, "")}`,
    }))
  );
  const sections = pageRules(pages);
  const file = path.join(dist, "_headers");
  await writeFile(
    file,
    withSiteHeaders(await readFile(file, "utf8"), sections)
  );
  console.log(
    `Added the site-wide headers and ${sections.length} page rules to dist/_headers`
  );
}

if (import.meta.main) {
  await runScript(() =>
    writeSiteHeaders(path.join(import.meta.dir, "..", "dist"))
  );
}
