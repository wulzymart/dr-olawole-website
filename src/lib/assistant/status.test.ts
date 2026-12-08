import { expect, it } from "vitest";
import { hermesStatusCopy } from "./status";

it("explains each gateway state", () => {
  expect(hermesStatusCopy("ok").label).toBe("Gateway connected");
  expect(hermesStatusCopy("unreachable").hint).toContain("hermes gateway");
  expect(hermesStatusCopy("unauthorized").hint).toContain("API key");
});
