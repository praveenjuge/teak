import { describe, expect, test } from "bun:test";
import {
  appEntryScript,
  appSpeculationRules,
  SIGN_IN_ORIGINS,
  SIGN_IN_URL,
  SIGN_UP_URL,
  WEB_APP_URL,
} from "./app-entry";

type Handler = (event: { target: unknown }) => void;

function runScript(cookie: string) {
  const handlers = new Map<string, Handler[]>();
  const preconnects: string[] = [];
  const links: { dataset?: Record<string, string>; href: string }[] = [
    { href: `${WEB_APP_URL}/sign-up` },
  ];
  const documentStub = {
    cookie,
    documentElement: { dataset: {} as Record<string, string> },
    head: {
      append: (link: { rel: string; href: string }) => {
        if (link.rel === "preconnect") {
          preconnects.push(link.href);
        }
      },
    },
    createElement: () => ({ rel: "", href: "" }),
    querySelectorAll: () => links,
    addEventListener: (type: string, handler: Handler) => {
      handlers.set(type, [...(handlers.get(type) ?? []), handler]);
    },
  };
  new Function("document", appEntryScript())(documentStub);
  const fire = (type: string, target: unknown) => {
    for (const handler of handlers.get(type) ?? []) {
      handler({ target });
    }
  };
  const appEntry = { closest: (selector: string) => selector };
  const other = { closest: () => null };
  return { documentStub, fire, links, preconnects, appEntry, other };
}

describe("teakvault.com app entry", () => {
  test("shows a signed-in visitor Open Teak, linking into the app", () => {
    const page = runScript("theme=dark; teak_session_hint=1");
    expect(page.documentStub.documentElement.dataset).toEqual({
      signedIn: "",
    });
    page.fire("DOMContentLoaded", null);
    expect(page.links).toEqual([{ href: `${WEB_APP_URL}/` }]);
  });

  test("keeps a signed-in visitor marked after client-side navigation", () => {
    const page = runScript("teak_session_hint=1");
    page.documentStub.documentElement.dataset = {};
    page.links.splice(0, page.links.length, {
      href: `${WEB_APP_URL}/sign-up`,
    });
    page.fire("astro:after-swap", null);
    expect(page.documentStub.documentElement.dataset).toEqual({
      signedIn: "",
    });
    expect(page.links).toEqual([{ href: `${WEB_APP_URL}/` }]);
  });

  test("runs once when the navigation runs its script again", () => {
    const page = runScript("");
    new Function("document", appEntryScript())(page.documentStub);
    page.fire("astro:after-swap", null);
    page.fire("pointerover", page.appEntry);
    expect(page.preconnects).toEqual(
      SIGN_IN_ORIGINS.map((origin) => new URL(origin).origin)
    );
  });

  test("sends a signed-in visitor to the page a link names", () => {
    const page = runScript("teak_session_hint=1");
    page.links.push({
      href: `${WEB_APP_URL}/sign-up`,
      dataset: { signedInHref: `${WEB_APP_URL}/settings/plan` },
    });
    page.fire("DOMContentLoaded", null);
    expect(page.links.map((link) => link.href)).toEqual([
      `${WEB_APP_URL}/`,
      `${WEB_APP_URL}/settings/plan`,
    ]);
  });

  test.each(["", "teak_session_hint=", "xteak_session_hint=1"])(
    "leaves sign-in links alone for cookie %p",
    (cookie) => {
      const page = runScript(cookie);
      expect(page.documentStub.documentElement.dataset).toEqual({});
      page.fire("DOMContentLoaded", null);
      expect(page.links).toEqual([{ href: `${WEB_APP_URL}/sign-up` }]);
    }
  );

  test("warms every sign-in host once a pointer reaches a sign-up link", () => {
    const page = runScript("");
    page.fire("pointerover", page.other);
    expect(page.preconnects).toEqual([]);
    page.fire("pointerover", page.appEntry);
    page.fire("focusin", page.appEntry);
    expect(page.preconnects).toEqual(
      SIGN_IN_ORIGINS.map((origin) => new URL(origin).origin)
    );
  });

  // The app shares the site's origin, so a signed-in visit needs no warm-up.
  test("warms nothing for a signed-in visitor", () => {
    const page = runScript("teak_session_hint=1");
    page.fire("focusin", page.appEntry);
    expect(page.preconnects).toEqual([]);
  });
});

describe("app speculation rules", () => {
  const rules = JSON.parse(appSpeculationRules()) as {
    prerender: { target_hint?: string; where: { and: unknown[] } }[];
  };
  const hrefs = rules.prerender.map(
    (rule) => (rule.where.and[0] as { href_matches: string }).href_matches
  );

  test("prerender only the library's start page", () => {
    expect(new Set(hrefs)).toEqual(new Set([`${WEB_APP_URL}/`]));
    expect(hrefs).not.toContain(SIGN_IN_URL);
    expect(hrefs).not.toContain(SIGN_UP_URL);
  });

  test("links that open a new tab prerender into one", () => {
    expect(rules.prerender.map((rule) => rule.target_hint)).toEqual([
      undefined,
      "_blank",
    ]);
  });
});
