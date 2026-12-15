import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { NoSearchResults } from "../NoSearchResults";

const noop = () => undefined;
const wordChip = { key: "keyword-zzzqqq", label: "zzzqqq", onRemove: noop };

const render = (props: {
  chips: (typeof wordChip)[];
  hasFilters: boolean;
  query: string;
}) => renderToStaticMarkup(<NoSearchResults onClearAll={noop} {...props} />);

test("a words-only search offers Clear search, even once the words are chips", () => {
  for (const chips of [[], [wordChip]]) {
    const markup = render({ chips, hasFilters: false, query: "zzzqqq" });
    expect(markup).toContain("Clear search");
    expect(markup).not.toContain("Clear filters");
  }
});

test("a search narrowed by a filter offers Clear filters", () => {
  const tagChip = { key: "tag-filter", label: "#design", onRemove: noop };
  expect(
    render({ chips: [wordChip, tagChip], hasFilters: true, query: "zzzqqq" })
  ).toContain("Clear filters");
  expect(render({ chips: [tagChip], hasFilters: true, query: "" })).toContain(
    "Clear filters"
  );
});
