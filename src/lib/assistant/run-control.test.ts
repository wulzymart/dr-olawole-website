import { afterEach, expect, it, vi } from "vitest";
import { postStop, RunControl } from "./run-control";

afterEach(() => vi.unstubAllGlobals());

it("remembers a stop pressed before the run id arrives", () => {
  const control = new RunControl();
  expect(control.requestStop()).toBeNull();
  expect(control.attach("r1")).toBe("r1");
  // The intent is consumed once, and a later run starts clean.
  expect(control.attach("r2")).toBeNull();
});

it("stops a run whose id is already known", () => {
  const control = new RunControl();
  expect(control.attach("r1")).toBeNull();
  expect(control.requestStop()).toBe("r1");
  control.reset();
  expect(control.requestStop()).toBeNull();
});

it("posts a stop that can outlive the page", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);

  await postStop("r/1", true);
  expect(fetchMock).toHaveBeenCalledWith("/api/assistant/runs/r%2F1/stop", {
    method: "POST",
    keepalive: true,
  });

  await postStop("r1");
  expect(fetchMock).toHaveBeenLastCalledWith("/api/assistant/runs/r1/stop", { method: "POST" });
});
