import { expect, it, vi } from "vitest";
import { assertImportUrl, isPublicAddress } from "./import-url";

vi.mock("server-only", () => ({}));

it("rejects non-http and private targets", () => {
  for (const url of ["file:///etc/passwd", "http://127.0.0.1/a.jpg", "http://localhost/a.jpg",
    "http://169.254.169.254/latest/meta-data", "http://10.0.0.5/a.jpg", "http://192.168.1.4/a.jpg",
    "http://[::1]/a.jpg", "http://0.0.0.0/a.jpg"]) {
    expect(() => assertImportUrl(url)).toThrow();
  }
  expect(assertImportUrl("https://example.com/a.jpg").hostname).toBe("example.com");
});

it("classifies addresses", () => {
  expect(isPublicAddress("8.8.8.8")).toBe(true);
  expect(isPublicAddress("127.0.0.1")).toBe(false);
  expect(isPublicAddress("172.16.0.1")).toBe(false);
  expect(isPublicAddress("169.254.169.254")).toBe(false);
  expect(isPublicAddress("::1")).toBe(false);
  expect(isPublicAddress("fd00::1")).toBe(false);
});

it("rejects credentials, local names and private IPv6 forms", () => {
  for (const url of [
    "https://user:pass@example.com/a.jpg",
    "http://printer.local/a.jpg",
    "http://localhost./a.jpg",
    "ftp://example.com/a.jpg",
    "http://[fe80::1]/a.jpg",
    "http://[fd00::1]/a.jpg",
    "http://[::ffff:127.0.0.1]/a.jpg",
  ]) {
    expect(() => assertImportUrl(url)).toThrow();
  }
});

it("rejects unspecified, multicast and mapped IPv6 addresses", () => {
  expect(isPublicAddress("0.0.0.0")).toBe(false);
  expect(isPublicAddress("224.0.0.1")).toBe(false);
  expect(isPublicAddress("::")).toBe(false);
  expect(isPublicAddress("ff02::1")).toBe(false);
  expect(isPublicAddress("::ffff:10.0.0.1")).toBe(false);
});

it("classifies a public IPv6 address as public", () => {
  expect(isPublicAddress("2606:4700:4700::1111")).toBe(true);
});
