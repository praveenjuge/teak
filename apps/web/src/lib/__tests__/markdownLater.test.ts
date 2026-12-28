import { expect, test } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import {
  loadedMarkdownTools,
  markdownTools,
  roughPlainText,
  roughTileText,
} from "../markdownLater";

test("a rough reading drops Markdown's marks and keeps the words", () => {
  expect(
    roughPlainText(
      "# Plans\n\n- [x] **Buy** [oat milk](https://x.test)\n> 3 &lt; 5 &amp; <b>go</b>"
    )
  ).toBe("Plans Buy oat milk 3 < 5 & go");
  expect(roughPlainText(undefined)).toBe("");
});

test("a rough tile splits a note at its first line", () => {
  expect(
    roughTileText({ content: "Groceries\n\nOat milk", type: "text" })
  ).toEqual({ body: "Oat milk", heading: "Groceries", title: "Groceries" });
  expect(roughTileText({ content: "> Be kind", type: "quote" })).toEqual({
    body: "Be kind",
    title: "Be kind",
  });
});

it.live("the tools load once and stay", () =>
  Effect.gen(function* () {
    const first = yield* markdownTools;
    expect(loadedMarkdownTools()).toBe(first);
    expect(
      first.cardTileText({
        content: "# Groceries\n\n**Oat** milk",
        type: "text",
      })
    ).toEqual({ body: "Oat milk", heading: "Groceries", title: "Groceries" });
  })
);
