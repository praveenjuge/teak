import { describe, expect, test } from "bun:test";
import { keepsLinkHint, sendScriptsAsEarlyHints } from "../earlyHints";

const hint = (rel: string, href: string) => ({ hint: { href, rel } });

describe("keepsLinkHint", () => {
  test("keeps preloads, preconnects and the main scripts", () => {
    expect(keepsLinkHint(hint("preload", "/app/assets/globals-a1.css"))).toBe(
      true
    );
    expect(
      keepsLinkHint(hint("preconnect", "https://files.teakvault.com"))
    ).toBe(true);
    for (const name of ["react", "effect", "ui", "index"]) {
      expect(
        keepsLinkHint(hint("modulepreload", `/app/assets/${name}-Ab_1-c.js`))
      ).toBe(true);
    }
  });

  test("leaves the other scripts and hints to the HTML", () => {
    expect(
      keepsLinkHint(hint("modulepreload", "/app/assets/LibraryScreen-Ab1.js"))
    ).toBe(false);
    expect(
      keepsLinkHint(hint("modulepreload", "/app/assets/ui-kit/Button-Ab1.js"))
    ).toBe(false);
    expect(
      keepsLinkHint(hint("dns-prefetch", "https://files.teakvault.com"))
    ).toBe(false);
  });
});

describe("sendScriptsAsEarlyHints", () => {
  test("sends module scripts as CORS script preloads", () => {
    const headers = new Headers();
    headers.append(
      "Link",
      "</app/assets/globals-a1.css>; rel=preload; as=style"
    );
    headers.append(
      "Link",
      "</app/assets/react-B2.js>; rel=modulepreload; as=script"
    );
    headers.append(
      "Link",
      '</app/assets/Allo-latin-C3.woff2>; rel=preload; as=font; crossorigin; type="font/woff2"'
    );
    sendScriptsAsEarlyHints(headers);
    expect(headers.get("Link")).toBe(
      '</app/assets/globals-a1.css>; rel=preload; as=style, </app/assets/react-B2.js>; rel=preload; as=script; crossorigin, </app/assets/Allo-latin-C3.woff2>; rel=preload; as=font; crossorigin; type="font/woff2"'
    );
  });

  test("leaves a header without module scripts alone", () => {
    const headers = new Headers({ Link: "<https://x.test>; rel=preconnect" });
    sendScriptsAsEarlyHints(headers);
    expect(headers.get("Link")).toBe("<https://x.test>; rel=preconnect");
  });
});
