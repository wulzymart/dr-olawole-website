import { beforeEach, expect, it, vi } from "vitest";
import { appendMessage, createConversation, ensureConversationSession, memoryKey, titleFrom } from "./conversations";
import { createHermesSession } from "./hermes";

vi.mock("server-only", () => ({}));

const db = vi.hoisted(() => ({ insert: vi.fn(), update: vi.fn(), select: vi.fn() }));
vi.mock("@/lib/db", () => ({ getDb: () => db }));
vi.mock("./hermes", () => ({ createHermesSession: vi.fn() }));

beforeEach(() => vi.resetAllMocks());

it("builds a stable memory key and a title", () => {
  expect(memoryKey("abc")).toBe("studio:assistant:abc");
  expect(titleFrom("  Plan my week\nwith sleep posts  ")).toBe("Plan my week with sleep posts");
  expect(titleFrom("")).toBe("New conversation");
});

it("creates a Hermes session and stores the mapping", async () => {
  let inserted: Record<string, unknown> | undefined;
  const result = await createConversation({
    newId: () => "c1",
    createSession: async (title, requestedId) => {
      expect(title).toBe("New conversation");
      expect(requestedId).toBe("studio-c1");
      return { id: "hs1" };
    },
    insert: async (row) => { inserted = row; return { id: "c1" }; },
  });
  expect(result).toEqual({ id: "c1", hermesSessionId: "hs1" });
  expect(inserted).toMatchObject({ hermes_session_id: "hs1", hermes_session_key: "studio:assistant:c1" });
});

it("keeps an existing Hermes session mapping", async () => {
  await expect(ensureConversationSession({ id: "c1", title: "Title", hermes_session_id: "hs1" })).resolves.toBe("hs1");
  expect(createHermesSession).not.toHaveBeenCalled();
  expect(db.update).not.toHaveBeenCalled();
});

it("repairs missing mappings using one deterministic session ID", async () => {
  const conversation = { id: "c1", title: "Title", hermes_session_id: null };
  vi.mocked(createHermesSession).mockResolvedValue({ id: "studio-c1" });
  const returning = vi.fn().mockResolvedValueOnce([{ hermes_session_id: "studio-c1" }]).mockResolvedValueOnce([]);
  const set = vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ returning }) });
  db.update.mockReturnValue({ set });
  db.select.mockReturnValue({ from: () => ({ where: () => ({ limit: async () => [{ hermes_session_id: "studio-c1" }] }) }) });
  await expect(Promise.all([ensureConversationSession(conversation), ensureConversationSession(conversation)]))
    .resolves.toEqual(["studio-c1", "studio-c1"]);
  expect(createHermesSession).toHaveBeenCalledWith("Title", "studio-c1");
  expect(set).toHaveBeenCalledWith({ hermes_session_id: "studio-c1" });
});

/** A fake DB for appendMessage; returns the patches written to the conversation. */
function stubMessageDb(title: string): Array<Record<string, unknown>> {
  const patches: Array<Record<string, unknown>> = [];
  db.insert.mockReturnValue({
    values: () => ({ returning: async () => [{ id: "m1" }] }),
  });
  db.select.mockReturnValue({
    from: () => ({
      where: () => ({ limit: async () => [{ title }] }),
    }),
  });
  db.update.mockReturnValue({
    set: (patch: Record<string, unknown>) => {
      patches.push(patch);
      return { where: async () => undefined };
    },
  });
  return patches;
}

it("titles a conversation from its first user message", async () => {
  const patches = stubMessageDb("New conversation");
  const saved = await appendMessage({ conversationId: "c1", role: "user", content: "Plan my week\nwith sleep posts" });
  expect(saved).toEqual({ id: "m1" });
  expect(patches[0].title).toBe("Plan my week with sleep posts");
  expect(patches[0].updated_at).toEqual(expect.any(String));
});

it("keeps a title that is no longer the default", async () => {
  const patches = stubMessageDb("A title the owner chose");
  await appendMessage({ conversationId: "c1", role: "user", content: "Another message" });
  expect(patches[0].title).toBeUndefined();
});

it("does not rename the conversation for an assistant message", async () => {
  const patches = stubMessageDb("New conversation");
  await appendMessage({ conversationId: "c1", role: "assistant", content: "Hello" });
  expect(db.select).not.toHaveBeenCalled();
  expect(patches[0].title).toBeUndefined();
});
