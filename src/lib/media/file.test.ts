import { describe, expect, it } from "vitest";
import { readUpload, validateMediaFile } from "./file";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWMwWfQfK2IYWhIAnat1QZZT5pcAAAAASUVORK5CYII=", "base64");

describe("editorial file validation", () => {
  it("requires the declared image format and decodable pixel data", async () => {
    await expect(validateMediaFile(png, "image/png")).resolves.toBe(true);
    await expect(validateMediaFile(png, "image/jpeg")).resolves.toBe(false);
    await expect(validateMediaFile(Buffer.from("<svg><script>alert(1)</script></svg>"), "image/png")).resolves.toBe(false);
    const corrupt = Buffer.from(png);
    corrupt.fill(0, 55, corrupt.length - 12);
    await expect(validateMediaFile(corrupt, "image/png")).resolves.toBe(false);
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
