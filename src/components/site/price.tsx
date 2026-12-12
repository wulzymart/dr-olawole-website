"use client";

import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { formatMoney, priceFor } from "@/lib/money";
import type { Currency, Service } from "@/lib/types";

const CurrencyContext = createContext<Currency>("NGN");

// Module-level store: the detected currency is shared by every mount and
// announced to subscribers, so detection never needs setState inside an effect.
let detected: Currency | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function readSnapshot(): Currency {
  if (detected) return detected;
  try {
    const cached = sessionStorage.getItem("currency");
    if (cached === "NGN" || cached === "USD") return cached;
  } catch {}
  return "NGN";
}

function serverSnapshot(): Currency {
  return "NGN";
}

function publish(currency: Currency) {
  detected = currency;
  try {
    sessionStorage.setItem("currency", currency);
  } catch {}
  for (const listener of listeners) listener();
}

/**
 * Detects the visitor's currency once from their location (see /api/geo)
 * and shares it with every <Price />. Pages stay statically cached; the
 * naira price renders first and switches to dollars only for visitors
 * outside Nigeria.
 */
export function CurrencyProvider({ children }: { children: ReactNode }) {
  const currency = useSyncExternalStore(subscribe, readSnapshot, serverSnapshot);

  useEffect(() => {
    if (detected) return;
    try {
      const cached = sessionStorage.getItem("currency");
      if (cached === "NGN" || cached === "USD") {
        publish(cached);
        return;
      }
    } catch {}
    let cancelled = false;
    fetch("/api/geo", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { currency: Currency }) => {
        if (!cancelled) publish(d.currency);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  return <CurrencyContext.Provider value={currency}>{children}</CurrencyContext.Provider>;
}

export function useCurrency() {
  return useContext(CurrencyContext);
}

export function Price({ service }: { service: Pick<Service, "price_ngn_kobo" | "price_usd_cents"> }) {
  const currency = useCurrency();
  const p = priceFor(service, currency);
  return <span className="tabular-nums">{formatMoney(p.minor, p.currency)}</span>;
}
