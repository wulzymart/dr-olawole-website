import { NextResponse } from "next/server";
import { currencyFromRequest } from "@/lib/geo";

// Tells the browser which currency to show, based on the visitor's location.
export async function GET(request: Request) {
  return NextResponse.json(
    { currency: await currencyFromRequest(request) },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
