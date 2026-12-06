import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import {
  DeleteObjectCommand,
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

async function verifyEditorialMedia() {
  const { getBootstrapAdmin } = await import("../src/lib/auth-bootstrap");
  const { completeUpload, deliverEditorialMedia, initiateUpload, listEditorialMedia, receiveUpload, uploadMetadata } = await import("../src/lib/media/storage");
  const { createObjectStorage } = await import("../src/lib/storage/s3");
  const { bucket, client } = createObjectStorage();
  const pool = getDb().$client;

  try {
    const admin = await getBootstrapAdmin();
    assert.ok(admin);
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWMwWfQfK2IYWhIAnat1QZZT5pcAAAAASUVORK5CYII=", "base64");
    const id = await initiateUpload(admin.userId, { name: "clinic.png", alt: "Blue clinic logo", size: png.length, type: "image/png" });
    const url = `http://localhost/media/${id}`;
    const body = (bytes: Buffer) => new Request(url, { method: "PUT", headers: { "Content-Type": "image/png" }, body: new Uint8Array(bytes) });
    const search = () => listEditorialMedia("clinic", "image", 1);
    const read = (init?: RequestInit) => deliverEditorialMedia(id, new Request(url, init));

    await client.send(new PutObjectCommand({ Bucket: bucket, Key: `private/${id}`, Body: png, ContentType: "image/png" }));
    await assert.rejects(completeUpload(id, admin.userId), { status: 409 });
    await assert.rejects(receiveUpload(id, crypto.randomUUID(), body(png)), { status: 404 });
    await assert.rejects(receiveUpload(id, admin.userId, body(png.subarray(0, 8))), { status: 422 });
    await assert.rejects(receiveUpload(id, admin.userId, body(Buffer.alloc(png.length))), { status: 422 });
    assert.deepEqual((await search()).items, []);
    assert.equal((await read()).status, 404);

    for (const [name, type, bytes] of [
      ["fake-jpeg", "image/jpeg", Buffer.from("ffd8ffe00000000b3c683e00ffd9", "hex")],
      ["truncated-png", "image/png", png.subarray(0, 33)],
      ["fake-gif", "image/gif", Buffer.from("47494638396101000100000000003b", "hex")],
      ["fake-webp", "image/webp", Buffer.from("524946460c000000574542505650382000000000", "hex")],
      ["fake-avif", "image/avif", Buffer.from("0000001c667479706176696600000000617669666d6966316d696166", "hex")],
      ["fake-mp4", "video/mp4", Buffer.from("000000186674797069736f6d0000020069736f6d69736f32", "hex")],
      ["fake-mp4-boxes", "video/mp4", Buffer.from("000000186674797069736f6d0000020069736f6d69736f32000000096d6f6f7600000000096d64617400", "hex")],
      ["fake-webm", "video/webm", Buffer.from("1a45dfa3874282847765626d", "hex")],
      ["fake-webm-segment", "video/webm", Buffer.from("1a45dfa3874282847765626d185380678a1654ae6b801f43b67580", "hex")],
    ] as const) {
      const invalidId = await initiateUpload(admin.userId, { name, type, size: bytes.length, alt: "" });
      const request = new Request(url, { method: "PUT", headers: { "Content-Type": type }, body: new Uint8Array(bytes) });
      await assert.rejects(receiveUpload(invalidId, admin.userId, request), { status: 422 }, name);
      await assert.rejects(completeUpload(invalidId, admin.userId), { status: 409 }, name);
      assert.deepEqual((await listEditorialMedia(name, undefined, 1)).items, [], name);
    }

    const metadata = (type: string, size: number) => uploadMetadata.safeParse({ type, size, name: "upload" }).success;
    assert.equal(metadata("image/jpeg", 50_000_000), true);
    assert.equal(metadata("image/jpeg", 50_000_001), false);
    assert.equal(metadata("video/mp4", 52_428_800), true);
    assert.equal(metadata("video/mp4", 52_428_801), false);

    await receiveUpload(id, admin.userId, body(png));
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: `editorial/${id}` }));
    await assert.rejects(completeUpload(id, admin.userId), { status: 409 });
    await receiveUpload(id, admin.userId, body(png));
    const completed = await Promise.all([completeUpload(id, admin.userId), completeUpload(id, admin.userId)]);
    assert.deepEqual(completed[0], completed[1]);
    assert.equal(completed[0].url, `/media/${id}`);
    assert.equal((await search()).items.length, 1);
    assert.equal((await listEditorialMedia("clinic", "video", 1)).items.length, 0);
    await assert.rejects(receiveUpload(id, admin.userId, body(png)), { status: 409 });

    const response = await read({ headers: { Range: "bytes=4-19" } });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get("Content-Range"), `bytes 4-19/${png.length}`);
    assert.equal(response.headers.get("Content-Type"), "image/png");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png.subarray(4, 20));
  } finally {
    client.destroy();
    await pool.end();
  }
}

