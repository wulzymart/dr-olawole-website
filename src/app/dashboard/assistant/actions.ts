"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { archiveConversation } from "@/lib/assistant/conversations";

const ASSISTANT_PATH = "/dashboard/assistant";

/** Archives a conversation so it leaves the assistant list. */
export async function archiveConversationAction(id: string): Promise<{ ok: boolean; error?: string }> {
  await requireAdmin();
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) return { ok: false, error: "That conversation could not be found." };
  try {
    await archiveConversation(parsed.data);
  } catch {
    return { ok: false, error: "Could not archive the conversation. Try again." };
  }
  revalidatePath(ASSISTANT_PATH);
  return { ok: true };
}
