import "server-only";
import { getDb } from "@/lib/db";
import { appConfig } from "@/lib/db/schema";

/** The app_config key the last completed sync pass is stored under. */
export const SYNC_LAST_RUN_KEY = "social_sync_last_run";

/** Records when the sync last completed, for the status strip. */
export async function recordSyncRun(at: string): Promise<void> {
  await getDb().insert(appConfig)
    .values({ key: SYNC_LAST_RUN_KEY, value: at })
    .onConflictDoUpdate({ target: appConfig.key, set: { value: at } });
}
