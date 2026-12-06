import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvConfig } from "@next/env";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { BootstrapConfigurationError, initializeAdmin } from "../src/lib/auth-bootstrap";
import { getBetterAuthConfig } from "../src/lib/better-auth-config";
import { createDb, getDatabaseUrl } from "../src/lib/db";
import { seedVersions } from "../src/lib/db/schema";
import { siteUrl } from "../src/lib/site-url";
import { createObjectStorage, ensureMediaBucket } from "../src/lib/storage/s3";

const migrationsFolder = fileURLToPath(new URL("../drizzle/", import.meta.url));
const seeds = [{ version: 1, file: "0001_starter_site.sql" }];

async function applySeeds(db: ReturnType<typeof createDb>) {
  for (const seed of seeds) {
    await db.transaction(async (tx) => {
      const marker = await tx.insert(seedVersions).values({ version: seed.version }).onConflictDoNothing().returning();
      if (marker.length === 0) return;

      const statement = await readFile(resolve(migrationsFolder, "seed", seed.file), "utf8");
      await tx.execute(sql.raw(statement));
    });
  }
}

function errorLabel(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  const code = "code" in error ? error.code : error.name;
  return typeof code === "string" && /^[A-Za-z0-9_]{1,50}$/.test(code) ? code : "unknown error";
}

export async function initializeDeployment(): Promise<void> {
  getBetterAuthConfig();
  siteUrl();
  const databaseUrl = getDatabaseUrl();
  const storage = createObjectStorage();
  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 10_000 });
  let stage = "connecting to PostgreSQL";
  let connectionError: Error | undefined;
  client.on("error", (error: Error) => { connectionError = error; });

  try {
    await client.connect();
    stage = "acquiring the initialization lock";
    // The lock lives on this dedicated connection until it closes. The
    // migration and seed use the same session and cannot reconnect silently.
    await client.query("SELECT pg_advisory_lock(1827340651, 1)");
    const db = createDb(client);

    stage = "applying database migrations";
    await migrate(db, { migrationsFolder });

    stage = "applying starter data";
    await applySeeds(db);

    stage = "bootstrapping the administrator";
    await initializeAdmin(db);

    stage = "ensuring the media bucket";
    await ensureMediaBucket(storage);
    if (connectionError) {
      stage = "checking the initialization lock connection";
      throw connectionError;
    }
  } catch (error) {
    const message = error instanceof BootstrapConfigurationError
      ? `Deployment initialization failed while ${stage}. ${error.message}`
      : `Deployment initialization failed while ${stage} (${errorLabel(error)}).`;
    throw new Error(message, { cause: error });
  } finally {
    storage.client.destroy();
    await client.end();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadEnvConfig(process.cwd(), process.env.NODE_ENV === "development");
  void initializeDeployment().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Deployment initialization failed.");
    process.exitCode = 1;
  });
}
