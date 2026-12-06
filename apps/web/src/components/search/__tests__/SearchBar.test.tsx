import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SearchBar } from "../SearchBar";

const noop = () => undefined;

test("the search box takes no more than the URL and search backend keep", () => {
  const markup = renderToStaticMarkup(
    <SearchBar
      filterTags={[]}
      hexFilters={[]}
      hueFilters={[]}
      keywordTags={[]}
      onClearAll={noop}
      onKeyDown={noop}
      onRemoveFilter={noop}
      onRemoveHexFilter={noop}
      onRemoveHueFilter={noop}
      onRemoveKeyword={noop}
      onRemoveStyleFilter={noop}
      onRemoveTimeFilter={noop}
      onSearchChange={noop}
      searchQuery=""
      styleFilters={[]}
    />
  );
  expect(markup).toContain('maxLength="500"');
});
