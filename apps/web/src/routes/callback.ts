import { createFileRoute } from "@tanstack/react-router";
import { authCallback } from "@/server/authCallback";
import { runWeb } from "@/server/runtime";

export const Route = createFileRoute("/callback")({
  server: {
    handlers: {
      GET: ({ request }) => runWeb(authCallback(request)),
    },
  },
});
