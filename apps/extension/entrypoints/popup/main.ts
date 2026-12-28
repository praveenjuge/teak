import {
  type ClientEventName,
  configureAnalytics,
} from "@teak/shared/telemetry/analytics";
import { configureClientTelemetry } from "@teak/shared/telemetry/clientTelemetry";
import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";
import {
  captureExtensionEvent,
  captureExtensionException,
  reportUncaughtErrors,
} from "../../lib/telemetry";
import { Extension, UPLOAD_HASH } from "./Extension";
import { Popup } from "./Popup";
import { AccountMenu, SaveDetails } from "./SignedIn";
import "../../style.css";

reportUncaughtErrors(window, "popup");
configureClientTelemetry({
  captureException: (error, attributes) =>
    Effect.runFork(
      captureExtensionException(error, { ...attributes, context: "popup" })
    ),
});
configureAnalytics({
  capture: (event, properties) =>
    Effect.runFork(captureExtensionEvent(event as ClientEventName, properties)),
});

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element #root not found in popup document");
}

const darkScheme = window.matchMedia("(prefers-color-scheme: dark)");
const applyTheme = () =>
  document.documentElement.classList.toggle("dark", darkScheme.matches);
applyTheme();
darkScheme.addEventListener("change", applyTheme);

const uploadWindow = window.location.hash === UPLOAD_HASH;
if (uploadWindow) {
  document.body.classList.replace("w-90", "w-full");
}

const main = Effect.gen(function* () {
  const extension = yield* Extension;
  const i18n = yield* extension.loadLocale;
  return BrowserHost.mount(
    Popup,
    {
      dev: Boolean(import.meta.env.DEV),
      i18n,
      uploadWindow,
      uploadsInWindow: import.meta.env.BROWSER === "firefox",
    },
    rootElement
  );
}).pipe(Layer.unwrap, Layer.provide(Extension.layer));

Layer.launch(main).pipe(Effect.runFork);

// Their chunks were left out of this one so the popup paints sooner; fetch
// them now, while the popup asks the background for the account, so the tag
// and note fields and the menu are ready by the time they're needed.
Effect.runFork(
  Effect.all([SaveDetails.preload, AccountMenu.preload].map(Effect.promise), {
    concurrency: "unbounded",
  })
);
