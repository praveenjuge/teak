import {
  ORGANIZATION_ID,
  ORGANIZATION_LOGO,
  ORGANIZATION_SAME_AS,
  SITE_NAME,
  SITE_URL,
} from "./organization";

export const SITE_DESCRIPTION =
  "Teak syncs your private library across the web, desktop and mobile apps. You can also search your cards with an AI agent.";

// Blume's seo.organization and WebSite nodes use these ids on docs pages, so
// marketing pages reference the same entities instead of duplicating them.
const WEBSITE_ID = `${SITE_URL}#website`;

export function buildPageSchemas(opts: {
  title: string;
  description?: string;
  url: string;
  breadcrumbs?: { name: string; url: string }[];
  faqs?: { question: string; answer: string }[];
}) {
  const schemas: object[] = [
    {
      "@context": "https://schema.org",
      "@type": "Organization",
      "@id": ORGANIZATION_ID,
      name: SITE_NAME,
      url: SITE_URL,
      description: SITE_DESCRIPTION,
      logo: {
        "@type": "ImageObject",
        url: `${SITE_URL}${ORGANIZATION_LOGO}`,
      },
      sameAs: ORGANIZATION_SAME_AS,
    },
    {
      "@context": "https://schema.org",
      "@type": "WebPage",
      "@id": `${opts.url}/#webpage`,
      url: opts.url,
      name: opts.title,
      description: opts.description,
      isPartOf: { "@id": WEBSITE_ID },
      about: { "@id": ORGANIZATION_ID },
    },
  ];

  if (opts.breadcrumbs?.length) {
    schemas.push({
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: opts.breadcrumbs.map((item, i) => ({
        "@type": "ListItem",
        position: i + 1,
        name: item.name,
        item: item.url,
      })),
    });
  }

  if (opts.faqs?.length) {
    schemas.push({
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: opts.faqs.map((faq) => ({
        "@type": "Question",
        name: faq.question,
        acceptedAnswer: { "@type": "Answer", text: faq.answer },
      })),
    });
  }

  return schemas;
}

// Google's merchant listings require `image` on a Product with offers.
export function buildProductSchema(
  name: string,
  description: string,
  image: string,
  offers: {
    name: string;
    price: string;
    priceCurrency?: string;
  }[]
) {
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name,
    description,
    image,
    brand: { "@type": "Brand", name: SITE_NAME },
    offers: offers.map((offer) => ({
      "@type": "Offer",
      name: offer.name,
      price: offer.price,
      priceCurrency: offer.priceCurrency ?? "USD",
      availability: "https://schema.org/InStock",
      url: `${SITE_URL}/pricing`,
    })),
  };
}

/** One JSON-LD script's text: several schemas become one graph. */
export const serializeJsonLd = (schema: object | readonly object[]): string =>
  JSON.stringify(
    Array.isArray(schema)
      ? {
          "@context": "https://schema.org",
          "@graph": schema.map((item: object) => {
            const { "@context": _, ...rest } = item as Record<string, unknown>;
            return rest;
          }),
        }
      : schema
  ).replace(/</g, "\\u003c");
