import { Effect } from "effect";

/** A D1 binding that counts what it is asked, and fails while it is `down`. */
export interface WatchedD1 {
  asked: number;
  /** Runs once, after D1 has read its next answer and before it is given. */
  beforeAnswer: (() => void) | null;
  binding: D1Database;
  down: boolean;
}

export const watchedD1 = (d1: D1Database): WatchedD1 => {
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(statement, {
      get: (target, name) => {
        const member = Reflect.get(target, name);
        if (name === "bind") {
          return (...values: unknown[]) => wrap(target.bind(...values));
        }
        if (typeof member !== "function") {
          return member;
        }
        return (...args: unknown[]) => {
          watched.asked += 1;
          if (watched.down) {
            return Effect.runPromise(Effect.die(new Error("D1 is down")));
          }
          const answer = member.apply(target, args);
          watched.beforeAnswer?.();
          watched.beforeAnswer = null;
          return answer;
        };
      },
    });
  const watched: WatchedD1 = {
    asked: 0,
    beforeAnswer: null,
    binding: new Proxy(d1, {
      get: (target, name) =>
        name === "prepare"
          ? (query: string) => wrap(target.prepare(query))
          : Reflect.get(target, name),
    }),
    down: false,
  };
  return watched;
};
