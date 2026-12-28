import { setImmediate as later } from "node:timers";
import { Clock, Context, Effect, type Scope } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type * as Component from "effect/ui/Component";
import * as BrowserHost from "effect/ui/html/BrowserHost";
import type * as Html from "effect/ui/html/Html";
import * as HtmlHydrate from "effect/ui/html/HtmlHydrate";
import * as HtmlServer from "effect/ui/html/HtmlServer";
import type * as View from "effect/ui/View";
import type { AppStore } from "@/lib/appStore/store";
import { type AppServices, StoreService } from "@/lib/appStore/ui";
import { runInScope } from "@/lib/scoped";

type Services = Context.Context<AppServices>;
interface Live {
  readonly stop: () => void;
  readonly update: (next: Shown) => void;
}

/** A component and what it's given, for `openPage` and `renderHtml`. */
export interface Shown {
  readonly component: unknown;
  readonly key: string | undefined;
  readonly mount: (host: HTMLElement, key: string, services: Services) => Live;
  readonly onEmit: ((event: never) => void) | undefined;
  readonly props: unknown;
  readonly render: (
    key: string,
    services: Services
  ) => { readonly html: string; readonly state: string };
}

export const draw = <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  V extends View.Elements,
  L,
>(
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
    BrowserHost.HtmlRoot<V>,
  props: Props & Component.PropsInput<Props>,
  onEmit?: (event: Events) => void,
  {
    head = false,
    key,
  }: {
    /** Whether the view names the tab, as the page's root does. */
    readonly head?: boolean;
    /** Another key is another view, which starts over. */
    readonly key?: string;
  } = {}
): Shown => ({
  component,
  key,
  mount: (host, id, services) => {
    let emit = onEmit;
    let setProps: ((next: Props) => void) | undefined;
    const options = { head, onEmit: (event: Events) => emit?.(event) };
    const state = host.dataset.effectState;
    const stop = runInScope(
      Effect.gen(function* () {
        const root = yield* state && host.hasChildNodes()
          ? HtmlHydrate.hydrateEffect(
              component,
              props,
              host,
              JSON.parse(state),
              options
            )
          : BrowserHost.mountEffect(component, props, host, {
              ...options,
              key: id,
            });
        ({ setProps } = root);
      }).pipe(Effect.provideContext(services))
    );
    return {
      stop,
      update: (next) => {
        emit = next.onEmit as typeof onEmit;
        setProps?.(next.props as Props);
      },
    };
  },
  onEmit,
  props,
  render: (id, services) => {
    const { html, state } = Effect.runSync(
      HtmlServer.renderToHtml(component, props, { budget: 0, key: id }).pipe(
        Effect.provideContext(services)
      )
    );
    return { html, state: HtmlServer.serializeState(state) };
  },
});

/** What the app gives its views; one with no store runs no command that asks for it. */
export const servicesOf = (store: AppStore | undefined): Services =>
  Context.make(
    AtomRegistry.AtomRegistry,
    store?.registry ?? AtomRegistry.make()
  ).pipe(
    Context.merge(
      store
        ? Context.make(StoreService, store)
        : (Context.empty() as Context.Context<StoreService>)
    )
  );

const hostFor = () => {
  const host = document.createElement("div");
  host.className = "contents";
  return host;
};

/** What the server sends for `shown`, with the state a page takes over from. */
export const renderHtml = (shown: Shown, store?: AppStore): string => {
  const { html, state } = shown.render("view-0", servicesOf(store));
  const attribute = state.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  return `<div class="contents" data-effect-state="${attribute}">${html}</div>`;
};

export interface Page {
  readonly close: () => void;
  /** Runs what the signed-in app runs behind its pages, until it closes. */
  readonly run: (
    effect: Effect.Effect<unknown, never, AppServices | Scope.Scope>
  ) => void;
  /** Shows `next` in place of the last; the same component gets new props. */
  readonly show: (...next: readonly Shown[]) => void;
}

/**
 * A page in `container` for the test's views. It takes over HTML that
 * `renderHtml` left there. Its waits run on `clock`: give it an `it.effect`
 * test's own (`yield* Clock.Clock`), and time passes when the test says so.
 */
export const openPage = (
  container: Element,
  store?: AppStore,
  first?: Shown,
  clock?: Clock.Clock
): Page => {
  const services = clock
    ? Context.add(servicesOf(store), Clock.Clock, clock)
    : servicesOf(store);
  const running: (() => void)[] = [];
  let slots: {
    readonly host: HTMLElement;
    readonly live: Live;
    readonly shown: Shown;
  }[] = [];
  const show = (...next: readonly Shown[]) => {
    const before = slots;
    slots = next.map((shown, index) => {
      const old = before[index];
      if (
        old &&
        old.shown.component === shown.component &&
        old.shown.key === shown.key
      ) {
        old.live.update(shown);
        return { ...old, shown };
      }
      const drawn = before.length === 0 ? container.children[index] : undefined;
      const host = drawn instanceof HTMLElement ? drawn : hostFor();
      if (old) {
        old.live.stop();
        old.host.replaceWith(host);
      } else if (!drawn) {
        container.append(host);
      }
      return {
        host,
        live: shown.mount(host, `view-${index}`, services),
        shown,
      };
    });
    for (const { host, live } of before.slice(next.length)) {
      live.stop();
      host.remove();
    }
  };
  if (first) {
    show(first);
  }
  return {
    close: () => {
      show();
      for (const stop of running.splice(0)) {
        stop();
      }
    },
    run: (effect) => {
      running.push(runInScope(Effect.provideContext(effect, services)));
    },
    show,
  };
};

/** Lets the page draw what has changed, fake timers or not. */
const turn = Effect.callback<void>((resume) => {
  later(() => resume(Effect.void));
});

/** Does `work`, then lets the page draw what came of it. */
export const act = <A, E = never>(
  work: () => A | Effect.Effect<A, E>
): Effect.Effect<A, E> =>
  Effect.suspend(() => {
    const done = work();
    return Effect.isEffect(done) ? done : Effect.succeed(done);
  }).pipe(Effect.tap(turn));
