import { describe, expect, test } from "bun:test";
import { askedPage } from "../serveSite";

const asked = (path: string) =>
  askedPage(
    new Request(`https://teakvault.com${path}`, {
      headers: { Accept: "text/markdown", "If-None-Match": '"abc"' },
      method: "HEAD",
    })
  );

describe("askedPage", () => {
  test("is the page a rewritten Markdown request was for", () => {
    expect(asked("/__markdown/").url).toBe("https://teakvault.com/");
    const docs = asked("/__markdown/docs/testing?q=1");
    expect(docs.url).toBe("https://teakvault.com/docs/testing?q=1");
    expect(docs.method).toBe("HEAD");
    expect(docs.headers.get("If-None-Match")).toBe('"abc"');
  });

  test("leaves every other request as it is", () => {
    for (const path of ["/docs", "/__markdown", "/__markdownish/docs"]) {
      expect(asked(path).url).toBe(`https://teakvault.com${path}`);
    }
  });
});
