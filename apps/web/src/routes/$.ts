import { createFileRoute, redirect } from "@tanstack/react-router";
import { getCookie } from "@tanstack/react-start/server";
import { LOCALE_COOKIE } from "@teak/i18n";
import { appReturnPath } from "@/lib/authUrls";
import { localeFromCookie } from "@/lib/locale";
import { notFoundPage } from "@/server/notFoundPage";
import { runWeb } from "@/server/runtime";
import appCss from "@/styles/globals.css?url";

export const Route = createFileRoute("/$")({
  beforeLoad: ({ location }) => {
    if (typeof window !== "undefined") {
      throw redirect({
        href: appReturnPath(location.href),
        reloadDocument: true,
      });
    }
  },
  server: {
    handlers: {
      GET: ({ context }) =>
        runWeb(
          notFoundPage(
            localeFromCookie(getCookie(LOCALE_COOKIE)),
            context.nonce,
            appCss
          )
        ),
    },
  },
});
