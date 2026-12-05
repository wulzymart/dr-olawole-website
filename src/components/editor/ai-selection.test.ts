import { Schema } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { describe, expect, it } from "vitest";
import { applyBodySuggestion, captureBodySelection, editorialSelectionPlugin } from "./ai-selection";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    text: { group: "inline" },
    paragraph: { content: "inline*", group: "block" },
    image: { inline: true, group: "inline", atom: true, attrs: { src: {} } },
    videoEmbed: { group: "block", atom: true, attrs: { src: {} } },
  },
  marks: { link: { attrs: { href: {} } }, strong: {} },
});

const stateWithMedia = () => {
  const document = schema.node("doc", null, [
    schema.node("paragraph", null, [
      schema.text("Original "),
      schema.text("link", [schema.mark("link", { href: "https://example.test/" })]),
      schema.text(" bold", [schema.mark("strong")]),
      schema.node("image", { src: "/media/example.png" }),
    ]),
    schema.node("videoEmbed", { src: "https://example.test/embed" }),
    schema.node("paragraph", null, [schema.text("Other")]),
  ]);
  return EditorState.create({ doc: document, plugins: [editorialSelectionPlugin], selection: TextSelection.create(document, 1, 9) });
};

describe("selected article text suggestions", () => {
  it("inserts literal text and preserves adjacent links, marks, images and embeds", () => {
    const state = stateWithMedia();
    const snapshot = captureBodySelection(state)!;
    expect(snapshot.text).toBe("Original");
    const transaction = applyBodySuggestion(state, snapshot, "<b>Literal</b>")!;
    expect(transaction.doc.child(0).child(0).text).toBe("<b>Literal</b> ");
    expect(transaction.doc.child(0).child(0).marks).toEqual([]);
    for (const i of [1, 2, 3]) expect(transaction.doc.child(0).child(i).eq(state.doc.child(0).child(i))).toBe(true);
    expect(transaction.doc.child(1).eq(state.doc.child(1))).toBe(true);
  });

  it("preserves selected whitespace before an adjacent marked word", () => {
    const state = stateWithMedia();
    const withTrailingSpace = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, 10)));
    const snapshot = captureBodySelection(withTrailingSpace)!;
    expect(snapshot.text).toBe("Original ");
    const transaction = applyBodySuggestion(withTrailingSpace, snapshot, "Replacement")!;
    expect(transaction.doc.child(0).child(0).text).toBe("Replacement ");
    expect(transaction.doc.child(0).child(1).eq(state.doc.child(0).child(1))).toBe(true);
    expect(transaction.doc.textContent).toBe("Replacement link boldOther");
  });

  it.each([[10, 14], [14, 19], [19, 20], [1, 23]])("refuses a complex selection at %s to %s", (from, to) => {
    const state = stateWithMedia();
    const moved = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
    expect(captureBodySelection(moved)).toBeNull();
  });

  it("discards a suggestion after the selection moves away and back", () => {
    const state = stateWithMedia();
    const snapshot = captureBodySelection(state)!;
    const moved = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 2, 4)));
    const returned = moved.apply(moved.tr.setSelection(TextSelection.create(moved.doc, 1, 9)));
    expect(applyBodySuggestion(returned, snapshot, "Replacement")).toBeNull();
  });

  it("discards a suggestion after another selection-independent document change", () => {
    const state = stateWithMedia();
    const snapshot = captureBodySelection(state)!;
    const updated = state.apply(state.tr.insertText(" new", state.doc.content.size - 1));
    expect(applyBodySuggestion(updated, snapshot, "Replacement")).toBeNull();
    expect(applyBodySuggestion(stateWithMedia(), snapshot, "Replacement")).toBeNull();
  });
});
