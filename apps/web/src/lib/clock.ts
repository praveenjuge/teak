import { Clock, Effect, Schedule, Stream } from "effect";
import * as Subscription from "effect/ui/Subscription";

/**
 * Sends the time once the page is live, then every `every` ms if given. A
 * component starts without it: the server's clock reads earlier than the
 * browser's, so a time it rendered wouldn't match the browser's first view.
 */
export const clock = <Msg>(message: (now: number) => Msg, every?: number) =>
  Subscription.make("clock", every ?? null, (interval) => {
    const now = Effect.map(Clock.currentTimeMillis, message);
    return interval === null
      ? Stream.fromEffect(now)
      : Stream.fromEffectSchedule(now, Schedule.spaced(interval));
  });
