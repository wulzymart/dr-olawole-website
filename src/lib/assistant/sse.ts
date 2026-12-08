/** One parsed server-sent event: its name and decoded data. */
export type SseFrame = { event: string; data: unknown };

const FIELD_SEPARATOR = /^([^:]*):? ?/;

/**
 * Splits raw chunks into complete SSE frames, carrying a partial frame over to
 * the next chunk. Frames are separated by a blank line.
 */
export function sseFrames(chunks: string[]): string[] {
  const frames: string[] = [];
  let buffer = "";

  for (const chunk of chunks) {
    buffer = (buffer + chunk).replace(/\r\n/g, "\n");
    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      if (frame.trim()) frames.push(frame);
      boundary = buffer.indexOf("\n\n");
    }
  }

  return frames;
}

/**
 * Parses a single SSE frame. Comment-only frames (keepalives) return null.
 * Multiple data lines are joined with newlines; JSON data is decoded and
 * anything else is kept as a raw string.
 */
export function parseSseFrame(frame: string): SseFrame | null {
  let event = "message";
  const data: string[] = [];

  for (const line of frame.replace(/\r\n/g, "\n").split("\n")) {
    if (!line || line.startsWith(":")) continue;

    const match = FIELD_SEPARATOR.exec(line);
    const field = match?.[1] ?? line;
    const value = line.slice(match?.[0].length ?? 0);

    if (field === "event" && value) event = value;
    else if (field === "data") data.push(value);
  }

  if (data.length === 0) return null;
  const raw = data.join("\n");
  try {
    return { event, data: JSON.parse(raw) as unknown };
  } catch {
    return { event, data: raw };
  }
}
