import { PAGE_ARCHIVE_ROLE } from "@teak/shared/files/pageArchive";
import { Effect } from "effect";
import { registerOwnedObject } from "../../workflows/cardProcessing/vault/ownership";
import type { BackgroundContext } from "../background/context";
import { putObject } from "../background/core";
import {
  type CompletedCardDef,
  insertCompletedCards,
} from "../cards/completedCards";
import {
  ALREADY_SEEDED,
  type SeedPack,
  type SeedResult,
  seedCall,
  seededCardByUrl,
  seedObjectKey,
  storeSeedObjects,
} from "./cards";

// `dead-links`: link cards with archived copies whose pages answer 404, 410, 403, 500, slowly or not at all, for the
// dead-link fallback (`/open`). By default they point at public test
// endpoints; an end-to-end run passes its own `origin`, a local server that
// answers the same paths. The copies are small pages stored through the Core
// Worker once the cards are in.

export const DEAD_LINKS_TAG = "scenario-dead-links";
/** Answers `/status/<code>` with that status and `/delay/<s>` after s seconds. */
export const DEAD_LINKS_PUBLIC_ORIGIN = "https://httpbin.org";
/** `.invalid` never resolves (RFC 6761), so its A and AAAA are NXDOMAIN. */
export const DEAD_LINKS_NXDOMAIN_URL =
  "https://teak-dead-links.invalid/article";
/** When the copies were captured: a fixed date, so the bar's text is known. */
export const DEAD_LINKS_CAPTURED_AT = Date.UTC(2026, 9, 19, 9);

interface DeadLinkCase {
  archive: "full" | "text_only" | null;
  /** A path on the origin, or a whole URL. */
  path: string;
  slug: string;
  title: string;
  trashed?: true;
}

export const DEAD_LINK_CASES: readonly DeadLinkCase[] = [
  { slug: "404", path: "/status/404", title: "Gone: 404", archive: "full" },
  { slug: "410", path: "/status/410", title: "Gone: 410", archive: "full" },
  {
    slug: "nxdomain",
    path: DEAD_LINKS_NXDOMAIN_URL,
    title: "Gone: the domain no longer exists",
    archive: "full",
  },
  {
    slug: "403",
    path: "/status/403",
    title: "Refused: 403 (opens the original)",
    archive: "full",
  },
  {
    slug: "500",
    path: "/status/500",
    title: "Broken: 500 (opens the original)",
    archive: "full",
  },
  {
    slug: "slow",
    path: "/delay/6",
    title: "Slow: answers after 6 seconds (opens the original)",
    archive: "full",
  },
  {
    slug: "live",
    path: "/status/200",
    title: "Alive: 200 (opens the original)",
    archive: "full",
  },
  {
    slug: "no-archive",
    path: "/status/404?copy=none",
    title: "Gone, with no copy (opens the original)",
    archive: null,
  },
  {
    slug: "trashed",
    path: "/status/404?in=trash",
    title: "Gone, in Trash",
    archive: "full",
    trashed: true,
  },
  {
    slug: "text-only",
    path: "/status/410?copy=text",
    title: "Gone, kept as text only",
    archive: "text_only",
  },
];

/** The origin the links point at; refuses anything but an http(s) URL. */
export const deadLinksOrigin = (origin?: string): string => {
  if (origin === undefined) {
    return DEAD_LINKS_PUBLIC_ORIGIN;
  }
  const parsed = new URL(origin);
  if (!(parsed.protocol === "http:" || parsed.protocol === "https:")) {
    throw new Error("The dead-links origin must be an http(s) URL.");
  }
  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/u, "");
};

const deadLinkUrl = (origin: string, path: string) =>
  /^https?:\/\//u.test(path) ? path : `${origin}${path}`;

interface StubArchive {
  key: string;
  kind: "full" | "text_only";
  title: string;
  url: string;
}

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/gu,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ] ?? char
  );

/**
 * A small archived page. Its script would rewrite the second paragraph if it
 * ran; the copy's sandbox must keep it from running.
 */
