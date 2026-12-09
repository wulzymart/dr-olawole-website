import "server-only";
import { inArray } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { appConfig } from "@/lib/db/schema";

/** The app_config key the last completed sync pass is stored under. */
export const SYNC_LAST_RUN_KEY = "social_sync_last_run";

/** The app_config key the last inbox run is stored under. */
export const INBOX_LAST_RUN_KEY = "social_sync_inbox_last_run";

/** The stored values for the requested app_config keys, keyed by name. */
export async function readConfigValues(keys: string[]): Promise<Map<string, string>> {
  if (keys.length === 0) return new Map();
  const rows = await getDb()
    .select({ key: appConfig.key, value: appConfig.value })
    .from(appConfig)
    .where(inArray(appConfig.key, keys));
  return new Map(rows.map((row) => [row.key, row.value]));
}

/** Stores one app_config value, replacing any earlier one. */
export async function writeConfigValue(key: string, value: string): Promise<void> {
  await getDb().insert(appConfig)
    .values({ key, value })
    .onConflictDoUpdate({ target: appConfig.key, set: { value } });
}

/** Records when the sync last completed, for the status strip. */
export async function recordSyncRun(at: string): Promise<void> {
  await writeConfigValue(SYNC_LAST_RUN_KEY, at);
}

/** Records when the inbox last ran, so the cadence spaces the next read. */
export async function recordInboxRun(at: string): Promise<void> {
  await writeConfigValue(INBOX_LAST_RUN_KEY, at);
}
