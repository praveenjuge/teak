import { Effect } from "effect";
import type * as Component from "effect/ui/Component";
import type * as BrowserHost from "effect/ui/html/BrowserHost";
import type * as Html from "effect/ui/html/Html";
import type * as View from "effect/ui/View";
import { type ReactNode, useId, useRef, useState } from "react";
import type { AppServices } from "@/lib/appStore/ui";
import { useAppServices } from "@/lib/appStore/useAppServices";
import { onlineRetry } from "@/lib/onlineRetry";
import { listen, useElementScope, useScopedLayout } from "@/lib/scoped";

type RootComponent<
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  V extends View.Elements,
  L,
> = Component.Members<
  Name,
  Props,
  Model,
  Msg,
  Events,
  Html.Host | AppServices,
  V,
  L
> &
  BrowserHost.HtmlRoot<V>;

interface IslandProps<Props, Events> {
  onEmit?: (event: Events) => void;
  props: Props;
}

const loadHost = Effect.all(
  {
    browser: Effect.tryPromise(() => import("effect/ui/html/BrowserHost")),
    hydrate: Effect.tryPromise(() => import("effect/ui/html/HtmlHydrate")),
  },
  { concurrency: "unbounded" }
);

/**
 * An Effect UI component on the first screen, whose code stays out of the
 * first load. The server's HTML shows at once and stays while the code
 * arrives, then the component adopts it, with anything typed meanwhile. No
 * Suspense: React drops a waiting boundary's HTML when its props change.
 *
 * `server` is the component itself where rendering is synchronous: on the
 * server and in tests. `EffectView` is for everything that loads later.
 */
export function effectIsland<
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  V extends View.Elements,
  L,
>({
  load,
  server,
}: {
  load: Effect.Effect<
    RootComponent<Name, Props, Model, Msg, Events, V, L>,
    unknown
  >;
  server?: {
    component: RootComponent<Name, Props, Model, Msg, Events, V, L>;
    html: typeof import("effect/ui/html/HtmlServer");
  };
}): (props: IslandProps<Props, Events>) => ReactNode {
  const ready = Effect.runSync(
    Effect.cached(
      Effect.all(
        { component: load, host: loadHost },
        { concurrency: "unbounded" }
      ).pipe(Effect.retry(onlineRetry), Effect.orDie)
    )
  );
  if (!server) {
    // Its own fiber, so an unmount never interrupts the shared load.
    Effect.runFork(ready);
  }

  // biome-ignore lint/correctness/noComponentHookFactories: effectIsland runs once per component at module level.
  return function EffectIsland({ onEmit, props }) {
    const key = useId();
    const services = useAppServices();
    const latest = useRef({ onEmit, props });
    latest.current = { onEmit, props };
    const update = useRef<((next: Props) => void) | undefined>(undefined);
    const mount = useElementScope<HTMLDivElement>(
      (element) =>
        Effect.gen(function* () {
          // A button pressed before its code is here answers once it is.
          const pressed: { button?: HTMLElement | null } = {};
          const { component, host } = yield* Effect.scoped(
            Effect.andThen(
              listen(element, "click", ({ target }) => {
                pressed.button =
                  target instanceof Element ? target.closest("button") : null;
              }),
              ready
            )
          );
          const options = {
            head: false,
            onEmit: (event: Events) => latest.current.onEmit?.(event),
          };
          const state = element.dataset.effectState;
          const input = latest.current.props as Component.PropsInput<Props>;
          const root = yield* state && element.hasChildNodes()
            ? host.hydrate.hydrateEffect(
                component,
                input,
                element,
                JSON.parse(state),
                options
              )
            : host.browser.mountEffect(component, input, element, {
                ...options,
                key,
              });
          update.current = root.setProps;
          if (pressed.button?.isConnected) {
            pressed.button.click();
          }
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              update.current = undefined;
            })
          );
        }).pipe(Effect.provideContext(services)),
      [key, services]
    );
    useScopedLayout(() => Effect.sync(() => update.current?.(props)), [props]);
    const [snapshot] = useState(() => {
      if (!server) {
        return { content: { __html: "" }, state: undefined };
      }
      const { html, state } = Effect.runSync(
        server.html
          .renderToHtml(
            server.component,
            props as Component.PropsInput<Props>,
            { budget: 0, key }
          )
          .pipe(Effect.provideContext(services))
      );
      return {
        content: { __html: html },
        state: server.html.serializeState(state),
      };
    });
    return (
      <div
        className="contents"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: HtmlServer escapes the component's text and attributes.
        dangerouslySetInnerHTML={snapshot.content}
        data-effect-state={snapshot.state}
        ref={mount}
        suppressHydrationWarning
      />
    );
  };
}
