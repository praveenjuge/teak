import { describe, expect, mock, test } from "bun:test";
import React, { type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const realCardUi = await import("@/components/ui/card");

// The real hooks, over a fake app API.
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const renderMarkup = (node: ReactNode) =>
  renderToStaticMarkup(<transport.Provider>{node}</transport.Provider>);

mock.module("antd", () => ({
  Image: ({ src, alt, className, ...props }: any) =>
    React.createElement("img", { src, alt, className, ...props }),
}));

mock.module("@/components/ui/context-menu", () => ({
  ContextMenu: ({ children }: any) =>
    React.createElement("div", { className: "context-menu" }, children),
  ContextMenuTrigger: ({ render }: any) =>
    React.createElement("div", { className: "context-trigger" }, render),
  ContextMenuContent: ({ children }: any) =>
    React.createElement("div", { className: "context-content" }, children),
  ContextMenuItem: ({ children, "aria-keyshortcuts": keys }: any) =>
    React.createElement(
      "div",
      {
        "aria-keyshortcuts": keys,
        className: "context-item",
        role: "menuitem",
      },
      children
    ),
  ContextMenuSeparator: () =>
    React.createElement("div", { className: "context-separator" }),
  ContextMenuShortcut: ({ children }: any) =>
    React.createElement("kbd", null, children),
}));

mock.module("@/components/ui/card", () => ({
  ...realCardUi,
  Card: ({ children, className, "aria-keyshortcuts": keys }: any) =>
    React.createElement(
      "div",
      { "aria-keyshortcuts": keys, className, "data-card": "" },
      children
    ),
  CardContent: ({ children }: any) =>
    React.createElement("div", { className: "card-content" }, children),
}));

mock.module("@/components/ui/checkbox", () => ({
  Checkbox: ({ checked, className }: any) =>
    React.createElement("input", {
      type: "checkbox",
      checked,
      className,
      readOnly: true,
    }),
}));

mock.module("../previews/GridDocumentPreview", () => ({
  GridDocumentPreview: () => React.createElement("div"),
}));

mock.module("../previews/GridImagePreview", () => ({
  GridImagePreview: () => React.createElement("div"),
}));

mock.module("../previews/GridVideoPreview", () => ({
  GridVideoPreview: (props: Record<string, unknown>) =>
    React.createElement("div", {
      "data-video-props": JSON.stringify({
        scrub: props.scrub,
        scrubKey: props.scrubKey,
        scrubUrl: props.scrubUrl,
      }),
    }),
}));

const { Card } = await import("../Card");

const createLinkCard = (overrides?: Record<string, unknown>) => ({
  _id: "card_123",
  _creationTime: Date.now(),
  userId: "user_123",
  content: "Link card",
  type: "link",
  url: "https://x.com/teak/status/123",
  createdAt: Date.now(),
  updatedAt: Date.now(),
  ...overrides,
});

describe("Cards/Card", () => {
  test("prefers attached X image media over screenshot in masonry preview", () => {
    const markup = renderMarkup(
      <Card
        card={
          createLinkCard({
            screenshotUrl: "https://example.com/screenshot.jpg",
            metadata: {
              linkPreview: {
                status: "success",
                title: "Post with images",
                screenshotWidth: 800,
                screenshotHeight: 600,
              },
            },
            linkPreviewMedia: [
              {
                type: "image",
                url: "https://example.com/attached-image.jpg",
                width: 1200,
                height: 900,
              },
            ],
          }) as any
        }
      />
    );

    expect(markup).toContain("attached-image.jpg");
    expect(markup).not.toContain("screenshot.jpg");
  });

  test("shows a link image whose size was never stored at a fixed height", () => {
    const markup = renderMarkup(
      <Card
        card={
          createLinkCard({
            linkPreviewImageUrl: "https://example.com/unsized.jpg",
            metadata: {
              linkPreview: { status: "success", title: "Older link" },
            },
          }) as any
        }
      />
    );

    expect(markup).toContain('src="https://example.com/unsized.jpg"');
    expect(markup).not.toContain("aspect-ratio");
  });

  test("prefers a screenshot of known size over a preview image without one", () => {
    const markup = renderMarkup(
      <Card
        card={
          createLinkCard({
            linkPreviewImageUrl: "https://example.com/unsized.jpg",
            screenshotUrl: "https://example.com/screenshot.jpg",
            metadata: {
              linkPreview: {
                status: "success",
                title: "Older link",
                screenshotWidth: 800,
                screenshotHeight: 600,
              },
            },
          }) as any
        }
      />
    );

    expect(markup).toContain('src="https://example.com/screenshot.jpg"');
    expect(markup).not.toContain("unsized.jpg");
  });

  test("falls back to an unsized screenshot when the link has no other image", () => {
    const markup = renderMarkup(
      <Card
        card={
          createLinkCard({
            screenshotUrl: "https://example.com/screenshot.jpg",
            metadata: {
              linkPreview: { status: "success", title: "Screenshot only" },
            },
          }) as any
        }
      />
    );

    expect(markup).toContain('src="https://example.com/screenshot.jpg"');
  });

  test("offers no copy for an SVG image, which the clipboard cannot hold", () => {
    const image = (mimeType: string) =>
      renderMarkup(
        <Card
          card={
            createLinkCard({
              type: "image",
              url: undefined,
              fileMetadata: { mimeType },
            }) as any
          }
        />
      );
    expect(image("image/png")).toContain("Copy image");
    expect(image("image/svg+xml")).not.toContain("Copy image");
  });

  test("shows a note's angle brackets and ampersands as typed", () => {
    const markup = renderMarkup(
      <Card
        card={
          createLinkCard({
            type: "text",
            url: undefined,
            content: "3 &lt; 5 &amp;&amp; &lt;b&gt;",
          }) as any
        }
      />
    );
    expect(markup).toContain(">3 &lt; 5 &amp;&amp; &lt;b&gt;</p>");
    expect(markup).not.toContain("&amp;lt;");
  });

  test("keeps a link to its name in the grid, leaving the words saved with it for the card", () => {
    const markup = renderMarkup(
      <Card
        card={
          createLinkCard({
            content: "Read this https://example.com/a later",
            url: "https://example.com/a",
            metadata: {
              linkPreview: { status: "success", title: "Example" },
            },
          }) as any
        }
      />
    );
    expect(markup).toContain(">Example</p>");
    expect(markup).not.toContain("Read this");
  });
});

describe("Cards/Card redesign", () => {
  const linkWithPreview = (overrides?: Record<string, unknown>) =>
    createLinkCard({
      url: "https://www.example.com/story",
      metadata: {
        linkPreview: {
          status: "success",
          title: "A story worth keeping",
          imageWidth: 1200,
          imageHeight: 630,
        },
      },
      linkPreviewImageUrl: "https://example.com/og.jpg",
      ...overrides,
    });

  const pricedLink = (
    price: { amount: number; currency?: string } | undefined,
    withImage = true
  ) =>
    linkWithPreview({
      metadata: {
        linkPreview: {
          status: "success",
          title: "Desk lamp",
          ...(withImage ? { imageWidth: 1200, imageHeight: 630 } : {}),
        },
        linkCategory: {
          category: "product",
          fetchedAt: 1,
          sourceUrl: "https://www.example.com/story",
          ...(price ? { price } : {}),
        },
      },
      ...(withImage ? {} : { linkPreviewImageUrl: undefined }),
    });

  test.each([
    [{ amount: 24.99, currency: "USD" }, "$24.99"],
    [{ amount: 1299, currency: "EUR" }, "€1,299.00"],
    [{ amount: 1_299_999, currency: "JPY" }, "¥1,299,999"],
    [{ amount: 0, currency: "USD" }, "Free"],
    [{ amount: 12.5 }, "12.5"],
    [{ amount: 7, currency: "NOTACODE" }, "7"],
  ])("tags a product tile's image with its price %#", (price, label) => {
    const markup = renderMarkup(<Card card={pricedLink(price) as any} />);
    expect(markup).toContain(`>${label}</span>`);
  });

  test("shows no price tag on a link without a price", () => {
    const markup = renderMarkup(<Card card={pricedLink(undefined) as any} />);
    expect(markup).toContain("Desk lamp");
    expect(markup).not.toContain("$");
    expect(markup).not.toContain("Free");
  });

  test("keeps the price badge on a link's cover when it has no image", () => {
    const markup = renderMarkup(
      <Card
        card={pricedLink({ amount: 24.99, currency: "USD" }, false) as any}
      />
    );
    expect(markup).not.toContain("og.jpg");
    expect(markup).toContain(">Desk lamp</p>");
    expect(markup).toContain(">$24.99</span>");
  });

  test.each([
    [true, "product", "Marked as bought"],
    [false, "product", "Marked as bought"],
    [true, "article", "Marked as read"],
    [false, "movie", "Marked as watched"],
    [true, "a-category-from-the-future", "Marked as done"],
  ])(
    "marks a done link, with or without an image (%p, %s)",
    (withImage, category, label) => {
      const link = pricedLink({ amount: 24.99, currency: "USD" }, withImage);
      const card = {
        ...link,
        completedAt: 1,
        metadata: {
          ...link.metadata,
          linkCategory: { ...link.metadata?.linkCategory, category },
        },
      };
      const markup = renderMarkup(<Card card={card as any} />);
      expect(markup).toContain(`aria-label="${label}"`);
      expect(markup).toContain('role="img"');
    }
  );

  test("shows no done mark on a link that isn't done", () => {
    const markup = renderMarkup(<Card card={pricedLink(undefined) as any} />);
    expect(markup).not.toContain("Marked as");
  });
});
