import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearAiSettings, loadAiModels, saveAiSettings } from "./ai-actions";

vi.mock("server-only", () => ({}));
const auth = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/auth", () => auth);
const secrets = vi.hoisted(() => ({ getSecret: vi.fn() }));
vi.mock("@/lib/secrets", () => secrets);
const catalogue = vi.hoisted(() => {
  class AiModelsError extends Error {}
  return { fetchProviderModels: vi.fn(), AiModelsError };
});
vi.mock("@/lib/editorial/models", () => catalogue);
const db = vi.hoisted(() => ({ insert: vi.fn(), delete: vi.fn() }));
vi.mock("@/lib/db", () => ({ getDb: () => db }));

beforeEach(() => {
  vi.resetAllMocks();
  auth.requireAdmin.mockResolvedValue(undefined);
  secrets.getSecret.mockResolvedValue("go-key");
  catalogue.fetchProviderModels.mockResolvedValue([
    { id: "gpt-6-luna", name: "GPT 6 Luna", protocol: "responses" },
  ]);
});

describe("loadAiModels", () => {
  it("rejects an unknown provider without touching secrets or the network", async () => {
    expect(await loadAiModels("nope")).toEqual({ ok: false, error: "Choose a provider." });
    expect(secrets.getSecret).not.toHaveBeenCalled();
    expect(catalogue.fetchProviderModels).not.toHaveBeenCalled();
  });

  it("uses the selected provider's saved key", async () => {
    expect(await loadAiModels("opencode-go")).toEqual({ ok: true, models: [{ id: "gpt-6-luna", name: "GPT 6 Luna", protocol: "responses" }] });
    expect(secrets.getSecret).toHaveBeenCalledWith("opencode_go_api_key");
    expect(catalogue.fetchProviderModels).toHaveBeenCalledWith("opencode-go", "go-key");
  });

  it("returns the catalogue error message unchanged", async () => {
    catalogue.fetchProviderModels.mockRejectedValue(new catalogue.AiModelsError("The provider rejected the saved API key."));
    expect(await loadAiModels("opencode-go")).toEqual({ ok: false, error: "The provider rejected the saved API key." });
  });
});

describe("saveAiSettings", () => {
  it("refuses to save without a provider key", async () => {
    secrets.getSecret.mockResolvedValue(null);
    expect(await saveAiSettings({ provider: "opencode-go", model: "gpt-6-luna" })).toEqual({ ok: false, error: "Save the API key for this provider first." });
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("refuses a model the provider does not currently list", async () => {
    expect(await saveAiSettings({ provider: "opencode-go", model: "removed-model" })).toEqual({
      ok: false, error: "That model is not in the provider's current list. Reload and pick again.",
    });
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("keeps the saved configuration when the provider cannot be reached", async () => {
    catalogue.fetchProviderModels.mockRejectedValue(new catalogue.AiModelsError("Could not load models from the provider. Try again."));
    expect(await saveAiSettings({ provider: "opencode-go", model: "gpt-6-luna" })).toEqual({
      ok: false, error: "Could not load models from the provider. Try again.",
    });
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("stores the verified model with its derived protocol", async () => {
    const onConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
    const values = vi.fn(() => ({ onConflictDoUpdate }));
    db.insert.mockReturnValue({ values });
    expect(await saveAiSettings({ provider: "opencode-go", model: "gpt-6-luna" })).toEqual({ ok: true, message: "AI settings saved" });
    expect(values).toHaveBeenCalledWith({ id: 1, provider: "opencode-go", protocol: "responses", model: "gpt-6-luna" });
    expect(onConflictDoUpdate).toHaveBeenCalledWith(expect.objectContaining({
      set: expect.objectContaining({ provider: "opencode-go", protocol: "responses", model: "gpt-6-luna" }),
    }));
  });
});

describe("clearAiSettings", () => {
  it("deletes the single settings row", async () => {
    const where = vi.fn().mockResolvedValue(undefined);
    db.delete.mockReturnValue({ where });
    expect(await clearAiSettings()).toEqual({ ok: true, message: "Editorial AI disabled" });
    expect(where).toHaveBeenCalledTimes(1);
  });
});
