import { createServer } from "node:net";
import { describe, expect, it, test } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import {
  isPortInUse,
  isUsableSlot,
  mainWorktreePorts,
  pickSlot,
  slotPorts,
  stackPorts,
} from "./worktree-env.ts";

const never = () => Effect.succeed(false);

describe("worktree-env", () => {
  test("slots that reuse main, macOS AirPlay or fetch-blocked ports are never usable", () => {
    const main = new Set(stackPorts(mainWorktreePorts()));
    for (let slot = 0; slot < 40; slot++) {
      const ports = stackPorts(slotPorts(slot));
      const clashes = ports.some(
        (port) =>
          main.has(port) || port === 5000 || port === 6000 || port === 7000
      );
      expect(isUsableSlot(slot)).toBe(!clashes);
    }
    expect(isUsableSlot(1)).toBe(false);
    expect(isUsableSlot(10)).toBe(false);
    expect(isUsableSlot(20)).toBe(false);
    expect(isUsableSlot(30)).toBe(false);
    expect(isUsableSlot(40)).toBe(false);
  });

  it.effect("a worktree keeps its lease", () =>
    Effect.gen(function* () {
      expect(yield* pickSlot("/work/a", { "/work/a": 7 }, never)).toBe(7);
    })
  );

  it.effect("two worktrees never share a slot", () =>
    Effect.gen(function* () {
      const first = yield* pickSlot("/work/a", {}, never);
      const second = yield* pickSlot("/work/b", { "/work/a": first }, never);
      expect(second).not.toBe(first);
      expect(isUsableSlot(first) && isUsableSlot(second)).toBe(true);
    })
  );

  it.effect("a slot whose ports are busy is skipped", () =>
    Effect.gen(function* () {
      const preferred = yield* pickSlot("/work/a", {}, never);
      const chosen = yield* pickSlot("/work/a", {}, (slot) =>
        Effect.succeed(slot === preferred)
      );
      expect(chosen).not.toBe(preferred);
    })
  );

  it.effect("fails clearly when every slot is taken", () =>
    Effect.gen(function* () {
      const leases = Object.fromEntries(
        Array.from({ length: 40 }, (_, slot) => [`/work/${slot}`, slot])
      );
      const error = yield* Effect.flip(pickSlot("/work/new", leases, never));
      expect(error._tag).toBe("NoFreeSlot");
      expect(error.message).toContain("git worktree remove");
    })
  );

  it.live("isPortInUse detects a listener and a free port", () =>
    Effect.gen(function* () {
      const server = createServer();
      yield* Effect.callback<void>((resume) => {
        server.listen(0, "127.0.0.1", () => resume(Effect.void));
      });
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      expect(yield* isPortInUse(port)).toBe(true);
      yield* Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void));
      });
      expect(yield* isPortInUse(port)).toBe(false);
    })
  );
});
