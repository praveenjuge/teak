import type { PublicApiOperationCall } from "@teak/shared/publicApiContract";
import { Effect } from "effect";
import { useBulkUpdateCards } from "@/hooks/useCardMutations";
import { callV1 } from "@/lib/appApi";
import { sendV1Write, v1Write } from "@/lib/appQueries";
import { useMutation } from "@/lib/appStore";
import { useScoped } from "@/lib/scoped";
import { getModelContext } from "@/lib/webmcpContext";

/** A catalog tool's call as `callV1` takes it; it sends no extra headers. */
const v1InputOf = ({ body, params, query }: PublicApiOperationCall) =>
  ({
    ...(params ? { params } : {}),
    ...(query ? { query } : {}),
    ...(body === undefined ? {} : { body }),
  }) as never;

// In call order with the app's own writes, and the library reads again after.
const webMcpWrite = v1Write("webmcp", (call: PublicApiOperationCall) =>
  sendV1Write(call.operationId, v1InputOf(call))
);

export function WebMcpTools() {
  // The app's own tag edit, so a tag an agent adds shows at once, as the
  // same change made by hand does.
  const bulkUpdateCards = useBulkUpdateCards();
  const write = useMutation(webMcpWrite).mutateAsync;

  useScoped(() => {
    const modelContext = getModelContext();
    if (!modelContext) {
      return Effect.void;
    }
    return Effect.gen(function* () {
      // The tools come off the page when the Scope closes.
      const controller = yield* Effect.acquireRelease(
        Effect.sync(() => new AbortController()),
        (aborted) => Effect.sync(() => aborted.abort())
      );
      // Only a browser with WebMCP downloads the tools.
      yield* Effect.tryPromise(() => import("@/lib/webmcp")).pipe(
        Effect.flatMap(({ registerTeakWebMcpTools }) =>
          Effect.tryPromise(() =>
            registerTeakWebMcpTools(
              modelContext,
              {
                read: (call, signal) =>
                  callV1(call.operationId, v1InputOf(call), { signal }),
                write,
                editCardTags: ({ action, cardId, tags }) =>
                  bulkUpdateCards({ action, cardIds: [cardId], tags }),
              },
              { signal: controller.signal }
            )
          )
        ),
        Effect.catch(() => Effect.sync(() => controller.abort())),
        Effect.forkScoped
      );
    });
  }, [bulkUpdateCards, write]);

  return null;
}
