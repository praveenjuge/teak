import { Schema } from "effect";
import * as Command from "effect/ui/Command";
import { copyText } from "./clipboard";

/** Copies `text`, and says in a notification whether it worked. */
export class CopyText extends Command.Service<CopyText>()(
  "@teak/web/CopyText",
  {
    args: {
      text: Schema.String,
      copied: Schema.String,
      failed: Schema.String,
    },
  }
) {
  static readonly layer = this.toLayer(({ text, ...messages }) =>
    copyText(text, messages)
  );
}
