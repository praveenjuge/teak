import { useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import { Suspense } from "react";
import { lazyWithPreload } from "@/lib/lazyWithPreload";
import { SettingsShell } from "./SettingsShell";

// The generic loading shell also serves the library. Load the interactive
// Settings header only when that shell actually displays Settings.
const SettingsHeader =
  import.meta.env.SSR || process.env.NODE_ENV === "test"
    ? (await import("./SettingsHeader")).SettingsHeader
    : lazyWithPreload(
        Effect.map(
          Effect.tryPromise(() => import("./SettingsHeader")),
          (module) => module.SettingsHeader
        )
      );

const TILE_KEYS = ["plan", "appearance", "integrations", "security", "data"];

function SkeletonBar({ className }: { className: string }) {
  return (
    <span
      className={`bg-muted block animate-pulse rounded-full ${className}`}
    />
  );
}

export function SettingsPageSkeleton() {
  const t = useTranslations("settings.skeleton");
  return (
    <div className="flow-root">
      <SettingsShell
        header={
          <Suspense fallback={<div aria-hidden className="mb-3 h-13" />}>
            <SettingsHeader />
          </Suspense>
        }
        nav={
          <div aria-hidden className="space-y-4 px-2.5 pt-2">
            {["a", "b", "c", "d", "e", "f"].map((key) => (
              <SkeletonBar className="h-4 w-28" key={key} />
            ))}
          </div>
        }
      >
        <span className="sr-only" role="status">
          {t("loading")}
        </span>
        <div aria-hidden>
          <div className="space-y-2.5 pb-6">
            <SkeletonBar className="h-5 w-24" />
            <SkeletonBar className="h-4 w-64" />
          </div>
          <div className="flex items-center justify-between gap-4 border-t py-6">
            <span className="space-y-2">
              <SkeletonBar className="h-4 w-24" />
              <SkeletonBar className="h-3.5 w-56" />
            </span>
            <span className="h-8 w-24 rounded-full border" />
          </div>
          <div className="divide-y rounded-xl border">
            {TILE_KEYS.map((key) => (
              <div className="flex items-center gap-3.5 px-4 py-3.5" key={key}>
                <span className="bg-muted size-[18px] shrink-0 animate-pulse rounded" />
                <span className="flex-1 space-y-2">
                  <SkeletonBar className="h-3.5 w-24" />
                  <SkeletonBar className="h-3 w-40" />
                </span>
              </div>
            ))}
          </div>
        </div>
      </SettingsShell>
    </div>
  );
}
