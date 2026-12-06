import { describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { renderToStaticMarkup } from "react-dom/server";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({
    settings: { disableIframePageLoading: true },
    url: "https://app.teakvault.com/open/k1",
  });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { ArchiveFrame } = await import("../ArchivedCopyView");

const ARCHIVE_URL =
  "https://files.teakvault.com/users/u/cards/k1/page-archive/a-archive.html?exp=1&sig=s";

describe("the archived copy's frame", () => {
  test("loads the copy sandboxed, with no scripts, no same origin and no referrer", () => {
    const container = document.createElement("div");
    container.innerHTML = renderToStaticMarkup(
      <ArchiveFrame host="example.com" src={ARCHIVE_URL} />
    );
    const frame = container.querySelector("iframe");
    expect(frame?.getAttribute("sandbox")).toBe(
      "allow-popups allow-popups-to-escape-sandbox"
    );
    expect(frame?.getAttribute("sandbox")).not.toContain("allow-scripts");
    expect(frame?.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(frame?.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(frame?.getAttribute("src")).toBe(ARCHIVE_URL);
    expect(frame?.getAttribute("title")).toBe("Archived copy of example.com");
  });
});
