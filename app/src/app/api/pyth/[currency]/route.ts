// Server-side fetch of a signed Pyth Pro price update for the price guard.
// The API key stays on the server (PYTH_API_KEY); the browser receives only the signed
// update bytes, which the price guard verifies on-chain against Pyth's verifier contract.

import { PYTH_FEEDS } from "@/lib/pyth";

const BASE = process.env.PYTH_PRO_API_URL ?? "https://pyth-lazer.dourolabs.app/v1";

type Ctx = { params: Promise<{ currency: string }> };

interface LatestPrice {
  leEcdsa?: { data: string; encoding: string };
  parsed?: { timestampUs: string; priceFeeds: { priceFeedId: number; price?: string; exponent?: number; marketSession?: string }[] };
}

function failed(message: string, status: number) {
  return Response.json({ message }, { status });
}

export async function GET(_request: Request, { params }: Ctx) {
  const currency = (await params).currency.toUpperCase();
  const feed = PYTH_FEEDS[currency];
  if (feed === undefined) return failed(`${currency} is not cross-checked against Pyth.`, 404);

  const key = process.env.PYTH_API_KEY?.trim();
  if (!key)
    return failed("Pyth Pro is not configured: PYTH_API_KEY is missing on the server. Add it to app/.env.local and restart the dev server.", 503);

  let res: Response;
  try {
    res = await fetch(`${BASE}/latest_price`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        channel: "fixed_rate@200ms",
        formats: ["leEcdsa"], // the signature format Soroban can verify
        properties: ["price", "exponent", "marketSession", "feedUpdateTimestamp"],
        priceFeedIds: [feed],
        jsonBinaryEncoding: "hex",
        parsed: true,
      }),
      cache: "no-store",
    });
  } catch (e) {
    return failed(`Pyth Pro unreachable: ${e instanceof Error ? e.message : e}`, 502);
  }
  if (!res.ok) return failed(`Pyth Pro answered ${res.status}: ${(await res.text()).slice(0, 200)}`, 502);

  const body = (await res.json()) as LatestPrice;
  if (!body.leEcdsa?.data) return failed("Pyth Pro returned no signed update.", 502);
  return Response.json({ data: body.leEcdsa.data, parsed: body.parsed ?? null }, { headers: { "Cache-Control": "no-store" } });
}
