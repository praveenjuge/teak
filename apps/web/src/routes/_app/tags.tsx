import { createFileRoute } from "@tanstack/react-router";
import { EffectView } from "@/components/ui/EffectView";
import { loadPageQueries } from "@/lib/pageQueries";
import { titleHead } from "@/lib/pageTitle";
import { TagsScreen } from "@/screens/TagsScreen";

export const Route = createFileRoute("/_app/tags")({
  loader: loadPageQueries,
  head: titleHead((t) => t("screens.tags.title")),
  component: TagsPage,
});

function TagsPage() {
  return <EffectView component={TagsScreen} props={{}} />;
}
