import { describe, expect, test } from "bun:test";
import {
  DEFAULT_TEAK_DEV_APP_URL,
  resolveTeakDevApiUrl,
  resolveTeakDevAppUrl,
} from "../../web/devUrls";
import { isLocalDevelopmentHostname } from "../../web/localHosts";

describe("dev URL config", () => {
  test("uses the canonical Teak local defaults", () => {
    expect(resolveTeakDevAppUrl()).toBe(DEFAULT_TEAK_DEV_APP_URL);
    expect(resolveTeakDevApiUrl()).toBeUndefined();
  });

  test("normalizes overridden environment URLs", () => {
    expect(
      resolveTeakDevAppUrl({
        TEAK_DEV_APP_URL: "http://custom.teak.localhost:2468/path?tab=1#hash",
      })
    ).toBe("http://custom.teak.localhost:2468");
    expect(
      resolveTeakDevApiUrl({
        TEAK_DEV_API_URL: "http://api.custom.localhost:7777/api/?tab=1#hash",
      })
    ).toBe("http://api.custom.localhost:7777/api");
  });

  test("recognizes localhost and .localhost development hosts", () => {
    expect(isLocalDevelopmentHostname("localhost")).toBe(true);
    expect(isLocalDevelopmentHostname("127.0.0.1")).toBe(true);
    expect(isLocalDevelopmentHostname("app.teak.localhost")).toBe(true);
    expect(isLocalDevelopmentHostname("app.teakvault.com")).toBe(false);
  });
});
