import { describe, expect, test } from "bun:test";
import {
  appPathFor,
  hasUnsentOfflineSaves,
  isAppPath,
  legacyHostRedirect,
} from "../legacyHost";

const get = (url: string, cookie?: string) =>
  new Request(url, cookie ? { headers: { cookie } } : undefined);

const locationOf = (response: Response | null) =>
  response?.headers.get("Location") ?? null;

describe("the old app.teakvault.com", () => {
  test("sends a visitor without a session straight to teakvault.com/app", () => {
    for (const [from, to] of [
      ["https://app.teakvault.com/", "https://teakvault.com/app/"],
      [
        "https://app.teakvault.com/settings/plan?checkout=success",
        "https://teakvault.com/app/settings/plan?checkout=success",
      ],
      [
        "https://app.teakvault.com/?card=abc",
        "https://teakvault.com/app/?card=abc",
      ],
      [
        "https://app.teakvault.com/app/open/abc",
        "https://teakvault.com/app/open/abc",
      ],
    ]) {
      const response = legacyHostRedirect(get(from, "teak_session_hint=1"));
      expect(response?.status).toBe(308);
      expect(locationOf(response)).toBe(to);
    }
  });

  test("keeps a signed-in visitor on the old host, under /app", () => {
    const session = "wos-session=sealed; other=1";
    const moved = legacyHostRedirect(
      get("https://app.teakvault.com/favorites?q=x", session)
    );
    expect(moved?.status).toBe(308);
    expect(locationOf(moved)).toBe(
      "https://app.teakvault.com/app/favorites?q=x"
    );
    expect(
      legacyHostRedirect(
        get("https://app.teakvault.com/app/favorites", session)
      )
    ).toBeNull();
  });

  test("leaves every other host alone", () => {
    expect(
      legacyHostRedirect(get("https://teakvault.com/settings"))
    ).toBeNull();
    expect(legacyHostRedirect(get("http://localhost:3000/"))).toBeNull();
  });
});

describe("app paths", () => {
  test("tells the app's paths from the site's", () => {
    expect(isAppPath("/app")).toBe(true);
    expect(isAppPath("/app/")).toBe(true);
    expect(isAppPath("/app/settings")).toBe(true);
    expect(isAppPath("/apps")).toBe(false);
    expect(isAppPath("/application")).toBe(false);
    expect(isAppPath("/")).toBe(false);
    expect(isAppPath("/docs/app")).toBe(false);
  });

  test("moves an old path under /app once", () => {
    expect(appPathFor("/")).toBe("/app/");
    expect(appPathFor("/tags")).toBe("/app/tags");
    expect(appPathFor("/app/tags")).toBe("/app/tags");
  });
});

describe("unsent offline saves", () => {
  const storage = (entries: Record<string, string>): Storage => {
    const keys = Object.keys(entries);
    return {
      length: keys.length,
      key: (index: number) => keys[index] ?? null,
      getItem: (key: string) => entries[key] ?? null,
    } as Storage;
  };

  test("counts only a set flag", () => {
    expect(hasUnsentOfflineSaves(storage({}))).toBe(false);
    expect(
      hasUnsentOfflineSaves(storage({ "teak.sync.unsent.user_1": "0" }))
    ).toBe(false);
    expect(
      hasUnsentOfflineSaves(
        storage({ theme: "dark", "teak.sync.unsent.user_1": "1" })
      )
    ).toBe(true);
  });
});
