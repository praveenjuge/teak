import { afterEach, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Deferred, Effect } from "effect";
import { workerTransport } from "@/__tests__/helpers/testDoubles";
import { setWorkerTransport } from "@/lib/appApi";
import type { ClientFiles } from "../clientFiles";
import { renderPage } from "../renderPage";
import { RequestSession } from "../requestSession";
import { ServerTimings } from "../serverTiming";

const ORIGIN = "http://localhost:3142";
const SIGNED_IN = {
  accessToken: "token",
  sessionId: "session_1",
  user: { id: "user_1" },
} as RequestSession["auth"];
const FILES: ClientFiles = () => ({
  early: ["/app/assets/app-1.js"],
  entry: "/app/assets/index-1.js",
  scripts: ["/app/assets/app-1.js", "/app/assets/LibraryScreen-1.js"],
  styles: ["/app/assets/TagsScreen-1.css"],
});

const previousApiUrl = process.env.VITE_PUBLIC_API_URL;
afterEach(() => {
  setWorkerTransport(null);
  process.env.VITE_PUBLIC_API_URL = previousApiUrl;
});

const CARD = {
  aiTags: [],
  content: "Less, but better.",
  createdAt: 1,
  id: "card_1",
  isFavorited: false,
  tags: [],
  type: "quote",
  updatedAt: 1,
};

/** The backend, whose cards answer once `cards` does. */
const backend = (cards: Effect.Effect<unknown> = Effect.void) => {
  process.env.VITE_PUBLIC_API_URL = "https://api.test.example/api";
  setWorkerTransport(
    workerTransport(
      Effect.fnUntraced(function* (request) {
        const { pathname } = new URL(request.url);
        if (pathname.endsWith("/me")) {
          return Response.json({
            data: {
              email: "user@example.org",
              id: "user_1",
              locale: "en",
              setupStartedAt: null,
            },
          });
        }
        const library = pathname.endsWith("/cards/library");
        if (library) {
          yield* cards;
        }
        return Response.json({
          items: library ? [CARD] : [],
          pageInfo: { hasMore: false, nextCursor: null },
        });
      })
    )
  );
};

const visit = (path: string, { accept = "*/*", cookie = "" } = {}) => {
  const request = new Request(`${ORIGIN}${path}`, {
    headers: { accept, cookie },
  });
  return renderPage(
    request,
    {
      nonce: "nonce",
      session: new RequestSession(request, SIGNED_IN),
      timings: new ServerTimings(0),
    },
    FILES
  );
};

const data = (html: string, id: string) =>
  JSON.parse(
    new RegExp(`<script type="application/json" id="${id}"[^>]*>(.*?)</script>`)
      .exec(html)
      ?.at(1) ?? "null"
  );

it.live("an old link to a settings dialog goes to its page", () =>
  Effect.gen(function* () {
    const to = (path: string) =>
      Effect.gen(function* () {
        return (yield* visit(path)).headers.get("location");
      });
    expect(yield* to("/app/settings?dialog=import")).toBe(
      "/app/settings/data#import"
    );
    expect(yield* to("/app/settings?dialog=nothing")).toBe("/app/settings");
  })
);

it.live("a request that takes no page is refused", () =>
  Effect.gen(function* () {
    const status = (accept: string) =>
      Effect.gen(function* () {
        return (yield* visit("/app/settings?dialog=import", { accept })).status;
      });
    expect(yield* status("application/json")).toBe(406);
    expect(yield* status("application/json, text/html;q=0.8")).toBe(307);
  })
);

it.live("a page carries its own title, language, files and session", () =>
  Effect.gen(function* () {
    backend();
    const response = yield* visit("/app/tags", {
      cookie: "teak-locale=de; sidebar_state=false",
    });
    expect(response.headers.get("link")).toContain("</app/assets/app-1.js>");
    const html = yield* Effect.promise(() => response.text());
    expect(html).toMatch(/<html lang="de"/);
    // In the head, so the first paint is already styled.
    expect(html.slice(0, html.indexOf("<body"))).toContain(
      '<link rel="stylesheet" href="/app/assets/TagsScreen-1.css">'
    );
    expect(html.match(/<title/g)).toHaveLength(1);
    // The app runs as soon as it's loaded, so what it reads comes before it.
    const run = html.indexOf('src="/app/assets/index-1.js"');
    expect(run).toBeGreaterThan(html.indexOf('id="page"'));
    expect(run).toBeGreaterThan(html.indexOf('id="state"'));
    expect(html.indexOf('id="state"')).toBeGreaterThan(
      html.indexOf('id="app"')
    );
    expect(html).toContain('href="/app/assets/LibraryScreen-1.js"');
    const page = data(html, "page");
    expect(page).toMatchObject({
      pending: false,
      session: {
        locale: "de",
        messages: expect.any(Object),
        sidebar: { defaultOpen: false },
        userId: "user_1",
      },
    });
    const english = data(
      yield* visit("/app/tags").pipe(
        Effect.flatMap((page) => Effect.promise(() => page.text()))
      ),
      "page"
    );
    expect(english.session).not.toHaveProperty("messages");
  })
);

it.live("a library with slow cards sends its frame first, then the cards", () =>
  Effect.gen(function* () {
    const cards = yield* Deferred.make<void>();
    backend(Deferred.await(cards));
    const response = yield* visit("/app/");
    const reader = response.body?.getReader();
    const text = Effect.fnUntraced(function* () {
      const piece = yield* Effect.promise(async () => reader?.read());
      return new TextDecoder().decode(piece?.value);
    });
    const frame = yield* text();
    expect(frame).toContain('id="main-content"');
    expect(data(frame, "page").pending).toBe(true);
    expect(frame).toContain('src="/app/assets/index-1.js"');
    expect(frame).not.toContain("card_1");
    expect(frame).not.toContain("</body>");
    yield* Deferred.succeed(cards, undefined);
    const rest = yield* text();
    expect(rest).toStartWith('<template id="screen-html"');
    expect(rest).toContain('data-card-id="card_1"');
    expect(rest).toContain('<script nonce="nonce">');
    // The cards are placed as they come in, before they are painted.
    expect(rest).toMatch(/replaceChildren\(t\.content\);.*__teakGrid=/);
    expect(rest).toEndWith("</body></html>");
    expect(data(rest, "screen").entries).not.toHaveLength(0);
  })
);
