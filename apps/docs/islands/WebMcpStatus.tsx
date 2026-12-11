// biome-ignore lint/correctness/noUndeclaredDependencies: Blume renders islands with its own React.
import { useEffect, useState } from "react";

export const client = "only";

interface PageTool {
  description?: string;
  name: string;
}

interface WebMcpProbe {
  supported: boolean;
  tools: PageTool[];
}

const boxStyle = {
  border: "1px solid var(--blume-accent, currentColor)",
  borderRadius: 12,
  padding: "12px 16px",
} as const;

const readModelContext = (): {
  getTools?: () => Promise<PageTool[]>;
} | null => {
  const doc = document as Document & {
    modelContext?: { getTools?: () => Promise<PageTool[]> };
  };
  if (doc.modelContext) {
    return doc.modelContext;
  }
  const nav = navigator as Navigator & {
    modelContext?: { getTools?: () => Promise<PageTool[]> };
  };
  return nav.modelContext ?? null;
};

export default function WebMcpStatus() {
  const [probe, setProbe] = useState<WebMcpProbe | null>(null);

  useEffect(() => {
    let cancelled = false;
    const modelContext = readModelContext();
    if (!modelContext?.getTools) {
      setProbe({ supported: Boolean(modelContext), tools: [] });
      return;
    }
    // biome-ignore lint/plugin/no-promise-code: island script; Effect stays out of the docs site's JS.
    modelContext
      .getTools()
      .then((tools) => {
        if (!cancelled) {
          setProbe({ supported: true, tools: tools ?? [] });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setProbe({ supported: true, tools: [] });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!probe) {
    return (
      <div
        data-supported="checking"
        data-testid="webmcp-status"
        style={boxStyle}
      >
        Checking this browser for WebMCP support…
      </div>
    );
  }

  if (!probe.supported) {
    return (
      <div data-supported="false" data-testid="webmcp-status" style={boxStyle}>
        <strong>This browser does not expose WebMCP yet.</strong> Teak&apos;s
        in-browser tools appear once your browser ships{" "}
        <code>document.modelContext</code> — Chrome&apos;s WebMCP preview needs
        its experimental flag enabled.
      </div>
    );
  }

  return (
    <div data-supported="true" data-testid="webmcp-status" style={boxStyle}>
      <strong>This browser supports WebMCP.</strong>{" "}
      {probe.tools.length === 0 ? (
        <>
          No tools are registered on this docs page. Sign in to the Teak web
          app, where the seven tools listed above are registered for your
          session.
        </>
      ) : (
        <>
          Tools on this page: {probe.tools.map((tool) => tool.name).join(", ")}
        </>
      )}
    </div>
  );
}
