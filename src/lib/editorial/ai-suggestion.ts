import type { TargetKeyword } from "@/lib/seo/keyword-types";

export const editorialFieldLimits = {
  title: 160,
  excerpt: 300,
  body: 1400,
  seoTitle: 120,
  seoDescription: 300,
  socialTitle: 120,
  socialDescription: 300,
} as const;

export type EditorialField = keyof typeof editorialFieldLimits;
export type EditorialAiContext = { title: string; excerpt: string; targetKeyword: TargetKeyword | null };
export type EditorialAiInput = EditorialAiContext & { editorSessionId: string; field: EditorialField; text: string };

export type SuggestionTarget = {
  input: EditorialAiInput;
  isCurrent: () => boolean;
  apply: (text: string) => boolean;
};

export function captureSuggestionTarget(
  input: EditorialAiInput,
  getRevision: () => number,
  apply: (text: string) => boolean | void,
  hasCurrentSelection = () => true,
): SuggestionTarget {
  const revision = getRevision();
  const isCurrent = () => revision === getRevision() && hasCurrentSelection();
  return {
    input,
    isCurrent,
    apply(text) {
      if (!isCurrent()) return false;
      return apply(text) !== false;
    },
  };
}
