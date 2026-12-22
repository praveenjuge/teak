import { Effect, Schema } from "effect";
import * as Command from "effect/ui/Command";
import { toast } from "@/components/ui/toast";

/** Says in a notification why something can't be done. */
export class ShowError extends Command.Service<ShowError>()(
  "@teak/web/ShowError",
  { args: { message: Schema.String } }
) {
  static readonly layer = this.toLayer(({ message }) =>
    Effect.sync(() => {
      toast.error(message);
    })
  );
}
