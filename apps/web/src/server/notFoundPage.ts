import { htmlLang, type UiLocale } from "@teak/i18n";
import { Translator } from "@teak/i18n/effect";
import { APP_BASE_PATH } from "@teak/shared/webRoutes";
import { Effect, Schema } from "effect";
import * as Head from "effect/ui/Head";
import * as Html from "effect/ui/html/Html";
import * as HtmlHead from "effect/ui/html/HtmlHead";
import * as HtmlServer from "effect/ui/html/HtmlServer";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { WORDMARK_PATHS } from "@/components/wordmarkShapes";
import { pageTitle } from "@/lib/pageTitle";
import {
  DARK_SCHEME_QUERY,
  THEME_FROM_STORAGE,
  THEME_STORAGE_KEY,
} from "@/lib/theme";

const wordmark = <M>(h: Html.H<M>) =>
  h.svg
    .class("text-foreground h-6 w-auto")
    .attrs({
      "aria-hidden": "true",
      viewBox: "0 0 290 92",
      width: "64",
      height: "20",
      fill: "currentColor",
    })
    .children(
      ...WORDMARK_PATHS.map(({ d, evenOdd }) =>
        evenOdd
          ? h.path.attrs({
              d,
              "clip-rule": "evenodd",
              "fill-rule": "evenodd",
            })
          : h.path.attr("d", d)
      )
    );

const NotFound = Html.component({
  name: "NotFound",
  model: Schema.Struct({}),
  message: Schema.Never,
  props: Schema.Struct({
    title: Schema.String,
    body: Schema.String,
    goHome: Schema.String,
    lang: Schema.String,
    css: Schema.String,
  }),
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: ($) => [
    Head.title(pageTitle($.props.title)),
    HtmlHead.lang($.props.lang),
    HtmlHead.link({ rel: "stylesheet", href: $.props.css }),
    HtmlHead.link({
      rel: "icon",
      href: "/app/icon.svg",
      type: "image/svg+xml",
    }),
    HtmlHead.link({ rel: "manifest", href: "/app/manifest.webmanifest" }),
  ],
  view: (h) =>
    h.main.class("fixed inset-0 grid place-items-center p-6").children(
      h.div
        .class("flex max-w-xs flex-col items-center gap-6 text-center")
        .children(
          wordmark(h),
          h.div
            .class("space-y-2")
            .children(
              h.h1
                .class("text-foreground text-lg font-semibold")
                .children(h.props.title),
              h.p
                .class("text-muted-foreground text-base text-balance")
                .children(h.props.body)
            ),
          h.a
            .attr("href", `${APP_BASE_PATH}/`)
            .class(buttonVariants({ className: "min-w-32", size: "lg" }))
            .children(h.props.goHome)
        )
    ),
});

// A native link is ready on the first paint. The page needs no client bundle.
const template = `<!doctype html>
<html data-hydrated>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<script nonce="__NONCE__">
(() => {
  const sync = () => { ${THEME_FROM_STORAGE} };
  sync();
  window.matchMedia("${DARK_SCHEME_QUERY}").addEventListener("change", sync);
  window.addEventListener("storage", event => {
    if (event.key === "${THEME_STORAGE_KEY}") sync();
  });
})();
</script>
</head>
<body class="font-sans text-sm antialiased"><!--app-html--></body>
</html>`;

export const notFoundPage = Effect.fn("web.notFoundPage")(function* (
  locale: UiLocale,
  nonce: string,
  css: string
) {
  const { t } = yield* Translator.pipe(
    Effect.provide(Translator.layer(locale))
  );
  const rendered = yield* HtmlServer.renderToHtml(
    NotFound,
    {
      lang: htmlLang(locale),
      css,
      title: t("app.notFound.title"),
      body: t("app.notFound.body"),
      goHome: t("app.notFound.goHome"),
    },
    { static: true, nonce }
  );
  return new Response(
    HtmlServer.document(template, rendered, { noncePlaceholder: "__NONCE__" }),
    { status: 404, headers: { "Content-Type": "text/html; charset=utf-8" } }
  );
});
