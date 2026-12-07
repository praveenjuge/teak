import { useMutation } from "@tanstack/react-query";
import type { PublicApiOperationCall } from "@teak/shared/publicApiContract";
import { useEffect } from "react";
import { useBulkUpdateCards } from "@/hooks/useCardMutations";
import { callV1 } from "@/lib/appApi";
import { sendV1Write, v1Write } from "@/lib/appQueries";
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

  useEffect(() => {
    const modelContext = getModelContext();
    if (!modelContext) {
      return;
    }
    const controller = new AbortController();
    // Only a browser with WebMCP downloads the tools.
    const register = async () => {
      const { registerTeakWebMcpTools } = await import("@/lib/webmcp");
      if (controller.signal.aborted) {
        return;
      }
      await registerTeakWebMcpTools(
        modelContext,
        {
          read: (call, signal) =>
            callV1(call.operationId, v1InputOf(call), { signal }),
          write,
          editCardTags: ({ action, cardId, tags }) =>
            bulkUpdateCards({ action, cardIds: [cardId], tags }),
        },
        { signal: controller.signal }
      );
    };
    register().catch(() => controller.abort());
    return () => controller.abort();
  }, [bulkUpdateCards, write]);

  return null;
}
