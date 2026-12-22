import { type AnyRouter, useRouter } from "@tanstack/react-router";
import { Effect, Queue, Schema, Stream } from "effect";
import * as Html from "effect/ui/html/Html";
import * as Subscription from "effect/ui/Subscription";
import * as UiSchema from "effect/ui/UiSchema";
import { useMemo } from "react";
import { EffectView } from "./ui/EffectView";

const SETTLE_MS = 100;

/** The name of each page a client-side navigation opens, once it has settled. */
const openedPages = (router: AnyRouter): Stream.Stream<string> =>
  Stream.callback<string>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const push = ({ toLocation }: { toLocation: { pathname: string } }) =>
          Queue.offerUnsafe(queue, toLocation.pathname);
        return [
          router.subscribe("onResolved", push),
          router.subscribe("onRendered", push),
        ];
      }),
      (unsubscribers) =>
        Effect.sync(() => {
          for (const unsubscribe of unsubscribers) {
            unsubscribe();
          }
        })
    )
  ).pipe(
    Stream.prepend([router.state.location.pathname]),
    Stream.changes,
    Stream.drop(1),
    Stream.debounce(SETTLE_MS),
    Stream.map(
      (pathname) =>
        document.title ||
        document.querySelector("main h1, h1")?.textContent?.trim() ||
        pathname
    )
  );

const Message = UiSchema.TaggedEnum({ Opened: { page: Schema.String } });

const Announcer = Html.component({
  name: "RouteAnnouncer",
  props: Schema.Struct({
    pages: Schema.declare<Stream.Stream<string>>(
      (value): value is Stream.Stream<string> => Stream.isStream(value)
    ),
  }),
  model: Schema.String,
  message: Message,
}).make({
  init: () => "",
  update: (_$, { page }) => page,
  view: (h, page) =>
    h.p
      .attrs({ "aria-atomic": "true", "aria-live": "assertive" })
      .class("sr-only")
      .children(page),
  subscriptions: ({ props }) => [
    Subscription.make(
      "pages",
      props.pages.pipe(Stream.map((page) => Message.Opened({ page })))
    ),
  ],
});

/**
 * Tells screen readers which page a client-side navigation opened, the way a
 * full page load would: it reads the tab title once the new page has
 * rendered, falling back to its first heading, then to the path. A search or
 * hash change on the same page isn't announced.
 */
export function RouteAnnouncer() {
  const router = useRouter();
  const pages = useMemo(() => openedPages(router), [router]);
  return <EffectView component={Announcer} props={{ pages }} />;
}
