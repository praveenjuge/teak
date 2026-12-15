import { describe, expect, test } from "bun:test";
import { appPathFor, isAppPath, legacyHostRedirect } from "../legacyHost";

const get = (url: string, cookie?: string) =>
  new Request(url, cookie ? { headers: { cookie } } : undefined);

const locationOf = (response: Response | null) =>
  response?.headers.get("Location") ?? null;

describe("the old app.teakvault.com", () => {
  test("sends every visitor straight to teakvault.com/app, signed in or not", () => {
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
      for (const cookie of ["teak_session_hint=1", "wos-session=sealed"]) {
        const response = legacyHostRedirect(get(from, cookie));
        expect(response?.status).toBe(308);
        expect(locationOf(response)).toBe(to);
      }
    }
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
