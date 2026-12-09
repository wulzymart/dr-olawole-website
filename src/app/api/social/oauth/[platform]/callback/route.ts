import { getSessionUser, isBootstrapAdmin } from "@/lib/auth";
import { upsertDirectAccount } from "@/lib/social/accounts";
import { DIRECT_PROVIDERS } from "@/lib/social/oauth/config";
import { fetchAccountIdentity } from "@/lib/social/oauth/identity";
import { consumeState } from "@/lib/social/oauth/state";
import { exchangeCode } from "@/lib/social/oauth/tokens";
import { PLATFORMS, type Platform } from "@/lib/social/types";
import { siteUrl } from "@/lib/site-url";

export const dynamic = "force-dynamic";

const ACCOUNTS_PATH = "/dashboard/social/accounts";

function isPlatform(value: string): value is Platform {
  return (PLATFORMS as readonly string[]).includes(value);
}

/** The status-only URL the accounts page reads; it never carries a token or a code. */
function accountsUrl(query: string): string {
  return `${siteUrl()}${ACCOUNTS_PATH}?${query}`;
}

/**
 * Handles the network's OAuth callback: consume the single-use state,
 * exchange the code, resolve the account identity and store the encrypted
 * tokens. Every failure goes back to the accounts page with a generic
 * `connectError`, so no provider detail or token reaches the browser.
 */
export async function GET(
  request: Request,
  context: RouteContext<"/api/social/oauth/[platform]/callback">,
): Promise<Response> {
  const user = await getSessionUser();
  if (!user) return new Response("Unauthorized", { status: 401 });

  const { platform } = await context.params;
  if (!isPlatform(platform)) return new Response("Not found", { status: 404 });
  if (!user.emailVerified || !(await isBootstrapAdmin(user.id))) {
    return new Response("Forbidden", { status: 403 });
  }

  const failed = () => Response.redirect(accountsUrl(`connectError=${platform}&via=direct`), 307);

  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) return failed();

  let codeVerifier: string | undefined;
  try {
    const consumed = await consumeState(state, platform, user.id);
    if (!consumed) return failed();
    codeVerifier = consumed.codeVerifier ?? undefined;
  } catch {
    return failed();
  }

  try {
    const tokens = await exchangeCode(DIRECT_PROVIDERS[platform], {
      code,
      redirectUri: `${siteUrl()}/api/social/oauth/${platform}/callback`,
      codeVerifier,
    });
    const identity = await fetchAccountIdentity(platform, tokens.access_token);
    await upsertDirectAccount({
      platform,
      externalId: identity.externalId,
      displayName: identity.displayName,
      username: identity.username,
      avatarUrl: identity.avatarUrl,
      // Meta resolves a Page token; every other network keeps the exchanged token.
      accessToken: identity.accessToken ?? tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresAt: tokens.expires_in ? new Date(Date.now() + tokens.expires_in * 1000).toISOString() : undefined,
    });
  } catch {
    return failed();
  }

  return Response.redirect(accountsUrl(`connected=${platform}&via=direct`), 307);
}