export const stubArchiveHtml = ({ kind, title, url }: StubArchive): string => {
  const safeTitle = escapeHtml(title);
  const safeUrl = escapeHtml(url);
  const body =
    kind === "text_only"
      ? `<h1>Text-only copy</h1><h2>${safeTitle}</h2><p>The page was too large to keep whole, so Teak kept its words. It was saved from ${safeUrl}.</p>`
      : `<h1>${safeTitle}</h1><p class="note">An archived copy from Teak's dead-links seed pack, saved from ${safeUrl}.</p><p id="scripts">Scripts are blocked in this copy.</p><script>document.getElementById("scripts").textContent = "Scripts ran in the archived copy.";</script><p>Archived pages bring their own colours, so the copy sits on white in both themes.</p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${safeTitle}</title><style>body{font:17px/1.6 Georgia,serif;max-width:38rem;margin:3rem auto;padding:0 1rem;color:#222}.note{color:#666}</style></head><body>${body}</body></html>`;
};

const encoder = new TextEncoder();

/** The pack's cards and the copies to store, for the vault's owner. */
export const deadLinksScenario = (bg: BackgroundContext, origin: string) => {
  const archives: StubArchive[] = [];
  const defs = DEAD_LINK_CASES.map((item, index): CompletedCardDef => {
    const url = deadLinkUrl(origin, item.path);
    let pageArchive: CompletedCardDef["pageArchive"];
    if (item.archive) {
      const key = seedObjectKey(bg, {
        cardId: "seed-dead-links",
        role: PAGE_ARCHIVE_ROLE,
        objectId: item.slug,
        fileName: "archive.html",
      });
      const archive = { key, kind: item.archive, title: item.title, url };
      archives.push(archive);
      pageArchive = {
        storageKey: key,
        bytes: encoder.encode(stubArchiveHtml(archive)).byteLength,
        kind: item.archive,
        source: "server",
        capturedAt: DEAD_LINKS_CAPTURED_AT,
        sourceUrl: url,
      };
    }
    return {
      type: "link",
      content: url,
      url,
      metadataTitle: item.title,
      tags: [DEAD_LINKS_TAG],
      createdAt: DEAD_LINKS_CAPTURED_AT + index * 60_000,
      ...(pageArchive ? { pageArchive } : {}),
      ...(item.trashed ? { isDeleted: true } : {}),
    };
  });
  return { archives, defs };
};

/** `writeStubPageArchives`: stores each copy the account may still own. */
const writeStubPageArchives = (
  bg: BackgroundContext,
  archives: StubArchive[]
) =>
  storeSeedObjects(
    bg,
    "dead-links copies",
    Effect.forEach(
      archives,
      (archive) =>
        Effect.gen(function* () {
          const owned = yield* seedCall(() =>
            registerOwnedObject(bg, { key: archive.key, userId: bg.teakUserId })
          );
          if (owned) {
            yield* seedCall(() =>
              putObject(bg.env, {
                body: encoder.encode(stubArchiveHtml(archive)),
                contentType: "text/html; charset=utf-8",
                key: archive.key,
              })
            );
          }
        }),
      { discard: true }
    )
  );

export const deadLinksPack: SeedPack = {
  name: "dead-links",
  description:
    "Link cards with archived copies whose pages are gone or not: 404, 410, a domain that no longer exists (opens the copy), 403, 500, a page that answers after 6 seconds and a live one (open the original), plus a 404 with no copy (opens directly), one in Trash and a text-only copy. They point at httpbin.org unless `origin` names a server that answers `/status/<code>` and `/delay/<s>`. The copies are small pages written through the Core Worker. Search `#scenario-dead-links`.",
  seed: Effect.fn("devSeed.deadLinks")(function* (bg, { origin }) {
    const { archives, defs } = deadLinksScenario(bg, deadLinksOrigin(origin));
    const marker = defs[0]?.url;
    const seeded = yield* bg.writing((ctx) => {
      if (marker && seededCardByUrl(ctx, marker)) {
        return false;
      }
      insertCompletedCards(ctx, defs, { hasPremium: true });
      return true;
    });
    if (!seeded) {
      return ALREADY_SEEDED;
    }
    yield* writeStubPageArchives(bg, archives);
    return { status: "seeded", cards: defs.length } as SeedResult;
  }),
};
