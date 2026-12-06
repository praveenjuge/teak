import { DurableObject } from "cloudflare:workers";

// A stand-in vault for engine.test.ts: its `workflowCall` and
// `workflowBatch` hand each call to the test's recorder, which answers as a
// real vault would. A refusal is thrown as the real vault throws it (a
// `VaultCallError`, src/backend/background/ports.ts), so the run sees it
// after it crosses Workers RPC. A recorder that answers with an error status
// stands for the vault not answering at all.

interface RecorderEnv {
  RECORDER_URL: string;
}

type Reply =
  | { ok: true; value: unknown }
  | { error: { code?: string; index?: number; message: string }; ok: false };

export class UserVault extends DurableObject<RecorderEnv> {
  workflowCall(
    vault: string,
    name: string,
    args: unknown,
    guard?: unknown
  ): Promise<unknown> {
    return this.send({ call: { args, guard, name }, vault });
  }

  workflowBatch(vault: string, ops: unknown[], guard?: unknown) {
    return this.send({ batch: { guard, ops }, vault });
  }

  private async send(body: unknown): Promise<unknown> {
    const response = await fetch(this.env.RECORDER_URL, {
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
    const { code, index, message } = reply.error;
    throw Object.assign(new Error(message), {
      code,
      index,
      name: "VaultCallError",
    });
  }
}

export default {
  fetch: () => new Response("vault test double", { status: 404 }),
};
