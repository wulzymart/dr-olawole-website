import { z } from "zod";
import { audit } from "@/lib/api/audit";
import { withApiKey } from "@/lib/api/auth";
import { apiError, apiJson } from "@/lib/api/http";
import { deleteWebhook } from "@/lib/social/webhooks/service";

export const dynamic = "force-dynamic";

/** Removes a webhook; its deliveries go with it through the cascade. */
export function DELETE(request: Request, context: RouteContext<"/api/v1/webhooks/[id]">): Promise<Response> {
  return withApiKey(request, "webhooks:manage", async (ctx) => {
    const { id } = await context.params;
    if (!z.uuid().safeParse(id).success) {
      return apiError(400, "invalid_request", "The webhook id must be a UUID.");
    }

    await deleteWebhook(id);
    await audit({
      actor: `api:${ctx.prefix}`,
      action: "webhook.delete",
      resource: "webhook",
      resourceId: id,
      ip: ctx.ip,
    });
    return apiJson({ id });
  });
}
