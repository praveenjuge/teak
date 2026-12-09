import { matchPublicApiOperation } from "@teak/shared/publicApiContract";
import Ajv, { type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";
import { env } from "./env";

// Every answer `apiFetch` gets from a `/v1` operation is checked against the
// OpenAPI document the stack serves at `/openapi.json`: a JSON answer must
// match the schema documented for its status, and a success must be a
// status the document lists. The document is written from the same Zod
// declarations as the API's request parsing (`packages/shared/publicApiOpenApi`),
// so the API specs prove the two agree.

interface Answer {
  content?: Record<string, { schema?: object }>;
}

interface Spec {
  components: unknown;
  paths: Record<
    string,
    Record<string, { operationId?: string; responses?: Record<string, Answer> }>
  >;
}

/** The document's path template for a request, such as `/v1/cards/{cardId}`. */
const templateOf = (spec: Spec, method: string, pathname: string) => {
  if (pathname in spec.paths) {
    return pathname;
  }
  const match = matchPublicApiOperation(method.toUpperCase(), pathname);
  return match
    ? Object.entries(spec.paths).find(([, operations]) =>
        Object.values(operations).some(
          (operation) => operation.operationId === match.operationId
        )
      )?.[0]
    : undefined;
};

const openApi = async () => {
  const response = await fetch(`${env.apiUrl}/openapi.json`);
  if (!response.ok) {
    throw new Error(`OpenAPI failed: ${response.status}`);
  }
  const spec = (await response.json()) as Spec;
  const ajv = new Ajv({ strict: false, allErrors: true });
  addFormats(ajv as any);
  const compiled = new Map<unknown, ValidateFunction>();
  /**
   * Checks one answer by the request's method and path (`/v1/cards/abc`
   * or the template `/v1/cards/{cardId}`). Throws when the answer doesn't
   * match, or a success's status isn't documented; an error status the
   * document doesn't list is let through.
   */
  const validate = (
    path: string,
    method: string,
    status: number,
    payload: unknown,
    hasBody = true
  ) => {
    const pathname = new URL(path, "http://api.invalid").pathname;
    const template = templateOf(spec, method, pathname);
    const operation = template
      ? spec.paths[template]?.[method.toLowerCase()]
      : undefined;
    if (!operation) {
      throw new Error(`OpenAPI has no ${method} ${pathname}`);
    }
    const answer = operation.responses?.[status];
    if (!answer) {
      if (status < 400) {
        throw new Error(
          `OpenAPI doesn't list ${status} for ${method} ${template}`
        );
      }
      return;
    }
    const schema = answer.content?.["application/json"]?.schema;
    if (!(schema && hasBody)) {
      return;
    }
    let check = compiled.get(schema);
    if (!check) {
      check = ajv.compile({ ...schema, components: spec.components });
      compiled.set(schema, check);
    }
    if (check(payload) !== true) {
      throw new Error(
        `OpenAPI mismatch ${method} ${template} ${status}: ${ajv.errorsText(check.errors)}\n${JSON.stringify(payload).slice(0, 2000)}`
      );
    }
  };
  return { spec, validate };
};

let loaded: ReturnType<typeof openApi> | undefined;

/** The served OpenAPI document and a check of answers against it. */
export const loadOpenApi = () => {
  loaded ??= openApi();
  return loaded;
};

const isV1 = (path: string) => /^\/v1(\/|$|\?)/.test(path);

// Hermetic suites answer every request with their own fakes, not the API.
const hermetic = process.env.TEAK_E2E_HERMETIC === "1";

/** Checks a `/v1` answer against the OpenAPI document, if it is JSON. */
export const checkApiAnswer = async (
  path: string,
  method: string,
  response: Response
) => {
  if (hermetic || !isV1(path)) {
    return;
  }
  const { validate } = await loadOpenApi();
  const isJson = response.headers
    .get("content-type")
    ?.includes("application/json");
  if (!isJson) {
    if (response.status < 400 && response.status !== 204) {
      validate(path, method, response.status, undefined, false);
    }
    return;
  }
  validate(path, method, response.status, await response.clone().json());
};

export const apiFetch = async (
  path: string,
  apiKey: string,
  init: RequestInit = {}
) => {
  // The origin is the fixed local API; tests pass only literal paths.
  // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
  const response = await fetch(`${env.apiUrl}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  await checkApiAnswer(path, init.method ?? "GET", response);
  return response;
};
