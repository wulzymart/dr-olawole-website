import type { Node } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { editorialFieldLimits } from "@/lib/editorial/ai-suggestion";

const selectionVersion = new PluginKey<number>("editorialSelectionVersion");

export const editorialSelectionPlugin = new Plugin({
  key: selectionVersion,
  state: {
    init: () => 0,
    apply: (transaction, version, previous, next) =>
      transaction.docChanged || !previous.selection.eq(next.selection) ? version + 1 : version,
  },
});

type BodySelection = {
  doc: Node;
  version: number;
  from: number;
  to: number;
  text: string;
};

export function bodySelectionVersion(state: EditorState) {
  return selectionVersion.getState(state);
}

export function captureBodySelection(state: EditorState): BodySelection | null {
  const { doc, selection } = state;
  const version = bodySelectionVersion(state);
  if (!(selection instanceof TextSelection) || selection.empty || version === undefined) return null;
  const { from, to, $from, $to } = selection;
  if (!$from.sameParent($to) || !$from.parent.isTextblock || $from.parent.type.spec.code) return null;
  if (to - from > editorialFieldLimits.body) return null;

  let plain = true;
  doc.nodesBetween(from, to, (node) => {
    if (node.isInline && (!node.isText || node.marks.length > 0)) plain = false;
  });
  const text = doc.textBetween(from, to);
  return plain && text.trim() ? { doc, version, from, to, text } : null;
}

export function isBodySelectionCurrent(state: EditorState, selection: BodySelection) {
  return state.doc === selection.doc && bodySelectionVersion(state) === selection.version &&
    state.selection.from === selection.from && state.selection.to === selection.to;
}

export function applyBodySuggestion(state: EditorState, selection: BodySelection, suggestion: string) {
  if (!isBodySelectionCurrent(state, selection) || !suggestion.trim() || suggestion.length > editorialFieldLimits.body) return null;
  const from = selection.from + selection.text.length - selection.text.trimStart().length;
  const to = selection.to - (selection.text.length - selection.text.trimEnd().length);
  return state.tr.replaceWith(from, to, state.schema.text(suggestion.trim()));
}
