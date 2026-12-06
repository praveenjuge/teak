import { describe, expect, test } from "bun:test";
import { endingOf } from "./instanceStatus";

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

  test("reports how a finished run ended", async () => {
    expect(await endingOf(workflow, "done")).toEqual({ status: "complete" });
    expect(await endingOf(workflow, "failed")).toEqual({
      error: "zip failed",
      status: "errored",
    });
    expect(await endingOf(workflow, "stopped")).toEqual({
      error: "terminated",
      status: "errored",
    });
  });

  test("a run Workflows doesn't know is missing", async () => {
    expect(await endingOf(workflow, "gone")).toEqual({
      error: "instance_missing",
      status: "errored",
    });
  });

  test("leaves runs that can still go on running", async () => {
    for (const id of ["busy", "queued", "waiting"]) {
      expect(await endingOf(workflow, id)).toEqual({ status: "running" });
    }
  });

  test("a failed lookup throws rather than guessing", async () => {
    const broken = {
      get: () => Promise.reject(new Error("internal error")),
    } as unknown as Workflow;
    await expect(endingOf(broken, "x")).rejects.toThrow("internal error");
  });
});
