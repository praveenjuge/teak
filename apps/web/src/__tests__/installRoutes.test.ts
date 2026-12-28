import { describe, expect, test } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { installFiles } from "../lib/installFiles";
import {
  handleShareAction,
  handleShareVisit,
} from "../lib/share/shareActionRoute";
import { webManifest } from "../lib/webManifest";

const installFile = (path: string) => {
  const file = installFiles.find((entry) => entry.path === path);
  if (!file) {
    throw new Error(`${path} is not an install file`);
  }
  return file;
};

const staticHeaders = Effect.fnUntraced(function* (path: string) {
  const rules = yield* Effect.promise(() =>
    Bun.file(new URL("../../public/_headers", import.meta.url)).text()
  );
  const block = rules
    .split(/\n\s*\n/)
    .find((chunk) =>
      chunk
        .split("\n")
        .some((line) => line.trim() === path && !line.startsWith(" "))
    );
  return new Headers(
    (block ?? "")
      .split("\n")
      .filter((line) => line.startsWith("  "))
      .map((line) => {
        const [name, ...value] = line.trim().split(":");
        return [name, value.join(":").trim()] as [string, string];
      })
  );
});

describe("the installed web app", () => {
  it.live(
    "a share sent the way its manifest describes reaches the composer",
    () =>
      Effect.gen(function* () {
        const target = webManifest().share_target;
        const { files, ...textParams } = target.params;
        const form = new FormData();
        for (const name of Object.values(textParams)) {
          form.set(name, `shared ${name}`);
        }
        form.append(
          files[0].name,
          new File(["png"], "a.png", { type: "image/png" })
        );
        const response = yield* handleShareAction(
          new Request(new URL(target.action, "https://teak.test"), {
            method: target.method,
            body: form,
          })
        );
        const location = new URL(response.headers.get("location") ?? "");
        for (const name of Object.values(textParams)) {
          expect(location.searchParams.get(name)).toBe(`shared ${name}`);
        }
        expect(location.searchParams.get("share")).toBe("missing");
      })
  );

  it.live("/app/manifest.webmanifest is served as a web app manifest", () =>
    Effect.gen(function* () {
      const file = installFile("/app/manifest.webmanifest");
      expect(JSON.parse(file.source)).toEqual(webManifest());
      const headers = yield* staticHeaders("/app/manifest.webmanifest");
      expect(headers.get("content-type")).toBe("application/manifest+json");
    })
  );

  it.live("/app/sw.js is a worker allowed to control the whole app", () =>
    Effect.gen(function* () {
      const file = installFile("/app/sw.js");
      expect(file.contentType).toContain("text/javascript");
      expect(file.source).toContain('addEventListener("fetch"');
      const headers = yield* staticHeaders("/app/sw.js");
      expect(headers.get("service-worker-allowed")).toBe("/app/");
      expect(headers.get("cache-control")).toBe("no-cache");
    })
  );
});

describe("/app/share without the service worker", () => {
  const post = (form: FormData) =>
    handleShareAction(
      new Request("https://teak.test/app/share", { method: "POST", body: form })
    );

  it.live("sends the text on to the composer", () =>
    Effect.gen(function* () {
      const form = new FormData();
      form.set("title", "Example");
      form.set("url", "https://example.com/a");
      const response = yield* post(form);
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe(
        "https://teak.test/app/?compose=1&title=Example&url=https%3A%2F%2Fexample.com%2Fa"
      );
    })
  );

  it.live(
    "says shared files were lost, since they can't follow a redirect",
    () =>
      Effect.gen(function* () {
        const form = new FormData();
        form.set("text", "hi");
        form.append("files", new File(["png"], "a.png", { type: "image/png" }));
        const response = yield* post(form);
        expect(response.headers.get("location")).toBe(
          "https://teak.test/app/?compose=1&text=hi&share=missing"
        );
      })
  );

  test("a visit, not a share, goes to the library", () => {
    const response = handleShareVisit(
      new Request("https://teak.test/app/share")
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://teak.test/app/");
  });
});
