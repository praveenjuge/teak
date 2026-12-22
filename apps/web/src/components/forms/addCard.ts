import { Effect, Fiber } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { dataOf } from "@/lib/appStore/store";
import type { AppServices } from "@/lib/appStore/ui";
import { handleLibraryCommand } from "@/lib/libraryCommands";
import { runAppCommand } from "@/lib/runAppCommand";
import { fire, heard, resource } from "@/lib/scoped";
import { uploadAcceptAttribute } from "@/lib/upload/fileDrop";
import { enqueueFiles, uploadsAtom } from "@/lib/upload/uploads";
import { accountAtom, savePrompts } from "./composerState";
import { recordAudio, recorderAtom } from "./recorder";

/** What adding a card can do now, for every New button and shortcut. */
export const addStateAtom = Atom.make((get) => {
  const { recorder, saving, unsaved } = get(recorderAtom);
  return {
    canStartRecording: !(recorder || (saving && !unsaved)),
    isUploading: get(uploadsAtom).isUploading,
  };
});

const chosenFiles = Effect.gen(function* () {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = uploadAcceptAttribute();
  input.multiple = true;
  input.style.display = "none";
  const answered = yield* Effect.raceFirst(
    heard(input, "cancel"),
    heard(input, "change")
  ).pipe(Effect.forkScoped({ startImmediately: true }));
  yield* resource(() => {
    document.body.appendChild(input);
    return () => input.remove();
  });
  input.click();
  yield* Fiber.join(answered);
  return [...(input.files ?? [])];
}).pipe(Effect.scoped);

const pickFiles = Effect.gen(function* () {
  if (dataOf(yield* Atom.get(accountAtom))?.canCreateCard === false) {
    (yield* savePrompts).showUpgradeToast();
    return;
  }
  yield* enqueueFiles(yield* chosenFiles);
});

/**
 * Run these in the user's own event: the browser only opens the file chooser
 * from one.
 */
export const addCardActions = {
  newNote: runAppCommand({ kind: "action", id: "newNote" }),
  recordAudio,
  uploadFiles: pickFiles,
} satisfies Record<string, Effect.Effect<unknown, never, AppServices>>;

/** Uploads or records for a shortcut or the palette, when it can. */
export const answerLibraryCommands = Effect.gen(function* () {
  const services = yield* Effect.context<AppServices>();
  const registry = yield* AtomRegistry.AtomRegistry;
  const answer = (
    command: "recordAudio" | "uploadFiles",
    can: (now: Atom.Type<typeof addStateAtom>) => boolean
  ) =>
    handleLibraryCommand(command, () => {
      if (!can(registry.get(addStateAtom))) {
        return false;
      }
      fire(Effect.provideContext(addCardActions[command], services));
      return true;
    });
  yield* answer("uploadFiles", ({ isUploading }) => !isUploading);
  yield* answer("recordAudio", ({ canStartRecording }) => canStartRecording);
});
