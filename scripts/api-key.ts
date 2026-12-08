/**
 * Creates a scoped API key for the REST API and the MCP endpoint and prints it once.
 *
 * Run it with the react-server condition so the server-only modules resolve:
 *   bun --conditions=react-server scripts/api-key.ts --name "My agent" --scopes posts:read,posts:write
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvConfig } from "@next/env";
import { apiKeyInput } from "../src/lib/api/key-input";
import { createApiKeyRecord } from "../src/lib/api/key-service";
import { SCOPES } from "../src/lib/api/scopes";

const USAGE = `Usage: bun --conditions=react-server scripts/api-key.ts --name <name> --scopes <scope,scope>

Creates a scoped API key for the REST API and the MCP endpoint.
The key is printed once; store it somewhere safe.

Scopes: ${SCOPES.join(", ")}`;

function readFlag(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

/** Validates the CLI flags and creates the key, returning its plaintext once. */
export async function createKeyFromArgs(argv: string[]): Promise<string> {
  const parsed = apiKeyInput.safeParse({
    name: readFlag(argv, "--name") ?? "",
    scopes: (readFlag(argv, "--scopes") ?? "")
      .split(",")
      .map((scope) => scope.trim())
      .filter(Boolean),
  });
  if (!parsed.success) {
    throw new Error(`${parsed.error.issues[0]?.message ?? "Check the arguments."}\n\n${USAGE}`);
  }

  const { key } = await createApiKeyRecord(parsed.data, "cli");
  return key;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadEnvConfig(process.cwd(), process.env.NODE_ENV === "development");
  void createKeyFromArgs(process.argv.slice(2))
    .then((key) => {
      console.log(key);
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : "Could not create the API key.");
      process.exitCode = 1;
    });
}
