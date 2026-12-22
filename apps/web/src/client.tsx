import "./lib/client-telemetry";
import { StartClient } from "@tanstack/react-start/client";
import { startTransition } from "react";
import { hydrateRoot } from "react-dom/client";
import { warmAfterFirstPaint } from "./lib/firstLoad";
import { respellAddress } from "./lib/libraryUrl";
import { revealStreamed } from "./lib/revealStreamed";
import { reloadOnStaleChunk } from "./lib/staleChunkReload";

reloadOnStaleChunk();
respellAddress(window.location, window.history);
revealStreamed();
// This script can run while the page still streams.
document.addEventListener("DOMContentLoaded", () => revealStreamed(), {
  once: true,
});

// Without StrictMode: a development build would mount everything twice, which
// rebuilds each Effect UI view as it hydrates and drops what was typed into
// it. Production never does that, so tests would check another app.
startTransition(() => {
  hydrateRoot(document, <StartClient />);
});

warmAfterFirstPaint();
