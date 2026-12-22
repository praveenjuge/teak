import * as Effect from "effect/Effect";
import * as BrowserHost from "effect/ui/html/BrowserHost";
import { HostBridge, type HostContext } from "./bridge";
import { loadAppMessages } from "./catalogs";
import { applyHostContext, reportSize } from "./host";
import { resolveAppLocale } from "./i18n";
import { type CardView, viewFromToolResult } from "./model";
import { TeakView } from "./views";
import "./styles.css";

const propsFor = (hostLocale: string | undefined, view: CardView) => {
  const locale = resolveAppLocale(hostLocale);
  document.documentElement.lang = locale;
  return { locale, messages: loadAppMessages(locale), view };
};

/** Shows the card view in `container` and keeps it to what the host sends. */
const app = (container: Element) =>
  Effect.gen(function* () {
    let props = propsFor(navigator.language, { kind: "loading" });
    let toolInput: Record<string, unknown> | undefined;
    const fork = Effect.runForkWith(yield* Effect.context());

    const root = yield* BrowserHost.mountEffect(TeakView, props, container, {
      head: false,
      onEmit: ({ url }) => {
        fork(Effect.ignore(bridge.openLink(url)));
      },
    });
    const show = (view: CardView) => {
      props = { ...props, view };
      root.setProps(props);
    };
    const follow = (context: HostContext | undefined) => {
      applyHostContext(context);
      if (context?.locale) {
        props = propsFor(context.locale, props.view);
        root.setProps(props);
      }
    };
    const bridge = new HostBridge(window.parent, window, {
      onHostContextChanged: follow,
      onToolCancelled: () => show({ kind: "error" }),
      onToolInput: (input) => {
        toolInput = input;
      },
      onToolResult: (result) =>
        show(
          viewFromToolResult({
            input: toolInput,
            result,
            toolName: bridge.hostContext?.toolInfo?.tool?.name,
          })
        ),
    });

    yield* bridge.connect({ name: "Teak", version: "1.0.0" }).pipe(
      Effect.tap((context) => Effect.sync(() => follow(context))),
      Effect.andThen(reportSize(bridge)),
      Effect.catchCause(() => Effect.sync(() => show({ kind: "error" })))
    );
    return yield* Effect.never;
  });

const container = document.getElementById("root");
if (container) {
  Effect.runFork(
    Effect.scoped(app(container)).pipe(Effect.provide(BrowserHost.layer()))
  );
}
