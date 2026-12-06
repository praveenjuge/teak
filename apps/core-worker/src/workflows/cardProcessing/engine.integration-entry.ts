import { DurableObject } from "cloudflare:workers";

// A stand-in vault for engine.test.ts: its `serveGateway` hands each call to
// the test's recorder, which answers as a real vault would. A recorder that
// answers with an error status stands for the vault not answering at all.

interface RecorderEnv {
  RECORDER_URL: string;
}

export class UserVault extends DurableObject<RecorderEnv> {
  async serveGateway(vault: string, payload: unknown): Promise<unknown> {
    const response = await fetch(this.env.RECORDER_URL, {
      body: JSON.stringify({ payload, vault }),
      method: "POST",
    });
    if (!response.ok) {
      throw new Error(`vault unavailable: ${String(response.status)}`);
    }
    return await response.json();
  }
}

export default {
  fetch: () => new Response("vault test double", { status: 404 }),
};
