import { Link } from "@tanstack/react-router";
import type { ComponentProps } from "react";

export type AppLinkProps = Omit<
  ComponentProps<typeof Link>,
  "href" | "to" | "search" | "hash" | "params"
> & {
  href: string;
};

export function AppLink({ href, ...props }: AppLinkProps) {
  // `aria-current="page"`; only a link to this exact URL is the current page
  // (Settings in a sub-page's breadcrumb is not).
  return <Link activeOptions={{ exact: true }} href={href} to="." {...props} />;
}
