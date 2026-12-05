import { NextRequest } from "next/server";
import { expect, it } from "vitest";
import { proxy } from "./proxy";

it("redirects anonymous dashboard visits and defers cookie validation to the database guard", () => {
  const url = "https://site.example/dashboard/settings";
  expect(proxy(new NextRequest(url)).headers.get("location")).toBe("https://site.example/login?next=%2Fdashboard%2Fsettings");
  const next = proxy(new NextRequest(url, { headers: { cookie: "__Secure-better-auth.session_token=untrusted" } }));
  expect(next.headers.get("location")).toBeNull();
});
