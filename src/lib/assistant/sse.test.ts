import { expect, it } from "vitest";
import { parseSseFrame, sseFrames } from "./sse";

it("ignores keepalive comments and parses named events", () => {
  expect(parseSseFrame(": keepalive")).toBeNull();
  expect(parseSseFrame("event: message.delta\ndata: {\"text\":\"Hi\"}"))
    .toEqual({ event: "message.delta", data: { text: "Hi" } });
  expect(parseSseFrame("data: not json")).toEqual({ event: "message", data: "not json" });
});

it("reassembles frames split across chunks", () => {
  expect(sseFrames(["event: a\nda", "ta: {\"n\":1}\n\n", "event: b\ndata: {}\n\n"]))
    .toEqual(["event: a\ndata: {\"n\":1}", "event: b\ndata: {}"]);
});
