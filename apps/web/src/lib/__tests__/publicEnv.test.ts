import { afterEach, describe, expect, test } from "bun:test";
import { appApiBase, devToolsOrigin, filesOrigin } from "../public-env";
import { buildContentSecurityPolicy } from "../security-headers";

const previous = {
  api: process.env.VITE_PUBLIC_API_URL,
  files: process.env.VITE_PUBLIC_FILES_BASE,
  devTools: process.env.VITE_PUBLIC_DEVTOOLS_URL,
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
  restore("VITE_PUBLIC_FILES_BASE", previous.files);
  restore("VITE_PUBLIC_DEVTOOLS_URL", previous.devTools);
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
      "the local stack's teak-api in development",
      "http://localhost:4615/api",
      "development" as const,
      "http://localhost:4615/api",
    ],
    [
      "nowhere when it isn't https in production",
      "http://localhost:4615/api",
      "production" as const,
      null,
    ],
    [
      "nowhere when it has a query",
      "https://teakvault.com/api?x=1",
      "production" as const,
      null,
    ],
    ["nowhere when it isn't set", undefined, "production" as const, null],
  ])("is %s", (_name, apiUrl, environment, base) => {
    restore("VITE_PUBLIC_API_URL", apiUrl);
    expect(appApiBase(environment)).toBe(base);
  });
});

describe("the files origin the page connects to early", () => {
  test.each([
    [
      "a self-hosted files host",
      " https://files.example.com/worker ",
      "https://files.example.com",
    ],
    [
      "Teak's own files host otherwise",
      undefined,
      "https://files.teakvault.com",
    ],
    [
      "Teak's own files host when the configured one isn't https",
      "http://files.example.com",
      "https://files.teakvault.com",
    ],
  ])("is %s", (_name, filesBase, origin) => {
    restore("VITE_PUBLIC_FILES_BASE", filesBase);
    expect(filesOrigin()).toBe(origin);
  });
});

describe("bun run dev's Effect DevTools relay", () => {
  test("is used only in development, on this machine", () => {
    restore("VITE_PUBLIC_DEVTOOLS_URL", "http://127.0.0.1:4567");
    expect(devToolsOrigin("development")).toBe("http://127.0.0.1:4567");
    expect(devToolsOrigin("production")).toBeNull();
    expect(devToolsOrigin("test")).toBeNull();
    restore("VITE_PUBLIC_DEVTOOLS_URL", "http://example.com:4567");
    expect(devToolsOrigin("development")).toBeNull();
  });

  test("the page may open its WebSocket in development", () => {
    restore("VITE_PUBLIC_DEVTOOLS_URL", "http://127.0.0.1:4567");
    expect(buildContentSecurityPolicy("development")).toContain(
      "ws://127.0.0.1:4567"
    );
    expect(buildContentSecurityPolicy("production")).not.toContain("4567");
  });
});
