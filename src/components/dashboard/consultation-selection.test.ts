import { Schema } from "@tiptap/pm/model";
import { describe, expect, it } from "vitest";
import { addConsultationSelection } from "./consultation-selection";

const schema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: { content: "inline*" },
    text: { group: "inline" },
    hardBreak: { inline: true, group: "inline" },
  },
});

const note = schema.node("doc", null, [
  schema.node("paragraph", null, [
    schema.text("Bring the journal."),
    schema.node("hardBreak"),
    schema.text("Keep daily notes."),
  ]),
  schema.node("paragraph", null, [schema.text("Bring any questions.")]),
]);

describe("addConsultationSelection", () => {
  it("appends only the selected passage and preserves paragraph and manual line breaks", () => {
    const end = note.content.size - 1;
    expect(addConsultationSelection("Next visit", note, 1, end)).toBe(
      "Next visit\n\nBring the journal.\nKeep daily notes.\n\nBring any questions.",
    );
    expect(addConsultationSelection("", note, 1, 6)).toBe("Bring");
  });

  it("leaves the draft intact when the selection is empty or whitespace", () => {
    expect(addConsultationSelection("Existing draft", note, 1, 1)).toBe("Existing draft");
    expect(addConsultationSelection("Existing draft", note, 6, 7)).toBe("Existing draft");
  });
});
