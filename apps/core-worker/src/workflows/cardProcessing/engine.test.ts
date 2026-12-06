import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { join } from "node:path";
import type { WorkflowRpcResponse } from "@teak/files-protocol";
import { createTestHarness } from "wrangler";

// Card processing on Cloudflare's real Workflows engine (Miniflare, through
// Wrangler's test harness), not the fake step runner the other tests use. It
// proves what only the engine decides: that step retry configs are accepted
// and retried, that a NonRetryableError ends a step at once, and that a run
// reports back to its vault. A second Worker's stand-in `UserVault`
// (engine.integration-entry.ts) answers `USER_VAULT`, and hands each call to
// a local server here that records it.

const WORKER_DIR = join(import.meta.dir, "../../..");
const VAULT = "teak_engine_vault";
const CARD_ID = "jd7f2kz9m8w6y1v3h4n5q0r8s2t6u4x1";
const LOAD_CARD = "card/processingRpc:getCardForProcessing";
const MARK_IN_PROGRESS = "card/processingRpc:markStagesInProgress";
const COMPLETE = "workflowDispatch:complete";

interface RpcCall {
  args: Record<string, unknown>;
  guard?: { cardId: string; rev: number };
  kind: string;
  name: string;
}

const calls: RpcCall[] = [];
const vaults: string[] = [];
let answer: (call: RpcCall) => Response = () => ok(null);

function ok(value: unknown): Response {
  return Response.json({ ok: true, value } satisfies WorkflowRpcResponse);
}

const refuse = (code: string): Response =>
  Response.json({
    error: { code, message: code },
    ok: false,
  } satisfies WorkflowRpcResponse);

// A batch is answered op by op, each op seen by `answer` as its own call
// (with the batch's guard on its mutations), as the real gateway runs them.
const answerBatch = async (batch: {
  guard?: RpcCall["guard"];
  ops: RpcCall[];
}): Promise<Response> => {
  const values: unknown[] = [];
  for (const [index, op] of batch.ops.entries()) {
    const call = {
      ...op,
      ...(batch.guard && op.kind === "mutation" ? { guard: batch.guard } : {}),
    };
    calls.push(call);
    const reply = (await answer(call).json()) as WorkflowRpcResponse;
    if (!reply.ok) {
      return Response.json({
        error: { ...reply.error, index },
        ok: false,
      } satisfies WorkflowRpcResponse);
    }
    values.push(reply.value);
  }
  return ok(values);
};

const recorder = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const { payload: body, vault } = (await request.json()) as {
      payload:
        | RpcCall
        | { guard?: RpcCall["guard"]; kind: "batch"; ops: RpcCall[] };
      vault: string;
    };
    vaults.push(vault);
    if (body.kind === "batch" && "ops" in body) {
      return await answerBatch(body);
    }
    const call = body as RpcCall;
    calls.push(call);
    return answer(call);
  },
});

const server = createTestHarness({
  root: WORKER_DIR,
  workers: [
    {
      config: {
        name: "teak-files-engine-test",
        main: "src/index.ts",
        compatibility_date: "2026-08-01",
        compatibility_flags: ["nodejs_compat"],
        workflows: [
          {
            name: "teak-engine-test-card-processing",
            binding: "CARD_PROCESSING",
            class_name: "CardProcessingWorkflow",
          },
        ],
        durable_objects: {
          bindings: [
            {
              name: "USER_VAULT",
              class_name: "UserVault",
              script_name: "teak-vault-engine-test",
            },
          ],
        },
      },
    },
    {
      config: {
        name: "teak-vault-engine-test",
        main: "src/workflows/cardProcessing/engine.integration-entry.ts",
        compatibility_date: "2026-08-01",
        compatibility_flags: ["nodejs_compat"],
        durable_objects: {
          bindings: [{ name: "USER_VAULT", class_name: "UserVault" }],
        },
        migrations: [{ tag: "v1", new_sqlite_classes: ["UserVault"] }],
        vars: { RECORDER_URL: `http://127.0.0.1:${recorder.port}` },
      },
    },
  ],
});

