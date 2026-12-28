import { Effect } from "effect";
import type { CoreOps } from "../../index";
import type { WorkflowName } from "../../protocol";
import type { QuickCardRun } from "../../workflows/dispatch";

// The Worker's own bindings the backend's background work reaches
// (src/ops/coreBackground.ts): the three Workflows, the object-deletion queue, and PostHog over `fetch`. Each records what it was handed.

export interface FakeRun {
  id: string;
  params: Record<string, unknown>;
  workflow: WorkflowName;
}

export interface CoreBindingsOptions {
  refuse?: (id: string) => string | undefined;
  statuses?: Record<string, string>;
}

const queue = <Body>(into: Body[]) => ({
  send: (body: Body) =>
    Effect.runPromise(
      Effect.sync(() => {
        into.push(body);
      })
    ),
  sendBatch: (messages: { body: Body }[]) =>
    Effect.runPromise(
      Effect.sync(() => {
        into.push(...messages.map((message) => message.body));
      })
    ),
});

export const fakeCoreBindings = (options: CoreBindingsOptions = {}) => {
  const runs: FakeRun[] = [];
  const quickRuns: QuickCardRun[] = [];
  const deletions: { keys: string[] }[] = [];
  const statuses = new Map(Object.entries(options.statuses ?? {}));
  const workflow = (name: WorkflowName) =>
    ({
      createBatch: ({
        instances,
      }: {
        instances: { id: string; params: Record<string, unknown> }[];
      }) =>
        Effect.runPromise(
          Effect.sync(() => {
            const errors: { code: number; index: number; message: string }[] =
              [];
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
            return { created: [], errors };
          })
        ),
      get: (id: string) =>
        Effect.runPromise(
          Effect.sync(() => {
            const status = statuses.get(id);
            if (!status) {
              throw new Error("instance.not_found");
            }
            return {
              status: () => Effect.runPromise(Effect.succeed({ status })),
              terminate: () =>
                Effect.runPromise(
                  Effect.sync(() => {
                    statuses.set(id, "terminated");
                  })
                ),
            };
          })
        ),
    }) as unknown as Workflow;
  return {
    deletions,
    env: {
      CARD_PROCESSING: workflow("card-processing"),
      EXPORTS: workflow("export"),
      IMPORTS: workflow("import"),
      OBJECT_DELETIONS: queue(deletions) as unknown as Queue<{
        keys: string[];
      }>,
    },
    /** Takes text cards at once, as `CoreOps.runCard` does. */
    quickCore: {
      runCard: (run: QuickCardRun) => {
        quickRuns.push(run);
      },
    } as unknown as CoreOps,
    quickRuns,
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
  globalThis.fetch = ((_url: string, init: RequestInit) =>
    Effect.runPromise(
      Effect.sync(() => {
        const body = JSON.parse(String(init.body)) as {
          batch: { event: string }[];
        };
        events.push(...body.batch.map((entry) => entry.event));
        return new Response("{}");
      })
    )) as unknown as typeof fetch;
  return {
    events,
    restore: () => {
      globalThis.fetch = original;
    },
  };
};
