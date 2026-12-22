import "./lib/client-telemetry";
import { StartClient } from "@tanstack/react-start/client";
import { StrictMode, startTransition } from "react";
import { hydrateRoot } from "react-dom/client";
import { warmAfterFirstPaint } from "./lib/firstLoad";
import { respellAddress } from "./lib/libraryUrl";
import { reloadOnStaleChunk } from "./lib/staleChunkReload";

reloadOnStaleChunk();
respellAddress(window.location, window.history);

startTransition(() => {
  hydrateRoot(
    document,
    <StrictMode>
      <StartClient />
    </StrictMode>
  );
});

warmAfterFirstPaint();
