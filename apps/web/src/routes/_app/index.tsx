import { createFileRoute } from "@tanstack/react-router";
import { loadPageQueries } from "@/lib/pageQueries";
import { titleHead } from "@/lib/pageTitle";
import { LibraryScreen } from "@/screens/LibraryScreen";

export const Route = createFileRoute("/_app/")({
  loader: loadPageQueries,
  head: titleHead(),
  component: () => <LibraryScreen />,
});
