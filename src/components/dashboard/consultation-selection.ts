import type { Node } from "@tiptap/pm/model";

export function addConsultationSelection(draft: string, note: Node, from: number, to: number): string {
  const text = note.textBetween(from, to, "\n\n", (node) => node.type.name === "hardBreak" ? "\n" : "").trim();
  return text ? [draft, text].filter(Boolean).join("\n\n") : draft;
}
