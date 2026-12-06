import type { WorkflowName } from "@teak/files-protocol";
import type { AiBackfillMessage } from "../../queues/aiBackfill";

// The Worker's own bindings the backend's background work reaches
// (src/coreBackground.ts): the three Workflows, the object-deletion and AI
// backfill queues, and PostHog over `fetch`. Each records what it was handed.

export interface FakeRun {
  id: string;
  params: Record<string, unknown>;
  workflow: WorkflowName;
}

export interface CoreBindingsOptions {
  /** Refuses a new run with this message, by instance ID. */
  refuse?: (id: string) => string | undefined;
  /** Runs Workflows knows, by instance ID; a run started here is `running`. */
  statuses?: Record<string, string>;
}

const queue = <Body>(into: Body[]) => ({
  send: (body: Body) => {
    into.push(body);
    return Promise.resolve();
  },
  sendBatch: (messages: { body: Body }[]) => {
    into.push(...messages.map((message) => message.body));
    return Promise.resolve();
  },
});

export const fakeCoreBindings = (options: CoreBindingsOptions = {}) => {
  const runs: FakeRun[] = [];
  const deletions: { keys: string[] }[] = [];
  const backfill: AiBackfillMessage[] = [];
  const statuses = new Map(Object.entries(options.statuses ?? {}));
  const workflow = (name: WorkflowName) =>
    ({
      createBatch: ({
        instances,
      }: {
        instances: { id: string; params: Record<string, unknown> }[];
      }) => {
        const errors: { code: number; index: number; message: string }[] = [];
        instances.forEach((instance, index) => {
          const refused = options.refuse?.(instance.id);
          if (refused) {
            errors.push({ code: 500, index, message: refused });
            return;
          }
          runs.push({ ...instance, workflow: name });
          if (!statuses.has(instance.id)) {
            statuses.set(instance.id, "running");
          }
        });
        return Promise.resolve({ created: [], errors });
      },
      get: (id: string) => {
        const status = statuses.get(id);
        if (!status) {
          return Promise.reject(new Error("instance.not_found"));
        }
        return Promise.resolve({
          status: () => Promise.resolve({ status }),
          terminate: () => {
            statuses.set(id, "terminated");
            return Promise.resolve();
          },
        });
      },
    }) as unknown as Workflow;
  return {
    backfill,
    deletions,
    env: {
      AI_BACKFILL: queue(backfill) as unknown as Queue<AiBackfillMessage>,
      CARD_PROCESSING: workflow("card-processing"),
      EXPORTS: workflow("export"),
      IMPORTS: workflow("import"),
      OBJECT_DELETIONS: queue(deletions) as unknown as Queue<{
        keys: string[];
      }>,
    },
    runs,
    statuses,
  };
};

/**
 * Catches what is sent to PostHog until `restore`: each batch's events, by
 * name.
 */
export const capturePostHog = () => {
  const original = globalThis.fetch;
  const events: string[] = [];
  globalThis.fetch = ((_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as {
      batch: { event: string }[];
    };
    events.push(...body.batch.map((entry) => entry.event));
    return Promise.resolve(new Response("{}"));
  }) as unknown as typeof fetch;
  return {
    events,
    restore: () => {
      globalThis.fetch = original;
    },
  };
};
