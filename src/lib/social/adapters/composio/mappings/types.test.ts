import { expect, it } from "vitest";
import { outputId } from "./types";

it("reads the id through up to three data envelopes", () => {
  expect(outputId({ id: "a" })).toBe("a");
  expect(outputId({ data: { id: "b" } })).toBe("b");
  expect(outputId({ data: { data: { id: "c" } } })).toBe("c");
});

it("throws when no id is present", () => {
  expect(() => outputId({ data: { data: { data: {} } } })).toThrow("Composio did not return an id for this step.");
});
