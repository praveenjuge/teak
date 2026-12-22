import type { SVGProps } from "react";
import type { IconNode } from "vadivam";
import { cn } from "@/lib/utils";

/**
 * A Vadivam icon in a view React still renders; `Icon` draws the same markup
 * in an Effect UI one. Hidden from screen readers unless it's given a name.
 */
export function IconSvg({
  className,
  icon,
  strokeWidth = 2,
  ...props
}: Omit<SVGProps<SVGSVGElement>, "children"> & { icon: IconNode }) {
  const labelled = Boolean(props["aria-label"] || props["aria-labelledby"]);
  return (
    // biome-ignore lint/a11y/noSvgWithoutTitle: named by aria-label, or hidden.
    <svg
      aria-hidden={labelled ? undefined : true}
      fill="none"
      height={24}
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={strokeWidth}
      viewBox="0 0 24 24"
      width={24}
      {...props}
      className={cn("vadivam", className)}
    >
      {icon.map(([, attrs]) => (
        <path d={String(attrs.d ?? "")} key={String(attrs.d)} />
      ))}
    </svg>
  );
}
