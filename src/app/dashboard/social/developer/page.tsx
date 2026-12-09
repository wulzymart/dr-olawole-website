import Link from "next/link";
import { headers } from "next/headers";
import { desc } from "drizzle-orm";
import { requireAdmin } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { apiKeys, auditEvents, socialWebhookDeliveries } from "@/lib/db/schema";
import { SCOPES, type Scope } from "@/lib/api/scopes";
import { hermesEndpoint, hermesHealth } from "@/lib/assistant/hermes";
import { secretStatus } from "@/lib/secrets";
import { loadSettings } from "@/lib/booking/core";
import { fmtDateTime } from "@/lib/format";
import { PageHeader } from "@/components/dashboard/page-header";
import { HermesStatus } from "@/components/dashboard/assistant/hermes-status";
import { ApiKeysManager, type ApiKeySummary } from "@/components/dashboard/social/api-keys-manager";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const OPENAPI_PATH = "/api/v1/openapi.json";
const HERMES_MCP_DOCS = "https://hermes-agent.nousresearch.com/docs/user-guide/features/mcp";

/** The origin the dashboard was reached at, so the endpoint can be copied as-is. */
async function requestOrigin(): Promise<string> {
  const h = await headers();
  const origin = h.get("origin");
  if (origin) return origin;
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  return `${h.get("x-forwarded-proto") ?? "http"}://${host}`;
}

export default async function DeveloperPage() {
  await requireAdmin();
  const [origin, { site }, keyRows, eventRows, deliveryRows, health, secrets] = await Promise.all([
    requestOrigin(),
    loadSettings(),
    getDb().select().from(apiKeys).orderBy(desc(apiKeys.created_at)),
    getDb().select().from(auditEvents).orderBy(desc(auditEvents.created_at)).limit(50),
    getDb().select({
      id: socialWebhookDeliveries.id,
      event: socialWebhookDeliveries.event,
      status: socialWebhookDeliveries.status,
      attempts: socialWebhookDeliveries.attempts,
      created_at: socialWebhookDeliveries.created_at,
    }).from(socialWebhookDeliveries).orderBy(desc(socialWebhookDeliveries.created_at)).limit(20),
    hermesHealth(),
    secretStatus(),
  ]);
  const endpoint = hermesEndpoint();

  const keys: ApiKeySummary[] = keyRows.map((key) => ({
    id: key.id,
    name: key.name,
    prefix: key.prefix,
    scopes: key.scopes.filter((scope): scope is Scope => (SCOPES as readonly string[]).includes(scope)),
    createdAt: fmtDateTime(key.created_at, site.timezone),
    lastUsedAt: key.last_used_at ? fmtDateTime(key.last_used_at, site.timezone) : null,
    revokedAt: key.revoked_at ? fmtDateTime(key.revoked_at, site.timezone) : null,
  }));

  return (
    <>
      <PageHeader
        title="Developer"
        description="API keys, endpoints and the audit trail for the studio API and MCP server."
      />
      <div className="grid gap-6">
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_21rem]">
          <ApiKeysManager keys={keys} />

          <Card>
            <CardHeader>
              <CardTitle>Endpoints</CardTitle>
              <p className="text-sm text-muted-foreground">Point external apps and agents here.</p>
            </CardHeader>
            <CardContent className="grid gap-5 text-sm">
              <div>
                <p className="font-semibold">MCP server</p>
                <code className="mt-1 block break-all rounded-lg bg-muted px-3 py-2 font-mono text-xs">
                  {origin}/api/mcp
                </code>
                <p className="mt-2 text-muted-foreground">
                  Register it with Hermes as a remote HTTP MCP server, using one of your keys as the bearer token.
                  See{" "}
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
              <div>
                <p className="font-semibold">REST API</p>
                <Link
                  href={OPENAPI_PATH}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-1 block break-all font-mono text-xs underline underline-offset-4"
                >
                  {origin}{OPENAPI_PATH}
                </Link>
                <p className="mt-2 text-muted-foreground">
                  The OpenAPI document lists every endpoint, its body and the scope it needs.
                </p>
              </div>
            </CardContent>
          </Card>
        </div>

        <HermesStatus
          health={health}
          gatewayUrl={endpoint.url}
          model={endpoint.model}
          mcpEndpoint={`${origin}/api/mcp`}
          keyStatus={secrets.hermes_api_key}
        />

        <Card>
          <CardHeader>
            <CardTitle>Audit log</CardTitle>
            <p className="text-sm text-muted-foreground">
              The last 50 recorded writes from the dashboard, API, MCP and worker.
            </p>
          </CardHeader>
          <CardContent className={eventRows.length ? "px-0" : undefined}>
            {eventRows.length === 0 ? (
              <p className="py-10 text-center text-muted-foreground">Nothing has been recorded yet.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>When</TableHead>
                    <TableHead>Actor</TableHead>
                    <TableHead>Action</TableHead>
                    <TableHead>Resource</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {eventRows.map((event) => (
                    <TableRow key={event.id}>
                      <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                        {fmtDateTime(event.created_at, site.timezone)}
                      </TableCell>
                      <TableCell><Badge variant="outline">{event.actor}</Badge></TableCell>
                      <TableCell className="font-mono text-xs">{event.action}</TableCell>
                      <TableCell className="text-sm">
                        {event.resource}
                        {event.resource_id ? <span className="text-muted-foreground"> {event.resource_id}</span> : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Recent webhook deliveries</CardTitle>
            <p className="text-sm text-muted-foreground">
              The last 20 events sent to your webhook endpoints.
            </p>
          </CardHeader>
          <CardContent className={deliveryRows.length ? "px-0" : undefined}>
            {deliveryRows.length === 0 ? (
              <p className="py-10 text-center text-muted-foreground">No webhook deliveries yet.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Event</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Attempts</TableHead>
                    <TableHead>When</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {deliveryRows.map((delivery) => (
                    <TableRow key={delivery.id}>
                      <TableCell className="font-mono text-xs">{delivery.event}</TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            delivery.status === "delivered" ? "success"
                              : delivery.status === "failed" ? "danger"
                                : "warning"
                          }
                        >
                          {delivery.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">{delivery.attempts}</TableCell>
                      <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                        {fmtDateTime(delivery.created_at, site.timezone)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
