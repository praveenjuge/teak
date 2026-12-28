import { Effect } from "effect";
import { runPage } from "../effect/page";
import { published } from "../helpers/env";
import { expect, test } from "../helpers/test";

test("docs WebMCP page renders with the support checker", ({
  app,
  browser,
  screen,
}) =>
  runPage(
    Effect.gen(function* () {
      yield* Effect.promise(() => app.open("/docs/webmcp/"));
      yield* Effect.promise(() => expect(browser.locator("h1")).toBeVisible());
      yield* Effect.promise(() =>
        expect(browser.locator("body")).toContainText("teak_v1_search_cards")
      );
      yield* Effect.promise(() =>
        expect(browser.locator("body")).toContainText("teak_v1_get_card")
      );

      const status = screen.getByTestId("webmcp-status");
      yield* Effect.promise(() => expect(status).toBeVisible());
      yield* Effect.promise(() =>
        expect(status).toHaveAttribute("data-supported", /true|false/)
      );
    })
  ));

test("docs llms.txt links the WebMCP page", () =>
  runPage(
    Effect.gen(function* () {
      const response = yield* Effect.promise(() =>
        fetch(`${published.siteUrl}/llms.txt`)
      );
      expect(response.status).toBe(200);
      const body = yield* Effect.promise(() => response.text());
      expect(body).toContain("/docs/webmcp");
    })
  ));

test("docs WebMCP markdown mirror is published", () =>
  runPage(
    Effect.gen(function* () {
      const response = yield* Effect.promise(() =>
        fetch(`${published.siteUrl}/docs/webmcp.md`)
      );
      expect(response.status).toBe(200);
      const body = yield* Effect.promise(() => response.text());
      expect(body).toContain("teak_v1_search_cards");
    })
  ));

test("docs agent pages point to WebMCP", ({ app, browser, screen }) =>
  runPage(
    Effect.gen(function* () {
      yield* Effect.promise(() => app.open("/docs/ai-agents/"));
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("link", { name: "WebMCP", exact: false }).first()
        ).toBeVisible()
      );

      yield* Effect.promise(() => app.open("/docs/mcp/"));
      yield* Effect.promise(() =>
        expect(browser.locator("body")).toContainText("WebMCP")
      );
    })
  ));
