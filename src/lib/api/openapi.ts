import { z } from "zod";
import { postInput, postPatchInput } from "@/lib/social/inputs";
import { slotsInput } from "@/lib/social/queue";
import { articleInput, articlePatchInput } from "./article-input";
import { API_ENDPOINTS, type ApiEndpoint } from "./endpoints";

type JsonSchema = Record<string, unknown>;

/** The `{ error: { code, message, details? } }` envelope every failure returns. */
const ERROR_SCHEMA: JsonSchema = {
  type: "object",
  required: ["error"],
  properties: {
    error: {
      type: "object",
      required: ["code", "message"],
      properties: {
        code: { type: "string" },
        message: { type: "string" },
        details: { description: "Optional machine-readable detail, such as validation issues." },
      },
    },
  },
};

function errorResponse(description: string): JsonSchema {
  return {
    description,
    content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
  };
}

/** The statuses any endpoint can answer with, whatever its happy path returns. */
const ERROR_RESPONSES: Record<string, JsonSchema> = {
  "400": errorResponse("The request or its body is invalid."),
  "401": errorResponse("The API key is missing or invalid."),
  "403": errorResponse("The API key lacks the required scope."),
  "404": errorResponse("The resource was not found."),
  "409": errorResponse("The resource is in a state that refuses the change."),
  "429": errorResponse("The key or the action is rate limited; retry after the `Retry-After` delay."),
};

const OK_RESPONSE: JsonSchema = {
  description: "Success.",
  content: { "application/json": { schema: { type: "object", additionalProperties: true } } },
};

/** Groups the manifest's paths into documentation sections. */
const TAGS: Record<string, string> = {
  accounts: "Accounts",
  calendar: "Calendar",
  slots: "Queue slots",
  posts: "Posts",
  articles: "Articles",
  media: "Media",
  webhooks: "Webhooks",
  "openapi.json": "Documentation",
};

function tagFor(endpoint: ApiEndpoint): string {
  const area = endpoint.path.split("/").filter(Boolean)[0] ?? "";
  return TAGS[area] ?? "Other";
}

/**
 * Converts a Zod schema into the JSON Schema embedded in the document. Zod
 * cannot express every construct in JSON Schema; anything it refuses degrades
 * to a permissive object instead of failing the build.
 */
function jsonSchema(schema: z.ZodType): JsonSchema {
  try {
    const converted = z.toJSONSchema(schema, { io: "input" }) as JsonSchema;
    // `$schema` belongs once at a document root, not inside every component.
    delete converted.$schema;
    return converted;
  } catch {
    return { type: "object" };
  }
}

/** Declares a parameter for every `{name}` placeholder in the endpoint's path. */
function pathParameters(endpoint: ApiEndpoint): JsonSchema[] {
  return [...endpoint.path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({
    name,
    in: "path",
    required: true,
    schema: name === "id" ? { type: "string", format: "uuid" } : { type: "string" },
    ...(name === "id" ? { description: "The resource's UUID." } : {}),
  }));
}

/** Request bodies for the endpoints that accept one, keyed by `METHOD path`. */
const REQUEST_BODIES: Record<string, JsonSchema> = {
  "POST /posts": { $ref: "#/components/schemas/PostInput" },
  "PATCH /posts/{id}": { $ref: "#/components/schemas/PostPatchInput" },
  "PUT /slots": {
    type: "object",
    required: ["slots"],
    properties: { slots: { $ref: "#/components/schemas/SlotsInput" } },
  },
  "POST /articles": { $ref: "#/components/schemas/ArticleInput" },
  "PATCH /articles/{id}": { $ref: "#/components/schemas/ArticlePatchInput" },
};

function operation(endpoint: ApiEndpoint): JsonSchema {
  const body = REQUEST_BODIES[`${endpoint.method} ${endpoint.path}`];
  const parameters = pathParameters(endpoint);
  return {
    tags: [tagFor(endpoint)],
    summary: endpoint.summary,
    description: endpoint.scope
      ? `Requires the \`${endpoint.scope}\` scope.`
      : "No API key is required.",
    security: endpoint.scope ? [{ bearerAuth: [] }] : [],
    ...(parameters.length ? { parameters } : {}),
    ...(body
      ? { requestBody: { required: true, content: { "application/json": { schema: body } } } }
      : {}),
    responses: { "200": OK_RESPONSE, ...ERROR_RESPONSES },
  };
}

function paths(): Record<string, Record<string, JsonSchema>> {
  const result: Record<string, Record<string, JsonSchema>> = {};
  for (const endpoint of API_ENDPOINTS) {
    (result[endpoint.path] ??= {})[endpoint.method.toLowerCase()] = operation(endpoint);
  }
  return result;
}

/** The OpenAPI 3.1 document for the REST API, generated from the endpoint manifest. */
export function openApiDocument(): Record<string, unknown> {
  return {
    openapi: "3.1.0",
    info: {
      title: "Social Media Studio API",
      version: "1.0.0",
      description: [
        "The REST API for the Social Media Studio: manage posts, articles, media and the publishing queue.",
        "Send the API key as `Authorization: Bearer <key>` or `X-API-Key: <key>`.",
      ].join("\n\n"),
    },
    servers: [{ url: "/api/v1" }],
    security: [{ bearerAuth: [] }],
    tags: [...new Set(API_ENDPOINTS.map(tagFor))].map((name) => ({ name })),
    paths: paths(),
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          description: "An API key created on the Developer page.",
        },
      },
      schemas: {
        Error: ERROR_SCHEMA,
        PostInput: jsonSchema(postInput),
        PostPatchInput: jsonSchema(postPatchInput),
        ArticleInput: jsonSchema(articleInput),
        ArticlePatchInput: jsonSchema(articlePatchInput),
        SlotsInput: jsonSchema(slotsInput),
      },
    },
  };
}
