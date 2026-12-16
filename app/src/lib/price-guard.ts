import { Client, type CurrencyGuard, type PegStatus } from "@/contracts/price-guard";
import { CONTRACTS, NETWORK } from "./config";

export type { CurrencyGuard, PegStatus };

let reader: Client | null = null;

function client(): Client {
  reader ??= new Client({ contractId: CONTRACTS.priceGuard, networkPassphrase: NETWORK.passphrase, rpcUrl: NETWORK.rpcUrl });
  return reader;
}

/** USDC peg as the guard sees it now (Chainlink + RedStone). Simulated, never fails on-chain. */
export async function getPeg(): Promise<PegStatus> {
  const tx = await client().peg();
  if (!tx.result) throw new Error("Peg status unavailable.");
  return tx.result;
}

/** The guard's rule for a currency, or null when it has none. */
export async function getGuardRule(currency: string): Promise<CurrencyGuard | null> {
  const tx = await client().guard({ currency });
  return tx.result ?? null;
}

export type PythPreview =
  | { state: "ok"; usdPerUnit: number; marketOpen: boolean }
  | { state: "unconfigured" }
  | { state: "error"; message: string };

/**
 * Pyth's current price for `currency` as USD per unit, from the same signed update the deal
 * would carry. For preview only: the contract re-checks a fresh update when the deal is signed.
 */
export async function previewPyth(currency: string, inverted: boolean): Promise<PythPreview> {
  const res = await fetch(`/api/pyth/${encodeURIComponent(currency)}`, { cache: "no-store" });
  const body = (await res.json().catch(() => null)) as {
    message?: string;
    parsed?: { priceFeeds?: { price?: string; exponent?: number; marketSession?: string }[] } | null;
  } | null;
  if (res.status === 503) return { state: "unconfigured" };
  const feed = body?.parsed?.priceFeeds?.[0];
  if (!res.ok || !feed?.price || feed.exponent === undefined)
    return { state: "error", message: body?.message ?? "Could not get a price from Pyth." };
  const value = Number(feed.price) * 10 ** feed.exponent;
  return {
    state: "ok",
    usdPerUnit: inverted ? 1 / value : value,
    marketOpen: feed.marketSession === undefined || feed.marketSession.toLowerCase() !== "closed",
  };
}

/** `|a - b| / a` in basis points, rounded up like the contract. */
export function deviationBps(a: number, b: number): number {
  return Math.ceil((Math.abs(a - b) / a) * 10_000);
}
