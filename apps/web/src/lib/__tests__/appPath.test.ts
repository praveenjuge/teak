import { expect, test } from "bun:test";
import { isAppPath, oldAddressRedirect } from "../appPath";

test("tells the app's paths from the site's", () => {
  expect(isAppPath("/app")).toBe(true);
  expect(isAppPath("/app/")).toBe(true);
  expect(isAppPath("/app/settings")).toBe(true);
  expect(isAppPath("/apps")).toBe(false);
  expect(isAppPath("/application")).toBe(false);
  expect(isAppPath("/")).toBe(false);
  expect(isAppPath("/docs/app")).toBe(false);
});

test("sends the old address's bare /app to the new one", () => {
  const moved = oldAddressRedirect(
    new Request("https://app.teakvault.com/app?card=abc")
  );
  expect(moved?.status).toBe(308);
  expect(moved?.headers.get("Location")).toBe(
    "https://teakvault.com/app?card=abc"
  );
  expect(
    oldAddressRedirect(new Request("https://teakvault.com/app"))
  ).toBeNull();
});
