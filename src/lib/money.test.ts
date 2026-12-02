import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { currencyForCountry, isFreePrice, priceFor } from "./money";
import { enabledMethods } from "./booking/core";
import { getSecret } from "./secrets";
import type { GatewayDisplayMode, PrivateSettings } from "./types";

vi.mock("server-only", () => ({}));
vi.mock("./secrets", () => ({ getSecret: vi.fn() }));

const secretMock = getSecret as Mock;

function makePriv(
  overrides: { paystack?: boolean; flutterwave?: boolean; display_mode?: GatewayDisplayMode } = {},
): PrivateSettings {
  return {
    buffer_minutes: 10,
    min_notice_hours: 12,
    max_advance_days: 60,
    hold_minutes: 20,
    bank_hold_hours: 48,
    default_meet_url: null,
    phone_instructions: null,
    payments: {
      paystack: overrides.paystack ?? true,
      flutterwave: overrides.flutterwave ?? true,
      display_mode: overrides.display_mode ?? "both",
    },
    bank_details: { bank_name: "Test Bank", account_name: "Doc", account_number: "0123456789" },
    google_calendar: null,
    notify: { email: true, whatsapp: false, reminder_hours: [24, 1] },
  };
}

function keySecrets(paystack: string | null, flutterwave: string | null) {
  secretMock.mockImplementation(async (key: string) => {
    if (key === "paystack_secret") return paystack;
    if (key === "flutterwave_secret") return flutterwave;
    return null;
  });
}

beforeEach(() => {
  secretMock.mockReset();
  keySecrets("sk_test_paystack", "FLWSECK-test");
});

describe("currencyForCountry", () => {
  it("maps Nigeria to naira", () => {
    expect(currencyForCountry("NG")).toBe("NGN");
  });

  it("maps everywhere else to dollars", () => {
    expect(currencyForCountry("GB")).toBe("USD");
    expect(currencyForCountry("US")).toBe("USD");
    expect(currencyForCountry("GH")).toBe("USD");
  });

  it("falls back to naira when location is unknown", () => {
    expect(currencyForCountry("")).toBe("NGN");
    expect(currencyForCountry("XX")).toBe("NGN");
    expect(currencyForCountry("T1")).toBe("NGN");
    expect(currencyForCountry(null)).toBe("NGN");
    expect(currencyForCountry(undefined)).toBe("NGN");
  });

  it("is case-insensitive", () => {
    expect(currencyForCountry("ng")).toBe("NGN");
  });
});

describe("priceFor", () => {
  const service = { price_ngn_kobo: 500_000, price_usd_cents: 2500 };

  it("charges naira for NGN visitors", () => {
    expect(priceFor(service, "NGN")).toEqual({ currency: "NGN", minor: 500_000 });
  });

  it("charges dollars for USD visitors", () => {
    expect(priceFor(service, "USD")).toEqual({ currency: "USD", minor: 2500 });
  });
});

describe("isFreePrice", () => {
  it("is free in naira when the NGN price is 0", () => {
    expect(isFreePrice({ price_ngn_kobo: 0, price_usd_cents: 2500 }, "NGN")).toBe(true);
  });

  it("is still paid in dollars when only the NGN price is 0", () => {
    expect(isFreePrice({ price_ngn_kobo: 0, price_usd_cents: 2500 }, "USD")).toBe(false);
  });

  it("is free in dollars when the USD price is 0", () => {
    expect(isFreePrice({ price_ngn_kobo: 500_000, price_usd_cents: 0 }, "USD")).toBe(true);
    expect(isFreePrice({ price_ngn_kobo: 500_000, price_usd_cents: 0 }, "NGN")).toBe(false);
  });

  it("is free everywhere when both prices are 0", () => {
    const free = { price_ngn_kobo: 0, price_usd_cents: 0 };
    expect(isFreePrice(free, "NGN")).toBe(true);
    expect(isFreePrice(free, "USD")).toBe(true);
  });
});

describe("enabledMethods", () => {
  it("returns both gateways when display_mode is both and both are keyed", async () => {
    await expect(enabledMethods(makePriv({ display_mode: "both" }), "NGN")).resolves.toEqual([
      "paystack",
      "flutterwave",
    ]);
  });

  it("returns only paystack when display_mode is paystack_only and both are keyed", async () => {
    await expect(enabledMethods(makePriv({ display_mode: "paystack_only" }), "NGN")).resolves.toEqual([
      "paystack",
    ]);
  });

  it("returns only flutterwave when display_mode is flutterwave_only and both are keyed", async () => {
    await expect(enabledMethods(makePriv({ display_mode: "flutterwave_only" }), "USD")).resolves.toEqual([
      "flutterwave",
    ]);
  });

  it("never returns bank_transfer, and ignores a legacy stored key", async () => {
    // Rows written before Task 2 may still carry bank_transfer in stored
    // JSON; enabledMethods reads only the gateway flags, so the stale key
    // can never surface a method.
    const legacy = makePriv({ display_mode: "both" });
    const withLegacyKey = {
      ...legacy,
      payments: { ...legacy.payments, bank_transfer: true } as typeof legacy.payments,
    };
    const methods = await enabledMethods(withLegacyKey, "NGN");
    expect(methods).not.toContain("bank_transfer");
    expect(methods).toEqual(["paystack", "flutterwave"]);
  });

  it("returns nothing paid when no gateway is usable, with no transfer fallback", async () => {
    keySecrets(null, null);
    await expect(enabledMethods(makePriv({ display_mode: "both" }), "NGN")).resolves.toEqual([]);
  });

  it("excludes a gateway that is switched off even when keyed", async () => {
    await expect(enabledMethods(makePriv({ paystack: false, display_mode: "both" }), "NGN")).resolves.toEqual([
      "flutterwave",
    ]);
  });

  it("excludes a gateway with no saved secret even when switched on", async () => {
    keySecrets("sk_test_paystack", null);
    await expect(enabledMethods(makePriv({ display_mode: "both" }), "USD")).resolves.toEqual(["paystack"]);
  });

  it("blocks paid booking when display_mode points at a disabled gateway", async () => {
    // flutterwave is on and keyed, but the mode restricts to paystack which is off:
    // misconfiguration must not silently fall back to the other gateway.
    await expect(
      enabledMethods(makePriv({ paystack: false, flutterwave: true, display_mode: "paystack_only" }), "NGN"),
    ).resolves.toEqual([]);
  });

  it("falls back to the usable gateway when display_mode is both", async () => {
    keySecrets(null, "FLWSECK-test");
    await expect(enabledMethods(makePriv({ display_mode: "both" }), "NGN")).resolves.toEqual(["flutterwave"]);
  });
});
