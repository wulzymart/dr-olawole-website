import { describe, expect, it } from "vitest";
import { detectMediaType, readUpload } from "./file";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWMwWfQfK2IYWhIAnat1QZZT5pcAAAAASUVORK5CYII=", "base64");

describe("editorial file validation", () => {
  it("recognizes image content independent of the declared upload type", () => {
    expect(detectMediaType(png)).toBe("image/png");
    expect(detectMediaType(Buffer.from("<svg><script>alert(1)</script></svg>"))).toBeNull();
    expect(detectMediaType(png.subarray(0, 8))).toBeNull();
  });

  it("distinguishes WebM from other EBML formats", () => {
    const header = Buffer.from("1a45dfa3874282847765626d", "hex");
    expect(detectMediaType(header)).toBe("video/webm");
    expect(detectMediaType(Buffer.from("1a45dfa38b4282886d6174726f736b61", "hex"))).toBeNull();
  });

  it("rejects a short or overlong transfer without trusting Content-Length", async () => {
    const short = new Request("http://localhost", { method: "PUT", body: png.subarray(0, 12) });
    await expect(readUpload(short, png.length)).rejects.toMatchObject({ status: 422 });

    const overlong = new Request("http://localhost", { method: "PUT", body: png });
    await expect(readUpload(overlong, 12)).rejects.toMatchObject({ status: 422 });
  });

  it("reports a broken request body as an incomplete transfer", async () => {
    const request = new Request("http://localhost", {
      method: "PUT",
      body: new ReadableStream({ pull: (controller) => controller.error(new Error("disconnected")) }),
      duplex: "half",
    } as RequestInit);
    await expect(readUpload(request, png.length)).rejects.toMatchObject({ status: 422 });
  });
});
