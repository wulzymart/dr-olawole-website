"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Copy, KeyRound, Loader2, Trash2 } from "lucide-react";
import { createApiKey, revokeApiKey } from "@/app/dashboard/social/actions";
import { SCOPES, scopeLabel, type Scope } from "@/lib/api/scopes";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export interface ApiKeySummary {
  id: string;
  name: string;
  prefix: string;
  scopes: Scope[];
  /** Pre-formatted in the site timezone by the page. */
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** Create form, one-time key reveal and the revoke list. */
export function ApiKeysManager({ keys }: { keys: ApiKeySummary[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<Scope[]>([]);
  const [revealed, setRevealed] = useState<string | null>(null);

  function toggleScope(scope: Scope, checked: boolean) {
    setScopes((current) => (checked ? [...current, scope] : current.filter((item) => item !== scope)));
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    start(async () => {
      const result = await createApiKey({ name, scopes });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setRevealed(result.key ?? null);
      setName("");
      setScopes([]);
      toast.success("API key created");
      router.refresh();
    });
  }

  function revoke(key: ApiKeySummary) {
    if (!window.confirm(`Revoke "${key.name}"? Every app using it stops working immediately.`)) return;
    start(async () => {
      const result = await revokeApiKey(key.id);
      if (result.ok) {
        toast.success("Key revoked");
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
  }

  async function copy() {
    if (!revealed) return;
    try {
      await navigator.clipboard.writeText(revealed);
      toast.success("Key copied");
    } catch {
      toast.error("Could not copy. Select the key and copy it manually.");
    }
  }

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Create a key</CardTitle>
          <p className="text-sm text-muted-foreground">
            One key works for both the REST API and the MCP endpoint. Give it only the scopes it needs.
          </p>
        </CardHeader>
        <CardContent>
          <form onSubmit={create} className="grid gap-5">
            <div className="grid gap-2">
              <Label htmlFor="api-key-name">Name</Label>
              <Input
                id="api-key-name"
                value={name}
                maxLength={80}
                placeholder="e.g. n8n, Hermes or a reporting script"
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <fieldset className="grid gap-2">
              <legend className="mb-1 text-sm font-semibold">Scopes</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {SCOPES.map((scope) => (
                  <label
                    key={scope}
                    className="flex cursor-pointer items-center gap-3 rounded-lg border border-border px-3 py-2 text-sm"
                  >
                    <Checkbox
                      checked={scopes.includes(scope)}
                      onCheckedChange={(checked) => toggleScope(scope, checked === true)}
                    />
                    <span className="min-w-0">
                      <span className="block font-medium">{scope}</span>
                      <span className="block text-xs text-muted-foreground">{scopeLabel(scope)}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="flex justify-end">
              <Button type="submit" disabled={pending || !name.trim() || scopes.length === 0}>
                {pending ? <Loader2 className="animate-spin" /> : <KeyRound />} Create key
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {revealed && (
        <div
          role="status"
          className="rounded-2xl border border-coral-400/50 bg-coral-400/10 p-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="font-display text-lg font-semibold">Copy this key now</p>
              <p className="text-sm text-muted-foreground">
                It is shown once and cannot be recovered. Store it where your app or agent can read it.
              </p>
            </div>
            <Button type="button" variant="ghost" size="sm" onClick={() => setRevealed(null)}>
              Dismiss
            </Button>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Input
              readOnly
              aria-label="New API key"
              className="min-w-0 flex-1 font-mono"
              value={revealed}
              onFocus={(event) => event.target.select()}
            />
            <Button type="button" variant="outline" onClick={copy}>
              <Copy /> Copy
            </Button>
          </div>
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Your keys</CardTitle>
          <p className="text-sm text-muted-foreground">
            Only the prefix is kept for display. The full key is never shown again.
          </p>
        </CardHeader>
        <CardContent className={keys.length ? "px-0" : undefined}>
          {keys.length === 0 ? (
            <p className="py-10 text-center text-muted-foreground">No API keys yet. Create one above.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Key</TableHead>
                  <TableHead>Scopes</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead>Last used</TableHead>
                  <TableHead><span className="sr-only">Revoke</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {keys.map((key) => (
                  <TableRow key={key.id}>
                    <TableCell>
                      <span className="block font-semibold">{key.name}</span>
                      <span className="font-mono text-xs text-muted-foreground">sms_{key.prefix}…</span>
                    </TableCell>
                    <TableCell>
                      <span className="flex max-w-64 flex-wrap gap-1">
                        {key.scopes.map((scope) => (
                          <Badge key={scope} variant="soft">{scope}</Badge>
                        ))}
                      </span>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-sm text-muted-foreground">{key.createdAt}</TableCell>
                    <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                      {key.lastUsedAt ?? "Never"}
                    </TableCell>
                    <TableCell className="text-right">
                      {key.revokedAt ? (
                        <Badge variant="muted">Revoked {key.revokedAt}</Badge>
                      ) : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="text-destructive"
                          disabled={pending}
                          onClick={() => revoke(key)}
                        >
                          <Trash2 /> Revoke
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
