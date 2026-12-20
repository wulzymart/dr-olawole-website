import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveSecrets } from "../actions";
import { saveComposioKey } from "./actions";
import { decrypt } from "@/lib/crypto";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ requireAdmin: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const db = vi.hoisted(() => {
  const onConflictDoUpdate = vi.fn();
  const values = vi.fn((_record: { ciphertext: string }) => ({ onConflictDoUpdate }));
  return { insert: vi.fn(() => ({ values })), values, onConflictDoUpdate };
});
vi.mock("@/lib/db", () => ({
  getDb: () => ({ ...db, transaction: async (fn: (tx: typeof db) => unknown) => fn(db) }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("COMPOSIO_BASE_URL", undefined);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: [] })));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe.each([
  ["Composio settings", () => saveComposioKey("test-composio-key")],
  ["integration settings", () => saveSecrets({ composio_api_key: "test-composio-key" })],
] as const)("%s encryption", (_name, save) => {
  it("reports a missing runtime key", async () => {
    vi.stubEnv("SETTINGS_ENCRYPTION_KEY", undefined);
    expect(await save()).toEqual({ ok: false, error: expect.stringMatching(/SETTINGS_ENCRYPTION_KEY.*missing/) });
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("reports an invalid runtime key distinctly", async () => {
    vi.stubEnv("SETTINGS_ENCRYPTION_KEY", Buffer.alloc(16).toString("base64"));
    expect(await save()).toEqual({ ok: false, error: expect.stringMatching(/SETTINGS_ENCRYPTION_KEY.*32 bytes.*16/) });
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("encrypts and saves when the runtime key decodes to 32 bytes", async () => {
    vi.stubEnv("SETTINGS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    expect(await save()).toMatchObject({ ok: true });
    expect(db.values).toHaveBeenCalledWith(expect.objectContaining({ key: "composio_api_key" }));
    const [record] = db.values.mock.calls[0];
    expect(decrypt(record.ciphertext)).toBe("test-composio-key");
  });

  it("checks the candidate project key against Composio before saving it", async () => {
    vi.stubEnv("SETTINGS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    const request = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ items: [] }));
    vi.stubGlobal("fetch", request);
    expect(await save()).toMatchObject({ ok: true });
    expect(request).toHaveBeenCalledTimes(1);
    const [url, init] = request.mock.calls[0];
    expect(url).toBe("https://backend.composio.dev/api/v3.1/auth_configs?limit=1");
    expect(new Headers(init.headers).get("x-api-key")).toBe("test-composio-key");
    expect(request.mock.invocationCallOrder[0]).toBeLessThan(db.insert.mock.invocationCallOrder[0]);
  });

  it("preserves the existing key when Composio rejects a replacement", async () => {
    vi.stubEnv("SETTINGS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { message: "Invalid API key" } }, { status: 401 })));
    expect(await save()).toEqual({ ok: false, error: expect.stringMatching(/project API key/i) });
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("preserves the existing key when Composio denies access to auth configs", async () => {
    vi.stubEnv("SETTINGS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 403 })));
    expect(await save()).toEqual({ ok: false, error: expect.stringMatching(/permissions and IP restrictions/) });
    expect(db.insert).not.toHaveBeenCalled();
  });
});
