import { DurableObject, RpcTarget } from "cloudflare:workers";
import { Effect } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { discardBody, vendorHttpClientLayer } from "../../http/safeHttpClient";
import { CardProcessingVault } from "./vault/rpc";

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

const send = Effect.fn("send")(function* (env: RecorderEnv, body: unknown) {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client.execute(
    HttpClientRequest.post(env.RECORDER_URL).pipe(
      HttpClientRequest.bodyJsonUnsafe(body)
    )
  );
  if (response.status < 200 || response.status >= 300) {
    yield* discardBody(response);
    return yield* Effect.fail(
      new Error(`vault unavailable: ${String(response.status)}`)
    );
  }
  const reply = (yield* response.json) as Reply;
  if (reply.ok) {
    return reply.value;
  }
  const { code, message } = reply.error;
  return yield* Effect.fail(
    Object.assign(new Error(message), { code, name: "VaultCallError" })
  );
}, Effect.provide(vendorHttpClientLayer));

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
      Effect.runPromise(send(this.env, { call: { args, guard, name }, vault }));
    const target = new RecordedCalls();
    recorders.set(target, record);
    return target;
  }

  completeDispatch(vault: string, args: unknown) {
    return Effect.runPromise(
      send(this.env, {
        call: { args, name: "completeDispatch" },
        vault,
      })
    );
  }
}

export default {
  fetch: () => new Response("vault test double", { status: 404 }),
};
