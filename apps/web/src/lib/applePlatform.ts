import { Stream } from "effect";
import * as Subscription from "effect/ui/Subscription";
import { isApplePlatform } from "./platform";

/**
 * Sends `message` once the page is live on an Apple device, whose shortcuts
 * read differently. The server can't tell, so a component starts without it.
 */
export const onApple = <Msg>(message: Msg) =>
  Subscription.make("onApple", null, () =>
    isApplePlatform() ? Stream.succeed(message) : Stream.empty
  );
