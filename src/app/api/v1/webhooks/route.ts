import { audit } from "@/lib/api/audit";
import { withApiKey } from "@/lib/api/auth";
import { apiJson, readJson } from "@/lib/api/http";
import { createWebhook, listWebhooks, webhookInput } from "@/lib/social/webhooks/service";

export const dynamic = "force-dynamic";

/** Lists every webhook. Secrets are never returned after creation. */
export function GET(request: Request, _context: RouteContext<"/api/v1/webhooks">): Promise<Response> {
  return withApiKey(request, "webhooks:manage", async () => {
    const webhooks = await listWebhooks();
    return apiJson({
      webhooks: webhooks.map((webhook) => ({
        id: webhook.id,
        url: webhook.url,
        events: webhook.events,
        active: webhook.active,
      })),
    });
  });
}

/** Creates a webhook and returns its signing secret exactly once. */
export function POST(request: Request, _context: RouteContext<"/api/v1/webhooks">): Promise<Response> {
  return withApiKey(request, "webhooks:manage", async (ctx) => {
    const input = await readJson(request, webhookInput);
    const created = await createWebhook(input);

    await audit({
      actor: `api:${ctx.prefix}`,
      action: "webhook.create",
      resource: "webhook",
      resourceId: created.id,
      detail: { url: input.url, events: input.events },
      ip: ctx.ip,
    });
    return apiJson(created, { status: 201 });
  });
}
