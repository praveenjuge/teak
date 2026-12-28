import { describe, expect, test } from "bun:test";
import { AUDIENCE_PAGES, buildAudiencePageSchemas } from "./audience-pages";
import {
  buildPageSchemas,
  buildProductSchema,
  SITE_DESCRIPTION,
  serializeJsonLd,
} from "./jsonld";
import { ORGANIZATION_ID, SITE_URL } from "./organization";

interface SchemaNode {
  "@type": string;
  [key: string]: unknown;
}

const organization = (schemas: object[]) =>
  (schemas as SchemaNode[]).find((node) => node["@type"] === "Organization");

describe("marketing structured data", () => {
  const schemas = buildPageSchemas({
    title: "Pricing | Teak",
    url: `${SITE_URL}/pricing`,
  });

  test("Organization carries identity fields agents read", () => {
    expect(organization(schemas)).toMatchObject({
      "@id": ORGANIZATION_ID,
      name: "Teak",
      url: SITE_URL,
      description: SITE_DESCRIPTION,
    });
  });

  test("every page links back to the Organization", () => {
    const page = (schemas as SchemaNode[]).find(
      (node) => node["@type"] === "WebPage"
    );

    expect(page?.about).toEqual({ "@id": ORGANIZATION_ID });
  });
});

describe("audience page structured data", () => {
  const page = AUDIENCE_PAGES["save-without-filing"];
  const schemas = buildAudiencePageSchemas(page) as SchemaNode[];
  const byType = (type: string) =>
    schemas.find((node) => node["@type"] === type);

  test("FAQ schema lists every question with a plain-text answer", () => {
    const faq = byType("FAQPage");
    const entries = faq?.mainEntity as {
      "@type": string;
      name: string;
      acceptedAnswer: { "@type": string; text: string };
    }[];

    expect(entries.map((entry) => entry.name)).toEqual(
      page.faqs.map((item) => item.question)
    );
    for (const entry of entries) {
      expect(entry["@type"]).toBe("Question");
      expect(entry.acceptedAnswer["@type"]).toBe("Answer");
      expect(entry.acceptedAnswer.text).not.toContain("`");
    }
    expect(entries.map((entry) => entry.acceptedAnswer.text)).toContain(
      "Yes. Tag it secret or hidden to hide it from your library, search, folders and Shuffle on every app. Search #secret or tag:hidden to see it."
    );
  });
});

describe("pricing product structured data", () => {
  // Google's merchant listings mark a Product with offers invalid without it.
  test("Product carries the image it's given and an offer per price", () => {
    const image = `${SITE_URL}/hero-image.png`;
    const product = buildProductSchema("Teak Pro", "Unlimited cards.", image, [
      { name: "Monthly", price: "19.00" },
      { name: "Yearly", price: "190.00" },
    ]);

    expect(product).toMatchObject({ "@type": "Product", image });
    expect(product.offers.map((offer) => offer.price)).toEqual([
      "19.00",
      "190.00",
    ]);
  });
});

describe("serializeJsonLd", () => {
  test("keeps a single schema as it is", () => {
    expect(
      JSON.parse(
        serializeJsonLd({ "@context": "https://schema.org", name: "Teak" })
      )
    ).toEqual({ "@context": "https://schema.org", name: "Teak" });
  });

  test("puts several schemas in one graph under one context", () => {
    expect(
      JSON.parse(
        serializeJsonLd([
          { "@context": "https://schema.org", "@type": "Organization" },
          { "@context": "https://schema.org", "@type": "WebPage" },
        ])
      )
    ).toEqual({
      "@context": "https://schema.org",
      "@graph": [{ "@type": "Organization" }, { "@type": "WebPage" }],
    });
  });

  test("escapes `<` so a value can't close the script element", () => {
    const serialized = serializeJsonLd({
      name: "</script><script>alert(1)</script>",
    });
    expect(serialized).not.toContain("<");
    expect(JSON.parse(serialized)).toEqual({
      name: "</script><script>alert(1)</script>",
    });
  });
});
