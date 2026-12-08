import { expect, it, vi } from "vitest";
import { createConversation, memoryKey, titleFrom } from "./conversations";

vi.mock("server-only", () => ({}));

it("builds a stable memory key and a title", () => {
  expect(memoryKey("abc")).toBe("studio:assistant:abc");
  expect(titleFrom("  Plan my week\nwith sleep posts  ")).toBe("Plan my week with sleep posts");
  expect(titleFrom("")).toBe("New conversation");
});

it("creates a Hermes session and stores the mapping", async () => {
  let inserted: Record<string, unknown> | undefined;
  const result = await createConversation({
    newId: () => "c1",
    createSession: async (title) => { expect(title).toBe("New conversation"); return { id: "hs1" }; },
    insert: async (row) => { inserted = row; return { id: "c1" }; },
  });
  expect(result).toEqual({ id: "c1", hermesSessionId: "hs1" });
  expect(inserted).toMatchObject({ hermes_session_id: "hs1", hermes_session_key: "studio:assistant:c1" });
});
