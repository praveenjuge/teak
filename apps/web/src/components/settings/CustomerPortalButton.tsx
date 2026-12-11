import { Effect } from "effect";
import { type ReactNode, useState } from "react";
import { fire } from "../../lib/scoped";
import { cn } from "../../lib/utils";
import { buttonVariants } from "../ui/button";
import { Spinner } from "../ui/spinner";

interface CustomerPortalButtonProps {
  "aria-label"?: string;
  children: ReactNode;
  className?: string;
  onCreatePortal: () => Effect.Effect<void>;
}

export function CustomerPortalButton({
  "aria-label": ariaLabel,
  className,
  children,
  onCreatePortal,
}: CustomerPortalButtonProps) {
  const [isLoading, setIsLoading] = useState(false);

  const handlePortal = () => {
    setIsLoading(true);
    fire(
      onCreatePortal().pipe(
        Effect.ensuring(Effect.sync(() => setIsLoading(false)))
      )
    );
  };

  const label = isLoading ? <Spinner /> : children;

  return (
    <button
      aria-label={ariaLabel}
      className={cn(
        buttonVariants({
          variant: "link",
          size: "sm",
        }),
        className
      )}
      disabled={isLoading}
      onClick={handlePortal}
      type="button"
    >
      {label}
    </button>
  );
}
