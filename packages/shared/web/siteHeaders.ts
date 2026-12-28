// Sent with every response from teakvault.com. Blume has no option for custom
// headers, so the build adds this rule to `_headers`, which only covers static
// assets; the web app Worker adds the same to the Markdown it generates. CORS
// stays open so browser agents and other sites can read the Markdown, llms.txt
// and OpenAPI files.
export const SITE_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Content-Security-Policy": "frame-ancestors 'none'",
  "Permissions-Policy": "camera=(), geolocation=(), microphone=()",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
} as const;
