import { DurableObject, RpcTarget } from "cloudflare:workers";
import { CardProcessingVault } from "../../backend/background/processing/rpc";

// A stand-in vault for engine.test.ts: `cardProcessing` hands out a target
// with every method the real `CardProcessingVault` has, and each call goes
// to the test's recorder, which answers as a real vault would. A refusal is
// thrown as the real vault throws it (a `VaultCallError`,
// src/backend/background/vaultCall.ts), so the run sees it after it crosses
// Workers RPC. A recorder that answers with an error status stands for the
// vault not answering at all.

interface RecorderEnv {
  RECORDER_URL: string;
}

type Reply =
  | { ok: true; value: unknown }
  | { error: { code?: string; message: string }; ok: false };

const send = async (env: RecorderEnv, body: unknown): Promise<unknown> => {
  const response = await fetch(env.RECORDER_URL, {
    body: JSON.stringify(body),
    method: "POST",
  });
  if (!response.ok) {
    throw new Error(`vault unavailable: ${String(response.status)}`);
  }
  const reply = (await response.json()) as Reply;
  if (reply.ok) {
    return reply.value;
  }
  const { code, message } = reply.error;
  throw Object.assign(new Error(message), { code, name: "VaultCallError" });
};

type Record = (name: string, args: unknown) => Promise<unknown>;

class RecordedCalls extends RpcTarget {}

const recorders = new WeakMap<RecordedCalls, Record>();

// Every method of the real target, recorded by name.
for (const name of Object.getOwnPropertyNames(CardProcessingVault.prototype)) {
  if (name !== "constructor") {
    Object.defineProperty(RecordedCalls.prototype, name, {
      value(this: RecordedCalls, args: unknown) {
        return recorders.get(this)?.(name, args);
      },
    });
  }
}

export class UserVault extends DurableObject<RecorderEnv> {
  cardProcessing(vault: string, guard?: unknown) {
    const record: Record = (name: string, args: unknown) =>
      send(this.env, { call: { args, guard, name }, vault });
    const target = new RecordedCalls();
    recorders.set(target, record);
    return target;
  }

  completeDispatch(vault: string, args: unknown) {
    return send(this.env, {
      call: { args, name: "completeDispatch" },
      vault,
    });
  }
}

export default {
  fetch: () => new Response("vault test double", { status: 404 }),
};
