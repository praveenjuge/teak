import { Effect } from "effect";
import { preloadNewNote } from "@/components/note-window/loadNewNote";
import { attempt, whenIdle } from "@/lib/scoped";
import { answerLibraryCommands } from "./addCard";
import { runComposer } from "./composerState";
import { runRecorder } from "./recorder";

/** Loads the recorder's dialog, before the microphone opens. */
const loadDialog = attempt(() => import("./RecordingDialog"));

/** What adding a card needs while the signed-in app is open. */
export const addCardServices = Effect.all(
  [
    runComposer,
    runRecorder(loadDialog),
    answerLibraryCommands,
    whenIdle(preloadNewNote),
  ],
  { discard: true }
);
