import { afterEach, describe, expect, test } from "bun:test";
import { DEFAULT_TEAK_DEV_CONVEX_URL } from "@teak/convex/devUrls";
import { appApiBase, filesOrigin } from "../public-env";

const previous = {
  api: process.env.VITE_PUBLIC_API_URL,
  convex: process.env.VITE_PUBLIC_CONVEX_URL,
  files: process.env.VITE_PUBLIC_FILES_BASE,
  site: process.env.VITE_PUBLIC_CONVEX_SITE_URL,
};

const restore = (name: string, value: string | undefined) => {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
};

afterEach(() => {
  restore("VITE_PUBLIC_API_URL", previous.api);
  restore("VITE_PUBLIC_CONVEX_URL", previous.convex);
  restore("VITE_PUBLIC_FILES_BASE", previous.files);
  restore("VITE_PUBLIC_CONVEX_SITE_URL", previous.site);
});

describe("where the app API lives", () => {
  test.each([
    [
      "Teak's edge proxy when one is configured",
      "https://teakvault.com/api/",
      "production" as const,
      "https://teakvault.com/api",
    ],
    [
      "the local stack's edge proxy in development",
      "http://localhost:4615/api",
      "development" as const,
      "http://localhost:4615/api",
    ],
    [
      "the deployment's site when the edge proxy isn't https in production",
      "http://localhost:4615/api",
      "production" as const,
      "https://happy-otter-123.convex.site",
    ],
    [
      "the deployment's site when the edge proxy has a query",
      "https://teakvault.com/api?x=1",
      "production" as const,
      "https://happy-otter-123.convex.site",
    ],
    [
      "the deployment's site without an edge proxy",
      undefined,
      "production" as const,
      "https://happy-otter-123.convex.site",
    ],
  ])("is %s", (_name, apiUrl, environment, base) => {
    restore("VITE_PUBLIC_API_URL", apiUrl);
    restore(
      "VITE_PUBLIC_CONVEX_SITE_URL",
      "https://happy-otter-123.convex.site"
    );
    expect(appApiBase(environment)).toBe(base);
  });

  test("is the Convex URL's .convex.site twin when nothing else is set", () => {
    restore("VITE_PUBLIC_API_URL", undefined);
    restore("VITE_PUBLIC_CONVEX_SITE_URL", undefined);
    restore("VITE_PUBLIC_CONVEX_URL", "https://happy-otter-123.convex.cloud");
    expect(appApiBase("production")).toBe(
      "https://happy-otter-123.convex.site"
    );
  });
});

describe("the files origin the page connects to early", () => {
  test.each([
    [
      "a self-hosted files host",
      "https://backend.example",
      " https://files.example.com/worker ",
      "https://files.example.com",
    ],
    [
      "the development Core Worker for the development deployment",
      DEFAULT_TEAK_DEV_CONVEX_URL,
      undefined,
      "https://core-worker-dev.praveenjuge.workers.dev",
    ],
    [
      "Teak's own files host otherwise",
      "https://other-deployment-1.convex.cloud",
      undefined,
      "https://files.teakvault.com",
    ],
    [
      "Teak's own files host when the configured one isn't https",
      "https://backend.example",
      "http://files.example.com",
      "https://files.teakvault.com",
    ],
  ])("is %s", (_name, convexUrl, filesBase, origin) => {
    restore("VITE_PUBLIC_CONVEX_URL", convexUrl);
    restore("VITE_PUBLIC_FILES_BASE", filesBase);
    expect(filesOrigin()).toBe(origin);
  });
});
