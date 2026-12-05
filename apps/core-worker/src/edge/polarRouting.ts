// Polar's webhooks, through the edge proxy at `/api/polar/events`. An event
// about one account (a subscription, an order, its customer) goes to the
// backend that serves the account; any other (a product) goes to both, since
// each keeps its own copy of the catalog. Each backend checks the signature
// itself; the edge only reads which account the event names.

export const POLAR_EVENTS_PATH = "/polar/events";

interface PolarCustomer {
  external_id?: unknown;
  metadata?: { userId?: unknown } | null;
}

const ownerOf = (customer: PolarCustomer | null | undefined) => {
  const fromMetadata = customer?.metadata?.userId;
  if (typeof fromMetadata === "string" && fromMetadata) {
    return fromMetadata;
  }
  return typeof customer?.external_id === "string" && customer.external_id
    ? customer.external_id
    : null;
};

/**
 * The Teak user an event names, as Polar's webhook body carries it
 * (`customer.metadata.userId`, else the customer's `external_id`), or null
 * for an event about no account. Reads a copy of the request.
 */
export const polarEventOwner = async (
  request: Request
): Promise<string | null> => {
  let event: { data?: Record<string, unknown>; type?: unknown };
  try {
    event = (await request.clone().json()) as typeof event;
  } catch {
    return null;
  }
  const type = typeof event.type === "string" ? event.type : "";
  const data = event.data ?? {};
  if (type.startsWith("customer.")) {
    return ownerOf(data as PolarCustomer);
  }
  return ownerOf(data.customer as PolarCustomer | undefined);
};

export const isPolarEvent = (request: Request, upstreamPath: string) =>
  request.method === "POST" && upstreamPath === POLAR_EVENTS_PATH;
