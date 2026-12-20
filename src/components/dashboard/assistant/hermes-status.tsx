"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Loader2 } from "lucide-react";
import { saveHermesKey } from "@/app/dashboard/assistant/actions";
import { hermesStatusCopy, type HermesHealth } from "@/lib/assistant/status";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const ASSISTANT_PATH = "/dashboard/assistant";
const HERMES_API_DOCS = "https://hermes-agent.nousresearch.com/docs/user-guide/features/api-server";
const HERMES_MCP_DOCS = "https://hermes-agent.nousresearch.com/docs/user-guide/features/mcp";
const MAX_KEY = 500;

const STATUS_VARIANT = { ok: "success", unauthorized: "warning", unreachable: "danger" } as const;

const SETUP_STEPS = [
  "Use the shared Compose API key, or save the gateway API key below.",
  "Register the MCP server above in Hermes' MCP settings.",
  "Open the assistant and start a conversation.",
];

/**
 * The Developer page card that explains how the assistant talks to Hermes.
 * Health, URL and model come from the server page; the key form posts back
 * through a server action and the saved key is never rendered here.
 */
export function HermesStatus({
  health,
  gatewayUrl,
  model,
  mcpEndpoint,
  keyStatus,
}: {
  health: HermesHealth;
  gatewayUrl: string;
  model: string;
  mcpEndpoint: string;
  keyStatus: { saved: boolean; hint: string | null };
}) {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, startTransition] = useTransition();
  const copy = hermesStatusCopy(health);

  function save() {
    setError(null);
    setSaved(false);
    startTransition(async () => {
      try {
        const result = await saveHermesKey(value);
        if (!result.ok) {
          setError(result.error ?? "Could not save the API key. Try again.");
          return;
        }
        setValue("");
        setSaved(true);
        router.refresh();
      } catch {
        setError("Could not save the API key. Try again.");
      }
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Hermes assistant</CardTitle>
        <p className="text-sm text-muted-foreground">
          The studio assistant runs on your Hermes gateway. Point it here and keep it connected.
        </p>
      </CardHeader>
      <CardContent className="grid gap-6 text-sm">
        <div className="flex flex-wrap items-start gap-3">
          <Badge variant={STATUS_VARIANT[health]}>{copy.label}</Badge>
          <p className="text-muted-foreground">{copy.hint}</p>
        </div>

        <dl className="grid gap-4 sm:grid-cols-2">
          <div>
            <dt className="font-semibold">Gateway URL</dt>
            <dd className="mt-1">
              <code className="block break-all rounded-lg bg-muted px-3 py-2 font-mono text-xs">{gatewayUrl}</code>
            </dd>
          </div>
          <div>
            <dt className="font-semibold">Model</dt>
            <dd className="mt-1">
              <code className="block break-all rounded-lg bg-muted px-3 py-2 font-mono text-xs">{model}</code>
            </dd>
          </div>
        </dl>

        <div>
          <p className="font-semibold">MCP server</p>
          <code className="mt-1 block break-all rounded-lg bg-muted px-3 py-2 font-mono text-xs">{mcpEndpoint}</code>
          <p className="mt-2 text-muted-foreground">
            Register it in Hermes&apos; MCP settings so the assistant can use your studio tools. See{" "}
            <Link
              href={HERMES_MCP_DOCS}
              target="_blank"
              rel="noreferrer"
              className="font-semibold underline underline-offset-4"
            >
              Hermes&apos; MCP docs
            </Link>{" "}
            for the current steps.
          </p>
        </div>

        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <Label htmlFor="hermes-key">Hermes API key</Label>
          <div className="flex flex-wrap gap-2">
            <Input
              id="hermes-key"
              type="password"
              autoComplete="off"
              className="max-w-md"
              maxLength={MAX_KEY}
              value={value}
              disabled={saving}
              placeholder="API_SERVER_KEY from ~/.hermes/.env"
              onChange={(event) => {
                setValue(event.target.value);
                setSaved(false);
              }}
            />
            <Button type="submit" disabled={saving || !value.trim()}>
              {saving && <Loader2 className="animate-spin" aria-hidden />}
              Save key
            </Button>
          </div>
          <p className="text-muted-foreground">
            {keyStatus.saved
              ? `A key is saved${keyStatus.hint ? ` (${keyStatus.hint})` : ""}. Paste a new one to replace it.`
              : "No key saved yet."}{" "}
            It is encrypted before it is stored and never shown again. A configured HERMES_API_KEY takes precedence.
          </p>
          {error && (
            <p role="alert" className="font-medium text-destructive">
              {error}
            </p>
          )}
          {saved && (
            <p role="status" className="font-medium text-emerald-700">
              Key saved.
            </p>
          )}
        </form>

        <div>
          <p className="font-semibold">Set it up</p>
          <ol className="mt-2 grid gap-1.5 text-muted-foreground">
            {SETUP_STEPS.map((step, index) => (
              <li key={step} className="flex gap-2">
                <span className="font-semibold text-foreground">{index + 1}.</span>
                {step}
              </li>
            ))}
          </ol>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-muted-foreground">
            The gateway is Hermes&apos; OpenAI-compatible API server. See{" "}
            <Link
              href={HERMES_API_DOCS}
              target="_blank"
              rel="noreferrer"
              className="font-semibold underline underline-offset-4"
            >
              Hermes&apos; API server docs
            </Link>{" "}
            for its configuration.
          </p>
          <Button asChild variant="outline">
            <Link href={ASSISTANT_PATH}>
              Open the assistant <ArrowRight aria-hidden />
            </Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
