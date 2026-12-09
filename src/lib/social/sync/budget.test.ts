import { expect, it } from "vitest";
import { providerBudget } from "./budget";

it("reserves the last fifth of the quota for publishing", () => {
  expect(providerBudget(0)).toBe("ok");
  expect(providerBudget(7999)).toBe("ok");
  expect(providerBudget(8000)).toBe("warn");
  expect(providerBudget(9500)).toBe("stop-sync");
});

it("honours a smaller quota", () => {
  expect(providerBudget(79, 100)).toBe("ok");
  expect(providerBudget(80, 100)).toBe("warn");
  expect(providerBudget(95, 100)).toBe("stop-sync");
});
