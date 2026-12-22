import { Effect } from "effect";
import type * as Component from "effect/ui/Component";
import * as BrowserHost from "effect/ui/html/BrowserHost";
import type * as Html from "effect/ui/html/Html";
import * as HtmlHydrate from "effect/ui/html/HtmlHydrate";
import * as HtmlServer from "effect/ui/html/HtmlServer";
import type * as View from "effect/ui/View";
import { useId, useRef, useState } from "react";
import type { AppServices } from "@/lib/appStore/ui";
import { useElementScope, useScopedLayout } from "./scopedHooks";
import { useAppServices } from "./useAppServices";

// The route owns fetching. Render a synchronous snapshot of its props on the
// server, then let BrowserHost own the subtree for the lifetime of the route.
export function EffectView<
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  V extends View.Elements,
  L,
>({
  component,
  props,
  onEmit,
  head = false,
}: {
  component: Component.Members<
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
  props: Props & Component.PropsInput<Props>;
  onEmit?: (event: Events) => void;
  /** Whether the view names the tab, as the page's root does. */
  head?: boolean;
}) {
  const key = useId();
  const services = useAppServices();
  const latest = useRef({ props, onEmit });
  latest.current = { props, onEmit };
  const update = useRef<((next: Props) => void) | undefined>(undefined);
  const mount = useElementScope<HTMLDivElement>(
    (element) =>
      Effect.gen(function* () {
        const options = {
          head,
          onEmit: (event: Events) => latest.current.onEmit?.(event),
        };
        const state = element.dataset.effectState;
        const root = yield* state && element.hasChildNodes()
          ? HtmlHydrate.hydrateEffect(
              component,
              latest.current.props,
              element,
              JSON.parse(state),
              options
            )
          : BrowserHost.mountEffect(component, latest.current.props, element, {
              ...options,
              key,
            });
        update.current = root.setProps;
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            update.current = undefined;
          })
        );
      }).pipe(Effect.provideContext(services)),
    [component, head, key, services]
  );
  useScopedLayout(() => Effect.sync(() => update.current?.(props)), [props]);
  const [snapshot] = useState(() => {
    if (import.meta.env.SSR === false && process.env.NODE_ENV !== "test") {
      return { content: { __html: "" }, state: undefined };
    }
    const { html, state } = Effect.runSync(
      HtmlServer.renderToHtml(component, props, { budget: 0, key }).pipe(
        Effect.provideContext(services)
      )
    );
    return {
      content: { __html: html },
      state: HtmlServer.serializeState(state),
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
}
