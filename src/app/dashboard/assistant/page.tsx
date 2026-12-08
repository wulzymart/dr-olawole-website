import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { hermesHealth } from "@/lib/assistant/hermes";
import { getBrandVoice } from "@/lib/assistant/brand-voice";
import { conversationMessages, getConversation, listConversations } from "@/lib/assistant/conversations";
import { PageHeader } from "@/components/dashboard/page-header";
import { AssistantShell, type InitialConversation } from "@/components/dashboard/assistant/assistant-shell";
import { BrandVoiceDialog } from "@/components/dashboard/assistant/brand-voice-dialog";

export default async function AssistantPage({
  searchParams,
}: {
  searchParams: Promise<{ conversation?: string | string[] }>;
}) {
  await requireAdmin();
  const params = await searchParams;
  const [health, conversationRows, brandVoice] = await Promise.all([
    hermesHealth(),
    listConversations(),
    getBrandVoice(),
  ]);

  const requested = typeof params.conversation === "string" && z.uuid().safeParse(params.conversation).success
    ? params.conversation
    : null;

  let initial: InitialConversation = null;
  if (requested) {
    const conversation = await getConversation(requested);
    if (conversation) {
      const messages = await conversationMessages(conversation.id);
      initial = {
        id: conversation.id,
        title: conversation.title,
        messages: messages.map((message) => ({ id: message.id, role: message.role, content: message.content })),
      };
    }
  }

  const conversations = conversationRows
    .filter((conversation) => !conversation.archived)
    .map((conversation) => ({ id: conversation.id, title: conversation.title }));

  return (
    <>
      <PageHeader
        title="Assistant"
        description="Draft, plan and schedule with an assistant that knows your studio."
      >
        <BrandVoiceDialog voice={brandVoice} />
      </PageHeader>
      <AssistantShell conversations={conversations} initial={initial} health={health} />
    </>
  );
}
