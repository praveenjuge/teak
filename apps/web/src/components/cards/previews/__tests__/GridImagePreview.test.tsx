import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// The real hooks, over a fake app API.
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const render = (node: ReactNode) =>
  renderToStaticMarkup(<transport.Provider>{node}</transport.Provider>);

const { GridImagePreview } = await import("../GridImagePreview");

const GRID = "https://files.teakvault.com/__images/v1/grid/u/c/a.jpg?sig=1";
const COMPACT =
  "https://files.teakvault.com/__images/v1/compact/u/c/a.jpg?sig=1";

describe("GridImagePreview", () => {
  test("loads lazily, at the shape of the picture before it arrives", () => {
    const markup = render(
      <GridImagePreview height={300} imageUrl={GRID} width={400} />
    );
    expect(markup).toContain('loading="lazy"');
    expect(markup).toMatch(/aspect-ratio:\s*1\.33/);
  });

  test("loads a card above the fold first", () => {
    const markup = render(<GridImagePreview imageUrl={GRID} isPriority />);
    expect(markup).toContain('loading="eager"');
    expect(markup).toContain('fetchPriority="high"');
  });

  test("offers the compact rendition for narrow columns, and no second request without one", () => {
    expect(
      render(<GridImagePreview compactUrl={COMPACT} imageUrl={GRID} />)
    ).toContain(
      `srcSet="${COMPACT.replaceAll("&", "&amp;")} 256w, ${GRID} 512w"`
    );
    expect(render(<GridImagePreview imageUrl={GRID} />)).not.toContain(
      "srcSet"
    );
  });
});