const loadedCard = (processingRev: number) => ({
  card: {
    _creationTime: 1,
    _id: CARD_ID,
    content: "A note about bread",
    processingRev,
    type: "text",
    userId: "user_1",
  },
  keyPrefix: "test/",
});

const callsTo = (name: string) => calls.filter((call) => call.name === name);

let instances = 0;

const process = async (
  status: "complete" | "errored",
  params: Record<string, unknown> = { cardId: CARD_ID, rev: 1, vault: VAULT }
) => {
  const worker = server.getWorker();
  await using workflow = await worker.introspectWorkflow("CARD_PROCESSING");
  await workflow.modifyAll(async (modifier) => {
    await modifier.disableRetryDelays();
  });
  const env = (await worker.getEnv()) as { CARD_PROCESSING: Workflow };
  instances += 1;
  await env.CARD_PROCESSING.create({
    id: `engine-test-${instances}`,
    params,
  });
  const [instance] = await workflow.get();
  if (!instance) {
    throw new Error("the Workflow instance never started");
  }
  await instance.waitForStatus(status);
  const settled =
    status === "complete"
      ? await instance.getOutput()
      : await instance.getError();
  return JSON.parse(JSON.stringify(settled)) as Record<string, unknown>;
};

beforeAll(async () => {
  await server.listen();
}, 120_000);

afterAll(async () => {
  await server.close();
  await recorder.stop(true);
});

beforeEach(() => {
  calls.length = 0;
  vaults.length = 0;
});

describe("card processing on the Workflows engine", () => {
  test("skips a card whose revision moved on and reports the run complete", async () => {
    answer = (call) => (call.name === LOAD_CARD ? ok(loadedCard(2)) : ok(null));

    expect(await process("complete")).toEqual({
      mode: "skipped",
      reason: "superseded",
    });
    expect(callsTo(MARK_IN_PROGRESS)).toHaveLength(0);
    expect(callsTo(COMPLETE).map((call) => call.args.status)).toEqual([
      "complete",
    ]);
    expect(new Set(vaults)).toEqual(new Set([VAULT]));
  }, 60_000);

  test("stops at the first write the backend refuses as stale, without retrying it", async () => {
    answer = (call) => {
      if (call.name === LOAD_CARD) {
        return ok(loadedCard(1));
      }
      return call.guard ? refuse("stale_processing_revision") : ok(null);
    };

    expect(await process("complete")).toEqual({
      mode: "skipped",
      reason: "superseded",
    });
    expect(callsTo(MARK_IN_PROGRESS)).toEqual([
      {
        args: { cardId: CARD_ID, stages: ["classify"] },
        guard: { cardId: CARD_ID, rev: 1 },
        kind: "mutation",
        name: MARK_IN_PROGRESS,
      },
    ]);
    expect(callsTo(COMPLETE).map((call) => call.args.status)).toEqual([
      "complete",
    ]);
  }, 60_000);

  test("retries loading the card while the backend is unavailable", async () => {
    let outages = 2;
    answer = (call) => {
      if (call.name !== LOAD_CARD) {
        return ok(null);
      }
      if (outages > 0) {
        outages -= 1;
        return new Response("unavailable", { status: 503 });
      }
      return ok(loadedCard(2));
    };

    expect(await process("complete")).toEqual({
      mode: "skipped",
      reason: "superseded",
    });
    expect(callsTo(LOAD_CARD)).toHaveLength(3);
  }, 60_000);

  test("ends a run without a vault at once, before it reaches the backend", async () => {
    const error = await process("errored", { cardId: CARD_ID, rev: 1 });

    // The engine reports only that a step threw a NonRetryableError
    // (`workflow_rpc_no_vault`, from src/workflowRpc.ts), with no retry.
    expect(error).toMatchObject({ name: "WorkflowFatalError" });
    expect(String(error.message)).toContain("NonRetryableError");
    expect(calls).toEqual([]);
  }, 60_000);
});
