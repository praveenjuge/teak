import { WorkerEntrypoint } from "cloudflare:workers";

// teak-api's `WorkflowGateway` for engine.test.ts: hands each call to the
// test's recorder, which answers as the real gateway would. A recorder that
// answers with an error status stands for teak-api not answering at all.

interface RecorderEnv {
  RECORDER_URL: string;
}

export class WorkflowGateway extends WorkerEntrypoint<RecorderEnv> {
  async call(vault: string, payload: unknown): Promise<unknown> {
    const response = await fetch(this.env.RECORDER_URL, {
      body: JSON.stringify({ payload, vault }),
      method: "POST",
    });
    if (!response.ok) {
      throw new Error(`teak-api unavailable: ${String(response.status)}`);
    }
    return await response.json();
  }
}

export default {
  fetch: () => new Response("teak-api test double", { status: 404 }),
};
