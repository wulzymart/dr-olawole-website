import "server-only";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type Client } from "pg";
import * as schema from "./schema";

export function getDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required.");
  return url;
}

export function createDb(client: Client | Pool) {
  return drizzle(client, { schema });
}

let database: ReturnType<typeof createDb> | undefined;

export function getDb() {
  database ??= createDb(new Pool({
    connectionString: getDatabaseUrl(),
    connectionTimeoutMillis: 10_000,
  }));
  return database;
}
