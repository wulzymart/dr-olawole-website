import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PLATFORMS, type Platform } from "@/lib/social/types";
import { ConnectionsManager, type ComposioKeyStatus } from "./accounts-manager";

vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/app/dashboard/social/actions", () => ({}));

function renderConnections(composioKey: ComposioKeyStatus) {
  return renderToStaticMarkup(createElement(ConnectionsManager, {
    accounts: [],
    composioKey,
    directConfigured: Object.fromEntries(PLATFORMS.map((platform) => [platform, false])) as Record<Platform, boolean>,
    notice: null,
  }));
}

describe("Composio key editor", () => {
  it("shows the initial password field and save button", () => {
    const html = renderConnections({ saved: false, hint: null });
    expect(html).toContain('id="composio-key"');
    expect(html).toContain('type="password"');
    expect(html).toContain("Save key");
  });

  it("shows a replacement password field and update button when a key is saved", () => {
    const html = renderConnections({ saved: true, hint: "••••1234" });
    expect(html).toContain('id="composio-key"');
    expect(html).toContain('type="password"');
    expect(html).toContain("Update key");
    expect(html).toContain("••••1234");
    expect(html).not.toContain('value="••••1234"');
  });
});
