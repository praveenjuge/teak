import * as UiAtom from "effect/ui/UiAtom";
import { pendingUploadOf } from "./pendingUploads";

/** `pendingUploadOf` for an Effect UI component's `reads`: select the id. */
export const UploadReader = UiAtom.family(pendingUploadOf, {
  name: "UploadReader",
});
