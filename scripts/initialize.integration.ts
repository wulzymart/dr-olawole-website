import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import {
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { getDatabaseUrl, getDb } from "../src/lib/db";

const run = promisify(execFile);
const storageCredentials = { accessKeyId: "integration-access", secretAccessKey: "integration-secret-for-rustfs" };
const bucket = "integration-media";

function initialize(env: NodeJS.ProcessEnv) {
  return run(process.execPath, ["--conditions=react-server", "--import", "tsx", "scripts/initialize.ts"], { env, timeout: 30_000 });
}

async function interruptSeed(databaseUrl: string, env: NodeJS.ProcessEnv) {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  let child: ChildProcess | undefined;
  try {
    await migrate(drizzle(client), { migrationsFolder: "drizzle" });
    // Stop the seed inside a transaction, after earlier seed statements wrote rows.
    await client.query(`
      CREATE FUNCTION pause_seed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_sleep(60);
        RETURN NEW;
      END
      $$;
      CREATE TRIGGER pause_seed BEFORE INSERT ON availability_rules
      FOR EACH STATEMENT EXECUTE FUNCTION pause_seed();
    `);

    child = spawn(process.execPath, ["--conditions=react-server", "--import", "tsx", "scripts/initialize.ts"], {
      env: { ...env, DATABASE_URL: databaseUrl },
      stdio: "inherit",
    });
    const completion = new Promise<number | null>((resolve, reject) => {
      child?.once("exit", resolve);
      child?.once("error", reject);
    });

    let backendPid: number | undefined;
    for (let attempt = 0; attempt < 100 && child.exitCode === null; attempt++) {
      const { rows } = await client.query<{ pid: number }>(`
        SELECT pid FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event = 'PgSleep'
      `);
      backendPid = rows[0]?.pid;
      if (backendPid) break;
      await sleep(100);
    }
    assert.ok(backendPid, "Initial seed reached the pause inside the real PostgreSQL transaction");
    child.kill("SIGKILL");
    assert.equal(await completion, null, "The initializer was terminated by a signal");
    // End the sleeping backend so PostgreSQL observes the lost connection immediately.
    const termination = await client.query("SELECT pg_terminate_backend($1, 5000)", [backendPid]);
    assert.equal(termination.rows[0].pg_terminate_backend, true);

    for (const table of ["site_settings", "private_settings", "services", "availability_rules", "seed_versions"]) {
      const result = await client.query(`SELECT count(*)::int AS count FROM ${table}`);
      assert.equal(result.rows[0].count, 0, `${table} rolled back when startup was interrupted`);
    }

    await client.query("DROP TRIGGER pause_seed ON availability_rules");
    await initialize({ ...env, DATABASE_URL: databaseUrl });
    const result = await client.query("SELECT count(*)::int AS count FROM availability_rules");
    assert.equal(result.rows[0].count, 7);
    const marker = await client.query("SELECT count(*)::int AS count FROM seed_versions");
    assert.equal(marker.rows[0].count, 1);
  } finally {
    if (child?.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await client.end();
  }
}

async function verifyIdlePoolRecovery() {
  const db = getDb();
  const pool = db.$client;
  assert.ok(pool instanceof Pool);
  const observer = new Client({ connectionString: getDatabaseUrl() });
  await observer.connect();
  try {
    const first = await db.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
    assert.equal(pool.idleCount, 1);
    const removed = new Promise<void>((resolve) => pool.once("remove", () => resolve()));

    const result = await observer.query("SELECT pg_terminate_backend($1, 5000) AS terminated", [first.rows[0].pid]);
    assert.equal(result.rows[0].terminated, true);
    await removed;

    const second = await db.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
    assert.notEqual(second.rows[0].pid, first.rows[0].pid);
  } finally {
    await pool.end();
    await observer.end();
  }
}

async function main() {
  const temp = await mkdtemp(join(tmpdir(), "olawole-integration-"));
  const envFile = join(temp, "compose.env");
  const project = `olawole-integration-${temp.split("-").at(-1)?.toLowerCase()}`;
  const compose = (...args: string[]) => run("docker", [
    "compose", "--project-name", project, "--env-file", envFile, "--file", "compose.yaml", ...args,
  ], { env: { ...process.env,
    POSTGRES_PASSWORD: "integration-password",
    POSTGRES_USER: "integration",
    POSTGRES_DB: "integration",
    POSTGRES_BIND_HOST: "127.0.0.1",
    POSTGRES_PORT: "0",
    S3_BIND_HOST: "127.0.0.1",
    S3_PORT: "0",
    S3_ACCESS_KEY_ID: storageCredentials.accessKeyId,
    S3_SECRET_ACCESS_KEY: storageCredentials.secretAccessKey,
  }, timeout: 120_000 });
  const port = async (service: string, internalPort: number) => {
    const { stdout } = await compose("port", service, String(internalPort));
    return stdout.trim().split(":").at(-1);
  };

  await writeFile(envFile, "");
  try {
    await compose("config", "--quiet");
    await compose("up", "-d", "--wait", "--wait-timeout", "45");
    const databaseUrl = `postgresql://integration:integration-password@127.0.0.1:${await port("postgres", 5432)}/integration`;
    const endpoint = `http://127.0.0.1:${await port("rustfs", 9000)}`;
    const env = {
      ...process.env,
      DATABASE_URL: databaseUrl,
      S3_ENDPOINT: endpoint,
      S3_REGION: "us-east-1",
      S3_BUCKET: bucket,
      S3_ACCESS_KEY_ID: storageCredentials.accessKeyId,
      S3_SECRET_ACCESS_KEY: storageCredentials.secretAccessKey,
      S3_FORCE_PATH_STYLE: "true",
      BETTER_AUTH_SECRET: "disposable-integration-better-auth-secret",
      BETTER_AUTH_URL: "http://localhost:3000",
      USEREMAIL: "integration-admin@example.com",
      PASSWORD: "disposable-integration-password",
    };
    await Promise.all([initialize(env), initialize(env)]);
    const { stderr } = await run(process.execPath, [
      "--conditions=react-server", "--import", "tsx", "scripts/initialize.integration.ts", "--verify-idle-pool",
    ], { env, timeout: 15_000 });
    assert.match(stderr, /idle connection.*57P01/);
    assert.doesNotMatch(stderr, /integration-password|terminating connection/);

    const client = new Client({ connectionString: databaseUrl });
    await client.connect();
    const storage = new S3Client({
      endpoint, region: env.S3_REGION, forcePathStyle: true, credentials: storageCredentials,
    });

    try {
      const seeded = await client.query(`
        SELECT (SELECT count(*)::int FROM seed_versions) AS versions,
          (SELECT count(*)::int FROM services) AS services,
          (SELECT count(*)::int FROM availability_rules) AS hours,
          (SELECT doctor_name FROM site_settings WHERE id = 1) AS doctor
      `);
      assert.deepEqual(seeded.rows, [{ versions: 1, services: 3, hours: 7, doctor: "Dr Olawole Olawale Martins" }]);
      await client.query("UPDATE services SET name = 'Edited service' WHERE slug = 'quick-consult'");
      await client.query("DELETE FROM availability_rules WHERE weekday = 3");
      await initialize(env);

      const edited = await client.query("SELECT name FROM services WHERE slug = 'quick-consult'");
      assert.equal(edited.rows[0].name, "Edited service");
      const deleted = await client.query("SELECT * FROM availability_rules WHERE weekday = 3");
      assert.equal(deleted.rowCount, 0);

      await assert.rejects(
        run("npm", ["start"], { env: { ...env, S3_BUCKET: "" }, timeout: 10_000 }),
        { code: 1, stderr: "S3_BUCKET is required.\n" },
      );

      await storage.send(new HeadBucketCommand({ Bucket: bucket }));
      await storage.send(new PutObjectCommand({ Bucket: bucket, Key: "persistence.txt", Body: "persisted object" }));

      await client.query("CREATE DATABASE interrupted_seed TEMPLATE template0");
      const interruptedUrl = databaseUrl.replace(/\/integration$/, "/interrupted_seed");
      await interruptSeed(interruptedUrl, env);

      // Separate databases hold separate initialization locks even when they share storage.
      const secondBucket = "integration-shared-storage";
      await Promise.all([
        initialize({ ...env, S3_BUCKET: secondBucket }),
        initialize({ ...env, DATABASE_URL: interruptedUrl, S3_BUCKET: secondBucket }),
      ]);
      await storage.send(new HeadBucketCommand({ Bucket: secondBucket }));
    } finally {
      await client.end();
      storage.destroy();
    }

    // Recreate the containers with the same volumes so the check can't pass using their writable layers.
    await compose("up", "-d", "--force-recreate", "--wait", "--wait-timeout", "45");
    const restartedUrl = databaseUrl.replace(/:\d+\/integration$/, `:${await port("postgres", 5432)}/integration`);
    const restartedDb = new Client({ connectionString: restartedUrl });
    const restartedStorage = new S3Client({
      endpoint: `http://127.0.0.1:${await port("rustfs", 9000)}`,
      region: env.S3_REGION, forcePathStyle: true, credentials: storageCredentials,
    });
    await restartedDb.connect();
    try {
      const service = await restartedDb.query("SELECT name FROM services WHERE slug = 'quick-consult'");
      assert.equal(service.rows[0].name, "Edited service");
      const object = await restartedStorage.send(new GetObjectCommand({ Bucket: bucket, Key: "persistence.txt" }));
      assert.equal(await object.Body?.transformToString(), "persisted object");
    } finally {
      await restartedDb.end();
      restartedStorage.destroy();
    }
    console.log("Deployment integration passed (concurrent startup, seed edits, interrupted startup, idle connection recovery, storage and database persistence).");
  } finally {
    try {
      await compose("down", "--volumes");
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
}

const check = process.argv.includes("--verify-idle-pool") ? verifyIdlePoolRecovery : main;
void check().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