async function verifyStartupConfiguration(env: NodeJS.ProcessEnv) {
  const invalidAuthSettings = [
    [{ BETTER_AUTH_SECRET: "short-private-secret" }, /BETTER_AUTH_SECRET.*at least 32 characters/],
    [{ BETTER_AUTH_SECRET: "better-auth-secret-12345678901234567890" }, /BETTER_AUTH_SECRET.*built-in development secret/],
    [{ BETTER_AUTH_URL: "" }, /BETTER_AUTH_URL.*HTTP\(S\) origin/],
    [{ BETTER_AUTH_URL: "file:///private-location" }, /BETTER_AUTH_URL.*HTTP\(S\) origin/],
    [{ BETTER_AUTH_URL: "https://user:private-password@site.example/" }, /BETTER_AUTH_URL.*HTTP\(S\) origin/],
    [{ BETTER_AUTH_URL: "https://site.example/private-path/.." }, /BETTER_AUTH_URL.*HTTP\(S\) origin/],
    [{ BETTER_AUTH_URL: "https://site.example/?" }, /BETTER_AUTH_URL.*HTTP\(S\) origin/],
    [{ BETTER_AUTH_URL: "https://site.example/#" }, /BETTER_AUTH_URL.*HTTP\(S\) origin/],
  ] as const;
  const rejectStartup = (overrides: Partial<NodeJS.ProcessEnv>, message: RegExp) => assert.rejects(
    run("npm", ["start", "--", "--port", "0"], { env: { ...env, ...overrides }, timeout: 10_000 }),
    (error: unknown) => {
      if (!(error instanceof Error) || !("stderr" in error) || !("stdout" in error) || !("code" in error)) return false;
      assert.equal(error.code, 1);
      assert.match(String(error.stderr), message);
      const output = `${error.stdout}\n${error.stderr}`;
      assert.doesNotMatch(output, /private-|integration-password|integration-secret/);
      if (overrides.BETTER_AUTH_SECRET) {
        assert.ok(!output.includes(overrides.BETTER_AUTH_SECRET), "Startup logs omit the configured secret");
      }
      assert.doesNotMatch(String(error.stdout), /Starting|Ready in/);
      return true;
    },
  );
  for (const [overrides, message] of invalidAuthSettings) {
    // Auth validation must run before a database or object storage connection.
    await rejectStartup({ ...overrides, DATABASE_URL: "postgresql://private-password@127.0.0.1:1/private-db" }, message);
  }
  await rejectStartup({ SITE_URL: "https://site.example/private-path" }, /SITE_URL.*HTTP\(S\) origin/);
  await rejectStartup({ USEREMAIL: "private-email@example.com" }, /USEREMAIL.*bootstrapped administrator/);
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
      SITE_URL: "",
      BETTER_AUTH_SECRET: "disposable-integration-better-auth-secret",
      BETTER_AUTH_URL: "http://localhost:3000",
      USEREMAIL: "integration-admin@example.com",
      PASSWORD: "disposable-integration-password",
    };
    await Promise.all([initialize(env), initialize(env)]);
    await verifyStartupConfiguration(env);
    const { stderr } = await run(process.execPath, [
      "--conditions=react-server", "--import", "tsx", "scripts/initialize.integration.ts", "--verify-idle-pool",
    ], { env, timeout: 15_000 });
    assert.match(stderr, /idle connection.*57P01/);
    assert.doesNotMatch(stderr, /integration-password|terminating connection/);
    await run(process.execPath, [
      "--conditions=react-server", "--import", "tsx", "scripts/initialize.integration.ts", "--verify-editorial-media",
    ], { env, timeout: 15_000 });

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
    console.log("Deployment integration passed (concurrent startup, startup validation, seed edits, interrupted startup, idle connection recovery, editorial media, storage and database persistence).");
  } finally {
    try {
      await compose("down", "--volumes");
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
}

const checks = {
  "--verify-idle-pool": verifyIdlePoolRecovery,
  "--verify-editorial-media": verifyEditorialMedia,
};
const check = checks[process.argv[2] as keyof typeof checks] ?? main;
void check().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
