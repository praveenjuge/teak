import {
  createRootRouteWithContext,
  HeadContent,
  Outlet,
  Scripts,
} from "@tanstack/react-router";
import { LOCALE_COOKIE, SUPPORTED_LOCALES } from "@teak/i18n";
import { TEAK_APP_URL } from "@teak/shared/webRoutes";
import { Effect } from "effect";
import type { ReactNode } from "react";
import { NotFoundContent } from "@/components/feedback/NotFoundContent";
import { RootError } from "@/components/feedback/RootError";
import { CookieLocaleProvider } from "@/components/providers/CookieLocaleProvider";
import { LegacyHostHandoff } from "@/components/providers/LegacyHostHandoff";
import { ShareWorkerRegistration } from "@/components/providers/ShareWorkerRegistration";
import { RouteAnnouncer } from "@/components/RouteAnnouncer";
import { ScrollRestoreAfterLoad } from "@/components/ScrollRestoreAfterLoad";
import { Toaster } from "@/components/ui/toast";
import type { AppStore } from "@/lib/appStore";
import { APP_BACKGROUND_COLOR } from "@/lib/appTheme";
import { pageTitle } from "@/lib/pageTitle";
import { filesOrigin } from "@/lib/public-env";
import { useScoped } from "@/lib/scoped";
import {
  SIDEBAR_COOKIE_NAME,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_WIDTH_COOKIE_NAME,
} from "@/lib/sidebarState";
import { THEME_FROM_STORAGE } from "@/lib/theme";
import alloFont from "@/styles/fonts/AlloVariableFriendly.woff2?url";
import appCss from "@/styles/globals.css?url";

const FILES_ORIGIN = filesOrigin();

const DESCRIPTION =
  "Save links, notes and files in a private Teak library. Search by topic, color or text in an image.";

// The document is rendered before the signed-in layout reads the cookies, so
// it says "en"; this sets the language the cookie asks for before the first
// paint, so fonts and line breaking for Chinese, Japanese and Korean apply
// from the start.
const HTML_LANG_FROM_COOKIE = `try{var m=document.cookie.match(/(?:^|; )${LOCALE_COOKIE}=([^;]+)/);if(m&&${JSON.stringify(SUPPORTED_LOCALES)}.indexOf(m[1])>-1)document.documentElement.lang=m[1]}catch(e){}`;

const SIDEBAR_FROM_COOKIE = `try{var d=document.documentElement,c=document.cookie;if(/(?:^|; )${SIDEBAR_COOKIE_NAME}=false(?:;|$)/.test(c))d.setAttribute("data-sidebar-collapsed","");var w=c.match(/(?:^|; )${SIDEBAR_WIDTH_COOKIE_NAME}=(\\d+)/);d.style.setProperty("--app-loading-sidebar-width",Math.min(${SIDEBAR_MAX_WIDTH},Math.max(${SIDEBAR_MIN_WIDTH},w?+w[1]:${SIDEBAR_DEFAULT_WIDTH}))+"px")}catch(e){}`;

export interface RouterContext {
  store: AppStore;
}

export const Route = createRootRouteWithContext<RouterContext>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: pageTitle() },
      { name: "description", content: DESCRIPTION },
      { property: "og:title", content: "Teak" },
      {
        property: "og:description",
        content: DESCRIPTION,
      },
      { property: "og:image", content: `${TEAK_APP_URL}/opengraph-image.png` },
      { property: "og:image:width", content: "1500" },
      { property: "og:image:height", content: "788" },
      {
        property: "og:image:alt",
        content:
          'Teak logo below the words "Personal knowledge hub for creative minds."',
      },
      { name: "twitter:card", content: "summary_large_image" },
      {
        name: "theme-color",
        media: "(prefers-color-scheme: light)",
        content: APP_BACKGROUND_COLOR.light,
      },
      {
        name: "theme-color",
        media: "(prefers-color-scheme: dark)",
        content: APP_BACKGROUND_COLOR.dark,
      },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      {
        rel: "preload",
        href: alloFont,
        as: "font",
        type: "font/woff2",
        crossOrigin: "anonymous",
      },
      { rel: "icon", href: "/app/favicon.ico", sizes: "48x48" },
      { rel: "icon", href: "/app/icon.svg", type: "image/svg+xml" },
      { rel: "apple-touch-icon", href: "/app/apple-icon.png" },
      { rel: "manifest", href: "/app/manifest.webmanifest" },
      { rel: "dns-prefetch", href: FILES_ORIGIN },
      { rel: "preconnect", href: FILES_ORIGIN },
    ],
    scripts: [
      {
        children:
          THEME_FROM_STORAGE + HTML_LANG_FROM_COOKIE + SIDEBAR_FROM_COOKIE,
      },
    ],
  }),
  shellComponent: RootDocument,
  component: RootComponent,
  notFoundComponent: NotFound,
  errorComponent: RootError,
});

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body className='caret-primary accent-primary selection:bg-primary selection:text-primary-foreground touch-manipulation font-sans font-features-["ss01"] text-sm antialiased [text-rendering:optimizeLegibility]'>
        {children}
        {/* It reads the theme, which keeps the page in step with the system's
            color scheme and with a choice made in another tab. */}
        <Toaster />
        <ShareWorkerRegistration />
        <RouteAnnouncer />
        <ScrollRestoreAfterLoad />
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  // Server-rendered buttons show before React wires them up; this marks the
  // moment they work, which end-to-end tests wait for before clicking.
  useScoped(
    () =>
      Effect.sync(() => {
        document.documentElement.dataset.hydrated = "";
      }),
    []
  );
  return (
    <>
      <LegacyHostHandoff />
      <Outlet />
    </>
  );
}

function NotFound() {
  return (
    <main className="fixed inset-0 grid place-items-center p-6">
      <title>{pageTitle("Page not found")}</title>
      <CookieLocaleProvider>
        <NotFoundContent />
      </CookieLocaleProvider>
    </main>
  );
}
