import { type AuthDeps, withApiKey } from "@/lib/api/auth";
import { apiJson } from "@/lib/api/http";
import { listAccounts } from "@/lib/social/accounts";

export const dynamic = "force-dynamic";

/**
 * The connected accounts, with the profile fields a client needs and none of
 * the stored credentials. `deps` is a test seam forwarded to `withApiKey`.
 */
export function GET(request: Request, deps?: AuthDeps): Promise<Response> {
  return withApiKey(request, "accounts:read", async () => {
    const accounts = await listAccounts();
    return apiJson({
      accounts: accounts.map((account) => ({
        id: account.id,
        platform: account.platform,
        provider: account.provider,
        displayName: account.display_name,
        username: account.username,
        avatarUrl: account.avatar_url,
        status: account.status,
        capabilities: account.capabilities,
      })),
    });
  }, deps);
}
