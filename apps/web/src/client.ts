import "./lib/client-telemetry";
import { Effect } from "effect";
import { start } from "./app/start";
import { warmAfterFirstPaint } from "./lib/firstLoad";
import { reloadOnStaleChunk } from "./lib/staleChunkReload";

reloadOnStaleChunk();
Effect.runFork(start);
warmAfterFirstPaint();
