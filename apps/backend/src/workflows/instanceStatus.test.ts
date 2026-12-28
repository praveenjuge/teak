import { describe, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { failureText } from "../test/effects";
import { instanceEnding } from "./instanceStatus";

type Status = InstanceStatus["status"];

const fakeWorkflow = (
  instances: Record<string, Status | { error: string; status: Status }>
) =>
  ({
    get: (id: string) => {
      const entry = instances[id];
      if (entry === undefined) {
        return Promise.reject(new Error("instance.not_found"));
      }
      const status =
        typeof entry === "string"
          ? { status: entry }
          : {
              error: { message: entry.error, name: "Error" },
              status: entry.status,
            };
      return Promise.resolve({ status: () => Promise.resolve(status) });
    },
  }) as unknown as Workflow;

describe("endingOf", () => {
  const workflow = fakeWorkflow({
    busy: "running",
    done: "complete",
    failed: { error: "zip failed", status: "errored" },
    queued: "queued",
    stopped: "terminated",
    waiting: "waiting",
  });

  it.live("reports how a finished run ended", () =>
    Effect.gen(function* () {
      expect(yield* instanceEnding(workflow, "done")).toEqual({
        status: "complete",
      });
      expect(yield* instanceEnding(workflow, "failed")).toEqual({
        error: "zip failed",
        status: "errored",
      });
      expect(yield* instanceEnding(workflow, "stopped")).toEqual({
        error: "terminated",
        status: "errored",
      });
    })
  );

  it.live("a run Workflows doesn't know is missing", () =>
    Effect.gen(function* () {
      expect(yield* instanceEnding(workflow, "gone")).toEqual({
        error: "instance_missing",
        status: "errored",
      });
    })
  );

  it.live("leaves runs that can still go on running", () =>
    Effect.gen(function* () {
      for (const id of ["busy", "queued", "waiting"]) {
        expect(yield* instanceEnding(workflow, id)).toEqual({
          status: "running",
        });
      }
    })
  );

  it.live("a failed lookup throws rather than guessing", () =>
    Effect.gen(function* () {
      const broken = {
        get: () => Promise.reject(new Error("internal error")),
      } as unknown as Workflow;
      expect(yield* failureText(instanceEnding(broken, "x"))).toContain(
        "internal error"
      );
    })
  );
});
