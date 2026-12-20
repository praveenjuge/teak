import { describe, expect, test } from "bun:test";
import { filesOrigin } from "@/lib/public-env";
import { getFaviconUrl } from "../SiteFavicon";

describe("getFaviconUrl", () => {
  test("asks the files host, never a third party", () => {
    expect(getFaviconUrl("www.Example.com")).toBe(
      `${filesOrigin()}/__site-icons/v1/example.com`
    );
    expect(getFaviconUrl(undefined)).toBeUndefined();
    expect(getFaviconUrl("localhost")).toBeUndefined();
  });
});
