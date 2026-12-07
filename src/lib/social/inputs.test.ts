import { expect, it } from "vitest";
import { postInput, postPatchInput, resolveTargetAccounts } from "./inputs";

const base = { title: "", body: "Hello", targets: [{ platform: "x" as const, kind: "post" as const }] };

it("parses a minimal post", () => {
  expect(postInput.parse(base).targets).toHaveLength(1);
});

it("rejects a post with no targets", () => {
  expect(() => postInput.parse({ ...base, targets: [] })).toThrow();
});

it("patches only the fields that were sent", () => {
  expect(postPatchInput.parse({ title: "T" })).toEqual({ title: "T" });
  expect(postPatchInput.parse({ targets: [{ platform: "x", kind: "post" }] }).targets?.[0])
    .toEqual({ platform: "x", kind: "post", content: "", mediaIds: [], options: {} });
});

it("fills the only account for a platform", () => {
  expect(resolveTargetAccounts([{ platform: "x", kind: "post" }], [{ id: "a1", platform: "x" }])[0].accountId).toBe("a1");
});

it("requires an account when a platform has several", () => {
  expect(() => resolveTargetAccounts([{ platform: "x", kind: "post" }],
    [{ id: "a1", platform: "x" }, { id: "a2", platform: "x" }])).toThrow("Choose an account for X.");
});

it("rejects an account that is not on the target platform", () => {
  expect(() => resolveTargetAccounts([{ platform: "x", kind: "post", accountId: "a1" }],
    [{ id: "a1", platform: "linkedin" }])).toThrow("The chosen account is not on X.");
});
