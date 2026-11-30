import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAdminClient } from "./supabase/admin";

vi.mock("server-only", () => ({}));
vi.mock("./supabase/admin", () => ({ createAdminClient: vi.fn() }));

type QueryResult = {
  data: unknown;
  error: { message: string; code?: string } | null;
};

function query(result: QueryResult = { data: null, error: null }) {
  const q: {
    select: ReturnType<typeof vi.fn>;
    eq: ReturnType<typeof vi.fn>;
    upsert: ReturnType<typeof vi.fn>;
    limit: ReturnType<typeof vi.fn>;
    maybeSingle: ReturnType<typeof vi.fn>;
    then: ReturnType<typeof vi.fn>;
  } = {
    select: vi.fn(),
    eq: vi.fn(),
    upsert: vi.fn(),
    limit: vi.fn(),
    maybeSingle: vi.fn(),
    then: vi.fn(),
  };
  for (const name of ["select", "eq", "upsert", "limit"] as const) q[name].mockReturnValue(q);
  q.maybeSingle.mockResolvedValue(result);
  q.then.mockImplementation((resolve: (value: QueryResult) => unknown, reject?: (reason: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject),
  );
  return q;
}

function mockDb(
  configQueries: ReturnType<typeof query>[],
  adminQueries: ReturnType<typeof query>[],
  overrides: Record<string, ReturnType<typeof vi.fn>> = {},
) {
  const admin = {
    getUserById: vi.fn(),
    listUsers: vi.fn(),
    createUser: vi.fn(),
    updateUserById: vi.fn(),
    ...overrides,
  };
  const config = [...configQueries];
  const admins = [...adminQueries];
  const from = vi.fn((table: string) => (table === "app_config" ? config.shift() : admins.shift()));
  vi.mocked(createAdminClient).mockReturnValue({ from, auth: { admin } } as unknown as ReturnType<typeof createAdminClient>);
  return { admin, from };
}

const adminId = "11111111-1111-4111-8111-111111111111";
const otherId = "22222222-2222-4222-8222-222222222222";
const email = "admin@example.com";
const password = "correct horse battery staple";

function user(id = adminId, address = email, confirmed = true) {
  return { id, email: address, email_confirmed_at: confirmed ? "2026-11-30T00:00:00Z" : null };
}

async function loadBootstrap() {
  vi.resetModules();
  return import("./auth-bootstrap");
}

describe("administrator bootstrap", () => {
  beforeEach(() => {
    vi.mocked(createAdminClient).mockReset();
    vi.stubEnv("USEREMAIL", email);
    vi.stubEnv("PASSWORD", password);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("creates a confirmed administrator and records the bootstrap marker", async () => {
    const markerRead = query();
    const adminEmailWrite = query();
    const markerWrite = query();
    const adminList = query({ data: [], error: null });
    const adminWrite = query();
    const created = user();
    const { admin } = mockDb(
      [markerRead, adminEmailWrite, markerWrite],
      [adminList, adminWrite],
      {
        listUsers: vi.fn().mockResolvedValue({ data: { users: [] }, error: null }),
        createUser: vi.fn().mockResolvedValue({ data: { user: created }, error: null }),
      },
    );
    const { ensureDefaultAdmin } = await loadBootstrap();

    await expect(ensureDefaultAdmin()).resolves.toEqual({ ok: true, userId: adminId, email });

    expect(admin.listUsers).toHaveBeenCalledWith({ page: 1, perPage: 1000 });
    expect(admin.createUser).toHaveBeenCalledWith({ email, password, email_confirm: true });
    expect(admin.updateUserById).not.toHaveBeenCalled();
    expect(adminEmailWrite.upsert).toHaveBeenCalledWith(
      { key: "admin_email", value: email },
      { onConflict: "key" },
    );
    expect(adminWrite.upsert).toHaveBeenCalledWith({ user_id: adminId }, { onConflict: "user_id" });
    expect(markerWrite.upsert).toHaveBeenCalledWith(
      { key: "bootstrap_admin_user_id", value: adminId },
      { onConflict: "key" },
    );
  });

  it("initializes an existing magic-link user's password once", async () => {
    const existing = user(adminId, email, false);
    const updated = user();
    const { admin } = mockDb(
      [query(), query(), query()],
      [query({ data: [{ user_id: adminId }], error: null }), query()],
      {
        listUsers: vi.fn().mockResolvedValue({ data: { users: [existing] }, error: null }),
        updateUserById: vi.fn().mockResolvedValue({ data: { user: updated }, error: null }),
      },
    );
    const { ensureDefaultAdmin } = await loadBootstrap();

    await expect(ensureDefaultAdmin()).resolves.toEqual({ ok: true, userId: adminId, email });

    expect(admin.createUser).not.toHaveBeenCalled();
    expect(admin.updateUserById).toHaveBeenCalledWith(adminId, { password, email_confirm: true });
  });

  it("loads a recorded user without applying the environment password", async () => {
    vi.stubEnv("PASSWORD", "a different later password");
    const { admin } = mockDb(
      [query({ data: { value: adminId }, error: null })],
      [query()],
      { getUserById: vi.fn().mockResolvedValue({ data: { user: user() }, error: null }) },
    );
    const { ensureDefaultAdmin } = await loadBootstrap();

    await expect(ensureDefaultAdmin()).resolves.toEqual({ ok: true, userId: adminId, email });

    expect(admin.getUserById).toHaveBeenCalledWith(adminId);
    expect(admin.listUsers).not.toHaveBeenCalled();
    expect(admin.createUser).not.toHaveBeenCalled();
    expect(admin.updateUserById).not.toHaveBeenCalled();
  });

  it("supports a recorded account after bootstrap environment values are removed", async () => {
    vi.stubEnv("USEREMAIL", "");
    vi.stubEnv("PASSWORD", "");
    const { admin } = mockDb(
      [query({ data: { value: adminId }, error: null })],
      [query()],
      { getUserById: vi.fn().mockResolvedValue({ data: { user: user() }, error: null }) },
    );
    const { ensureDefaultAdmin } = await loadBootstrap();

    await expect(ensureDefaultAdmin()).resolves.toEqual({ ok: true, userId: adminId, email });
    expect(admin.updateUserById).not.toHaveBeenCalled();
  });

  it("fails closed when USEREMAIL changes after initialization", async () => {
    vi.stubEnv("USEREMAIL", "new-admin@example.com");
    const { admin, from } = mockDb(
      [query({ data: { value: adminId }, error: null })],
      [],
      { getUserById: vi.fn().mockResolvedValue({ data: { user: user() }, error: null }) },
    );
    const { ensureDefaultAdmin } = await loadBootstrap();

    await expect(ensureDefaultAdmin()).resolves.toEqual({ ok: false, reason: "email-changed" });
    expect(admin.createUser).not.toHaveBeenCalled();
    expect(from).toHaveBeenCalledTimes(1);
  });

  it("does not create a second administrator when another admin already exists", async () => {
    const { admin, from } = mockDb(
      [query()],
      [query({ data: [{ user_id: otherId }], error: null })],
      { listUsers: vi.fn().mockResolvedValue({ data: { users: [] }, error: null }) },
    );
    const { ensureDefaultAdmin } = await loadBootstrap();

    await expect(ensureDefaultAdmin()).resolves.toEqual({ ok: false, reason: "conflicting-admin" });
    expect(admin.createUser).not.toHaveBeenCalled();
    expect(from).toHaveBeenCalledTimes(2);
  });

  it("returns missing-config when first-run values are absent", async () => {
    vi.stubEnv("USEREMAIL", "");
    vi.stubEnv("PASSWORD", "");
    const { admin } = mockDb([query()], []);
    const { ensureDefaultAdmin } = await loadBootstrap();

    await expect(ensureDefaultAdmin()).resolves.toEqual({ ok: false, reason: "missing-config" });
    expect(admin.createUser).not.toHaveBeenCalled();
  });

  it("rejects invalid first-run email and password values", async () => {
    vi.stubEnv("USEREMAIL", "not-an-email");
    vi.stubEnv("PASSWORD", "short");
    const { admin } = mockDb([query()], []);
    const { ensureDefaultAdmin } = await loadBootstrap();

    await expect(ensureDefaultAdmin()).resolves.toEqual({ ok: false, reason: "invalid-config" });
    expect(admin.createUser).not.toHaveBeenCalled();
  });

  it("reuses a user created by another instance during a creation race", async () => {
    const created = user();
    const listUsers = vi
      .fn()
      .mockResolvedValueOnce({ data: { users: [] }, error: null })
      .mockResolvedValueOnce({ data: { users: [created] }, error: null });
    const { admin } = mockDb(
      [query(), query(), query()],
      [query({ data: [], error: null }), query()],
      {
        listUsers,
        createUser: vi.fn().mockResolvedValue({
          data: { user: null },
          error: { message: "email address already registered", code: "email_exists" },
        }),
        updateUserById: vi.fn().mockResolvedValue({ data: { user: created }, error: null }),
      },
    );
    const { ensureDefaultAdmin } = await loadBootstrap();

    await expect(ensureDefaultAdmin()).resolves.toEqual({ ok: true, userId: adminId, email });
    expect(listUsers).toHaveBeenCalledTimes(2);
    expect(admin.updateUserById).toHaveBeenCalledWith(adminId, { password, email_confirm: true });
  });

  it("caches successful initialization and never reapplies the password", async () => {
    const { admin } = mockDb(
      [query({ data: { value: adminId }, error: null })],
      [query()],
      { getUserById: vi.fn().mockResolvedValue({ data: { user: user() }, error: null }) },
    );
    const { ensureDefaultAdmin } = await loadBootstrap();

    await expect(ensureDefaultAdmin()).resolves.toEqual({ ok: true, userId: adminId, email });
    await expect(ensureDefaultAdmin()).resolves.toEqual({ ok: true, userId: adminId, email });

    expect(admin.getUserById).toHaveBeenCalledOnce();
    expect(admin.updateUserById).not.toHaveBeenCalled();
  });

  it("returns database-error for a failed marker lookup", async () => {
    mockDb([query({ data: null, error: { message: "database unavailable" } })], []);
    const { ensureDefaultAdmin } = await loadBootstrap();

    await expect(ensureDefaultAdmin()).resolves.toEqual({ ok: false, reason: "database-error" });
  });
});
