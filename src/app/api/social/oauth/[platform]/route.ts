import { getSessionUser, isBootstrapAdmin } from "@/lib/auth";
import { getSecret } from "@/lib/secrets";
import { buildAuthorizeUrl, DIRECT_PROVIDERS } from "@/lib/social/oauth/config";
import { challengeFor, newCodeVerifier } from "@/lib/social/oauth/pkce";
import { newState } from "@/lib/social/oauth/state";
import { PLATFORMS, type Platform } from "@/lib/social/types";
import { siteUrl } from "@/lib/site-url";

export const dynamic = "force-dynamic";

const ACCOUNTS_PATH = "/dashboard/social/accounts";

function isPlatform(value: string): value is Platform {
  return (PLATFORMS as readonly string[]).includes(value);
}

/**
 * Starts a direct connection: stores a single-use state (with the PKCE
 * verifier when the network requires one) and sends the browser to the
 * network's consent page. Without saved OAuth app credentials it goes back
 * to the accounts page with a setup error instead of crashing.
 */
export async function GET(
  _request: Request,
  context: RouteContext<"/api/social/oauth/[platform]">,
): Promise<Response> {
  const user = await getSessionUser();
  if (!user) return new Response("Unauthorized", { status: 401 });

  const { platform } = await context.params;
  if (!isPlatform(platform)) return new Response("Not found", { status: 404 });
  if (!user.emailVerified || !(await isBootstrapAdmin(user.id))) {
    return new Response("Forbidden", { status: 403 });
  }

  const config = DIRECT_PROVIDERS[platform];
  const failed = () => Response.redirect(
    `${siteUrl()}${ACCOUNTS_PATH}?connectError=${platform}&via=direct`,
    307,
  );

  const [clientId, clientSecret] = await Promise.all([
    getSecret(config.clientIdKey),
    getSecret(config.clientSecretKey),
  ]);
  if (!clientId || !clientSecret) return failed();

  const codeVerifier = config.pkce ? newCodeVerifier() : undefined;
  try {
    const state = await newState(platform, user.id, codeVerifier);
    const authorizeUrl = buildAuthorizeUrl(config, {
      state,
      redirectUri: `${siteUrl()}/api/social/oauth/${platform}/callback`,
      clientId,
      ...(codeVerifier ? { codeChallenge: challengeFor(codeVerifier) } : {}),
    });
    return Response.redirect(authorizeUrl, 307);
  } catch {
    return failed();
  }
}
