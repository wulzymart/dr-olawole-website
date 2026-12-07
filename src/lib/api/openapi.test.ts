import { expect, it } from "vitest";
import { API_ENDPOINTS } from "./endpoints";
import { openApiDocument } from "./openapi";
import { SCOPES } from "./scopes";

it("documents exactly the manifest endpoints", () => {
  const document = openApiDocument() as { paths: Record<string, Record<string, unknown>> };
  const documented = Object.entries(document.paths)
    .flatMap(([path, methods]) => Object.keys(methods).map((method) => `${method.toUpperCase()} ${path.replace(/^\/api\/v1/, "")}`))
    .sort();
  expect(documented).toEqual(API_ENDPOINTS.map((e) => `${e.method} ${e.path}`).sort());
});

it("declares a known scope for every secured endpoint", () => {
  for (const endpoint of API_ENDPOINTS) {
    if (endpoint.scope) expect(SCOPES).toContain(endpoint.scope);
  }
});
