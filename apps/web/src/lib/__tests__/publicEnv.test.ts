import { afterEach, describe, expect, test } from "bun:test";
import { appApiBase, filesOrigin } from "../public-env";

const previous = {
  api: process.env.VITE_PUBLIC_API_URL,
  files: process.env.VITE_PUBLIC_FILES_BASE,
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
