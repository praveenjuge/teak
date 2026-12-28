import { htmlLang, LOCALE_COOKIE, type UiLocale } from "@teak/shared/i18n";
import { Translator } from "@teak/shared/i18n/effect";
import { APP_BASE_PATH } from "@teak/shared/web/webRoutes";
import { Effect, Schema } from "effect";
import { Cookies } from "effect/http";
import * as Head from "effect/ui/Head";
import * as Html from "effect/ui/html/Html";
import * as HtmlHead from "effect/ui/html/HtmlHead";
import * as HtmlServer from "effect/ui/html/HtmlServer";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { wordmark } from "@/components/wordmarkView";
import { localeFromCookie } from "@/lib/locale";
import { pageTitle } from "@/lib/pageTitle";
import {
  DARK_SCHEME_QUERY,
  THEME_FROM_STORAGE,
  THEME_STORAGE_KEY,
} from "@/lib/theme";
import appCss from "@/styles/globals.css?url";

const PlainPage = Html.component({
  name: "PlainPage",
  model: Schema.Struct({}),
  message: Schema.Never,
  props: Schema.Struct({
    title: Schema.optional(Schema.String),
    body: Schema.String,
    link: Schema.Struct({ href: Schema.String, label: Schema.String }),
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
          wordmark(h, "text-foreground h-6 w-auto"),
          h.div
            .class("space-y-2")
            .children(
              h.props.title &&
                h.h1
                  .class("text-foreground text-lg font-semibold")
                  .children(h.props.title),
              h.p
                .class("text-muted-foreground text-base text-balance")
                .children(h.props.body)
            ),
          h.a
            .attr("href", h.props.link.href)
            .class(buttonVariants({ className: "min-w-32", size: "lg" }))
            .children(h.props.link.label)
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

export const localeOf = (request: Request) => {
  const cookies = Cookies.parseHeader(request.headers.get("cookie") ?? "");
  return localeFromCookie(cookies[LOCALE_COOKIE]);
};

interface PageOptions {
  readonly locale: UiLocale;
  readonly nonce: string;
}

interface Words {
  readonly body: string;
  readonly link: { readonly href: string; readonly label: string };
  readonly title?: string;
}

const plainPage = Effect.fnUntraced(function* (
  { locale, nonce }: PageOptions,
  status: number,
  words: Words
) {
  const rendered = yield* HtmlServer.renderToHtml(
    PlainPage,
    { ...words, css: appCss, lang: htmlLang(locale) },
    { static: true, nonce }
  );
  return new Response(
    HtmlServer.document(template, rendered, { noncePlaceholder: "__NONCE__" }),
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } }
  );
});

const wordsIn = (locale: UiLocale) =>
  Translator.pipe(Effect.provide(Translator.layer(locale)));

/** For an address the app doesn't have. */
export const notFoundPage = Effect.fn("web.notFoundPage")(function* (
  options: PageOptions
) {
  const { t } = yield* wordsIn(options.locale);
  return yield* plainPage(options, 404, {
    title: t("app.notFound.title"),
    body: t("app.notFound.body"),
    link: { href: `${APP_BASE_PATH}/`, label: t("app.notFound.goHome") },
  });
});

/** For a page the Worker couldn't draw; its link loads `href` again. */
export const failedPage = Effect.fn("web.failedPage")(function* (
  options: PageOptions,
  href: string
) {
  const { t } = yield* wordsIn(options.locale);
  return yield* plainPage(options, 500, {
    body: t("app.globalError.message"),
    link: { href, label: t("common.tryAgain") },
  });
});
