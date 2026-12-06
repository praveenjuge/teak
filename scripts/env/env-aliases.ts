export const CANONICAL_SITE_URL = "SITE_URL";

export const CANONICAL_FACTS = [CANONICAL_SITE_URL] as const;

export const ALIAS_DERIVATIONS: Record<string, readonly string[]> = {
  [CANONICAL_SITE_URL]: ["VITE_PUBLIC_WORKOS_REDIRECT_URI"],
};

const ALIAS_TO_CANONICAL = new Map<string, string>(
  Object.entries(ALIAS_DERIVATIONS).flatMap(([canonical, aliases]) =>
    aliases.map((alias) => [alias, canonical] as const)
  )
);

export const isFrameworkAlias = (name: string): boolean =>
  ALIAS_TO_CANONICAL.has(name);

export const canonicalFor = (name: string): string | undefined =>
  ALIAS_TO_CANONICAL.get(name);

export const frameworkAliases = (): string[] => [...ALIAS_TO_CANONICAL.keys()];
