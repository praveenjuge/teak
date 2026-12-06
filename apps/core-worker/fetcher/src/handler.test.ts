import { describe, expect, test } from "bun:test";
import type { PinnedFetch } from "../../../../packages/files-protocol/src/ssrf";
import { createFetcherHandler, MAX_REQUEST_BYTES } from "./handler";
import { FETCHER_HEADERS } from "./protocol";

const ONE_PIXEL_PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
  ),
  (char) => char.charCodeAt(0)
);

const PUBLIC = "93.184.216.34";

interface Call {
  addresses: string[];
  url: string;
}

const setup = (
  dns: Record<string, string[]>,
  respond: (url: string) => Response | Promise<Response>
) => {
  const calls: Call[] = [];
  const referers: (string | null)[] = [];
  const pinnedFetch: PinnedFetch = (url, addresses, init) => {
    calls.push({ addresses, url });
    const headers = new Headers(init.headers);
    referers.push(headers.get("referer"));
    return Promise.resolve(respond(url));
  };
  const handle = createFetcherHandler({
    pinnedFetch,
    resolveDns: (hostname) => Promise.resolve(dns[hostname] ?? []),
  });
  const fetchAsset = (body: unknown) =>
    handle(
      new Request("http://fetcher/fetch", {
        body: JSON.stringify(body),
        method: "POST",
      })
    );
  return { calls, fetchAsset, referers };
};

const FIGMA_PAGE = "https://www.figma.com/community/file/1234/kit?node-id=1";
const FIGMA_COVER = "https://s3-alpha.figma.com/hub/file/1234/cover.png";

describe("link fetcher", () => {
  test("returns an image's bytes, type and dimensions, pinned to the checked address", async () => {
    const { calls, fetchAsset } = setup(
      { "cdn.example": [PUBLIC] },
      () =>
        new Response(ONE_PIXEL_PNG, {
          headers: { "content-type": "image/png" },
        })
    );
    const response = await fetchAsset({
      kind: "image",
      url: "https://cdn.example/a.png",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get(FETCHER_HEADERS.contentType)).toBe("image/png");
    expect(response.headers.get(FETCHER_HEADERS.width)).toBe("1");
    expect(response.headers.get(FETCHER_HEADERS.height)).toBe("1");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(ONE_PIXEL_PNG);
    expect(calls).toEqual([
      { addresses: [PUBLIC], url: "https://cdn.example/a.png" },
    ]);
  });

  test.each([
    ["a hostname resolving to loopback", { "evil.example": ["127.0.0.1"] }],
    [
      "a hostname resolving to cloud metadata",
      { "evil.example": ["169.254.169.254"] },
    ],
    [
      "a hostname with one private address among public ones",
      { "evil.example": [PUBLIC, "10.0.0.5"] },
    ],
  ])("refuses %s without connecting", async (_name, dns) => {
    const { calls, fetchAsset } = setup(dns, () => new Response(ONE_PIXEL_PNG));
    const response = await fetchAsset({
      kind: "image",
      url: "https://evil.example/a.png",
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      error: "skipped",
      reason: "blocked_url",
    });
    expect(calls).toEqual([]);
  });

  test("refuses a redirect to a private address before following it", async () => {
    const { calls, fetchAsset } = setup(
      { "cdn.example": [PUBLIC], "internal.example": ["192.168.1.10"] },
      () => Response.redirect("https://internal.example/secret.png", 302)
    );
    const response = await fetchAsset({
      kind: "image",
      url: "https://cdn.example/a.png",
    });
    expect(await response.json()).toMatchObject({ reason: "blocked_url" });
    expect(calls.map((call) => call.url)).toEqual([
      "https://cdn.example/a.png",
    ]);
  });

  test("presents as a browser with the page's origin as the Referer on every redirect hop", async () => {
    // s3-alpha.figma.com's bot control answers 403 to non-browser agents.
    const { calls, fetchAsset, referers } = setup(
      { "cdn.figma.example": [PUBLIC], "s3-alpha.figma.com": [PUBLIC] },
      (url) =>
        url === FIGMA_COVER
          ? Response.redirect("https://cdn.figma.example/cover.png", 302)
          : new Response(ONE_PIXEL_PNG, {
              headers: { "content-type": "image/png" },
            })
    );
    const response = await fetchAsset({
      kind: "image",
      pageUrl: FIGMA_PAGE,
      url: FIGMA_COVER,
    });
    expect(response.status).toBe(200);
    expect(calls.map((call) => call.url)).toEqual([
      FIGMA_COVER,
      "https://cdn.figma.example/cover.png",
    ]);
    expect(referers).toEqual([
      "https://www.figma.com/",
      "https://www.figma.com/",
    ]);
  });

  test("drops the Referer on a hop from an https page to http", async () => {
    const { fetchAsset, referers } = setup(
      { "cdn.example": [PUBLIC], "plain.example": [PUBLIC] },
      (url) =>
        url.startsWith("https:")
          ? Response.redirect("http://plain.example/a.png", 302)
          : new Response(ONE_PIXEL_PNG, {
              headers: { "content-type": "image/png" },
            })
    );
    const response = await fetchAsset({
      kind: "image",
      pageUrl: FIGMA_PAGE,
      url: "https://cdn.example/a.png",
    });
    expect(response.status).toBe(200);
    expect(referers).toEqual(["https://www.figma.com/", null]);
  });

  test("still refuses a private address when the page is public", async () => {
    const { calls, fetchAsset } = setup(
      { "evil.example": ["10.0.0.5"] },
      () => new Response(ONE_PIXEL_PNG)
    );
    const response = await fetchAsset({
      kind: "image",
      pageUrl: FIGMA_PAGE,
      url: "https://evil.example/a.png",
    });
    expect(await response.json()).toMatchObject({ reason: "blocked_url" });
    expect(calls).toEqual([]);
  });

  test.each([
    [
      "an HTTP error",
      () => new Response("gone", { status: 404 }),
      { reason: "http_error", status: 404 },
    ],
    [
      "a type that is not an image",
      () =>
        new Response("<html>", { headers: { "content-type": "text/html" } }),
      { reason: "unsupported_type" },
    ],
    [
      "bytes that are not a readable image",
      () =>
        new Response("not a png", { headers: { "content-type": "image/png" } }),
      { reason: "invalid_image" },
    ],
  ])("skips %s", async (_name, respond, expected) => {
    const { fetchAsset } = setup({ "cdn.example": [PUBLIC] }, respond);
    const response = await fetchAsset({
      kind: "image",
      url: "https://cdn.example/a.png",
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "skipped", ...expected });
  });

  test.each([
    { kind: "image" },
    { kind: "image", pageUrl: "javascript:alert(1)", url: "https://a/b.png" },
    {
      kind: "image",
      padding: "x".repeat(MAX_REQUEST_BYTES),
      url: "https://cdn.example/a.png",
    },
  ])("rejects an invalid request %#", async (body) => {
    const { fetchAsset } = setup({}, () => new Response(ONE_PIXEL_PNG));
    expect((await fetchAsset(body)).status).toBe(400);
  });
});
