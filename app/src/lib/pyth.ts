import { Buffer } from "buffer";

/**
 * Pyth Pro feed ids of the currencies the price guard cross-checks (USD/XXX quotes).
 * Mirrors the guard's on-chain config (deployments/testnet.json). CLP, COP and PEN are
 * "coming soon" on Pyth, so their rate comes from Reflector alone.
 */
export const PYTH_FEEDS: Record<string, number> = {
  TRY: 1518,
  BRL: 1506,
  MXN: 341,
  ARS: 2582,
};

export function isCrossChecked(currency: string): boolean {
  return currency in PYTH_FEEDS;
}

/**
 * Fetches a fresh signed Pyth Pro update for `currency` through Trato's server (which holds
 * the API key). Returns `undefined` for currencies Pyth does not quote. Call it right before
 * building the transaction: the price guard accepts updates signed within the last minutes.
 */
export async function fetchPythUpdate(currency: string): Promise<Buffer | undefined> {
  if (!isCrossChecked(currency)) return undefined;
  const res = await fetch(`/api/pyth/${encodeURIComponent(currency)}`, { cache: "no-store" });
  const body = (await res.json().catch(() => null)) as { data?: string; message?: string } | null;
  if (!res.ok || !body?.data) throw new Error(body?.message ?? "Could not get a signed price from Pyth.");
  return Buffer.from(body.data, "hex");
}
