"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SecretField, useSave } from "./settings-forms";
import { clearAiSettings, loadAiModels, saveAiSettings } from "@/app/dashboard/ai-actions";
import { PROVIDER_IDS, PROVIDERS, type AiModel, type AiSelection, type ProviderId } from "@/lib/editorial/providers";
import type { SecretKey } from "@/lib/secrets-meta";

export function AiSettingsForm({ current, configured, secrets, refresh }: {
  current: AiSelection | null;
  configured: boolean;
  secrets: Record<SecretKey, { saved: boolean; hint: string | null }>;
  refresh: () => void;
}) {
  const [provider, setProvider] = useState<ProviderId | undefined>(current?.provider);
  const [model, setModel] = useState(current?.model ?? "");
  const [models, setModels] = useState<AiModel[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useSave();

  const refreshModels = useCallback(async (id: ProviderId) => {
    setLoading(true);
    setError(null);
    const result = await loadAiModels(id);
    setLoading(false);
    if (result.ok) setModels(result.models);
    else {
      setModels([]);
      setError(result.error);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the catalogue is external data; it must be fetched when the provider changes
    if (provider) void refreshModels(provider);
  }, [provider, refreshModels]);

  const visible = models.filter((entry) => `${entry.name} ${entry.id}`.toLowerCase().includes(search.trim().toLowerCase()));
  const summary = current ? `${PROVIDERS[current.provider].label} · ${current.model} · ${current.protocol}` : "Not configured";

  return (
    <section className="grid gap-4 rounded-2xl border bg-card p-5" aria-labelledby="editorial-ai-settings-title">
      <div>
        <h2 id="editorial-ai-settings-title" className="font-semibold">Editorial AI suggestions</h2>
        <p className="text-sm text-muted-foreground">
          {summary}{current && !configured ? " · Key missing" : ""}
        </p>
      </div>

      <Field label="Provider" htmlFor="ai-provider">
        <Select
          value={provider}
          onValueChange={(value) => {
            setModel("");
            setModels([]);
            setSearch("");
            setProvider(value as ProviderId);
          }}
        >
          <SelectTrigger id="ai-provider">
            <SelectValue placeholder="Select a provider" />
          </SelectTrigger>
          <SelectContent>
            {PROVIDER_IDS.map((id) => <SelectItem key={id} value={id}>{PROVIDERS[id].label}</SelectItem>)}
          </SelectContent>
        </Select>
      </Field>

      {provider && (
        <SecretField k={PROVIDERS[provider].secretKey} status={secrets[PROVIDERS[provider].secretKey]} onChanged={refresh} />
      )}

      {provider && (
        <div className="grid gap-2">
          <Field label="Model" htmlFor="ai-model-search">
            <Input id="ai-model-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search models…" />
          </Field>
          <div role="listbox" aria-label="Available models" aria-busy={loading} className="max-h-72 overflow-auto rounded-xl border p-1">
            {loading ? (
              <p className="flex items-center gap-2 px-3 py-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> Loading models…
              </p>
            ) : error ? (
              <p role="alert" className="px-3 py-2 text-sm text-destructive">{error}</p>
            ) : visible.length === 0 ? (
              <p className="px-3 py-2 text-sm text-muted-foreground">
                {models.length === 0 ? "No models available." : "No models match your search."}
              </p>
            ) : visible.map((entry) => (
              <button
                key={entry.id}
                type="button"
                role="option"
                aria-selected={model === entry.id}
                onClick={() => setModel(entry.id)}
                className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm hover:bg-mint-100 aria-selected:bg-mint-100"
              >
                <span className="grid">
                  <span>{entry.name}</span>
                  <span className="text-xs text-muted-foreground">{entry.id}</span>
                </span>
                <Badge variant="outline">{entry.protocol}</Badge>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          disabled={pending || !provider || !model}
          onClick={() => run(async () => {
            if (!provider) return { ok: false, error: "Choose a provider." };
            const result = await saveAiSettings({ provider, model });
            if (result.ok) refresh();
            return result;
          })}
        >
          Save model
        </Button>
        <Button type="button" variant="outline" disabled={!provider || loading} onClick={() => provider && void refreshModels(provider)}>
          Reload models
        </Button>
        {configured && (
          <Button
            type="button"
            variant="ghost"
            className="text-destructive"
            disabled={pending}
            onClick={() => run(async () => {
              const result = await clearAiSettings();
              if (result.ok) {
                setModel("");
                setModels([]);
                refresh();
              }
              return result;
            })}
          >
            Disable
          </Button>
        )}
      </div>
    </section>
  );
}
