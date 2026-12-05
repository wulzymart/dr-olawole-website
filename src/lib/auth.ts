import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth } from "./better-auth";
import { getBootstrapAdmin } from "./auth-bootstrap";

export async function getSessionUser() {
  const session = await getAuth().api.getSession({ headers: await headers() });
  return session?.user ?? null;
}

export async function isBootstrapAdmin(userId: string) {
  return (await getBootstrapAdmin())?.userId === userId;
}

export async function requireAdmin() {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (!user.emailVerified || !await isBootstrapAdmin(user.id)) redirect("/login?error=not-admin");
  return { user };
}

export async function endSession() {
  await getAuth().api.signOut({ headers: await headers() });
}
