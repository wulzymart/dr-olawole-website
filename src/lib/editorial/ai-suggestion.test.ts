import { expect, it } from "vitest";
import { captureSuggestionTarget } from "./ai-suggestion";

it("discards a field suggestion after the original field is edited and restored", () => {
  let revision = 0;
  let field = "Original title";
  const target = captureSuggestionTarget(
    { editorSessionId: "dc8f0db0-94fd-440d-9cd2-1a4884cc8f66", field: "title", text: field, title: field, excerpt: "", targetKeyword: null },
    () => revision,
    (suggestion) => { field = suggestion; },
  );
  field = "Changed title";
  revision++;
  field = "Original title";
  revision++;
  expect(target.isCurrent()).toBe(false);
  expect(target.apply("Proposed title")).toBe(false);
  expect(field).toBe("Original title");
});
