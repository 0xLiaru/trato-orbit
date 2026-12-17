import { Client, type Deal, type MilestoneInput, type Quote } from "@/contracts/trato";
import type { AssembledTransaction, SignTransaction } from "@stellar/stellar-sdk/contract";
import { CONTRACTS, NETWORK } from "./config";

export type { Deal, Quote, MilestoneInput };
export type DealStatusTag = Deal["status"]["tag"];

const baseOptions = {
  contractId: CONTRACTS.trato,
  networkPassphrase: NETWORK.passphrase,
  rpcUrl: NETWORK.rpcUrl,
};

let reader: Client | null = null;

/** Read-only client: calls are simulated, nothing is signed or sent. */
export function readClient(): Client {
  reader ??= new Client(baseOptions);
  return reader;
}

/** Client that signs with the connected wallet. */
export function writeClient(publicKey: string, signTransaction: SignTransaction): Client {
  return new Client({ ...baseOptions, publicKey, signTransaction });
}

export async function getDeal(id: bigint): Promise<Deal> {
  const tx = await readClient().get_deal({ deal_id: id });
  // A failed simulation (no such deal) comes back as { error } rather than a throw.
  const deal = tx.result as Deal | { error?: unknown };
  if (!deal || "error" in deal || !("id" in deal)) throw new Error("Deal not found.");
  return deal;
}

export async function dealCount(): Promise<bigint> {
  const tx = await readClient().deal_count();
  return BigInt(tx.result);
}

export async function getQuote(currency: string, invoiceAmount: bigint): Promise<Quote> {
  const tx = await readClient().quote({ currency, invoice_amount: invoiceAmount });
  // A failed simulation (e.g. a stale price) leaves `result` empty instead of throwing.
  const sim = tx.simulation as { error?: string } | undefined;
  if (sim?.error) throw new Error(sim.error);
  const q = tx.result as Quote | undefined;
  if (!q || q.rate === undefined) throw new Error("Quote unavailable.");
  return q;
}

/** Loads the latest `limit` deals, newest first. */
export async function listDeals(limit = 50): Promise<Deal[]> {
  const count = Number(await dealCount());
  const ids = Array.from({ length: Math.min(count, limit) }, (_, i) => BigInt(count - i));
  const deals = await Promise.all(ids.map((id) => getDeal(id).catch(() => null)));
  return deals.filter((d): d is Deal => d !== null);
}

export interface SentResult<T> {
  result: T;
  hash?: string;
}

/** Signs and submits a prepared contract call, returning its result and tx hash. */
export async function submit<T>(tx: AssembledTransaction<T>): Promise<SentResult<T>> {
  const sent = await tx.signAndSend();
  return { result: sent.result, hash: sent.sendTransactionResponse?.hash };
}

const ERROR_TEXT: Record<number, string> = {
  1: "This currency is not supported.",
  2: "No exchange rate is available for this currency right now.",
  3: "The exchange rate is stale. The oracle has not been updated recently; try again in a few minutes.",
  4: "The amount is not valid.",
  5: "Milestones must be named and their shares must add up to 100%.",
  6: "Seller, buyer and arbiter must be three different accounts.",
  7: "Quote validity must be between 5 minutes and 7 days.",
  8: "Deal not found.",
  9: "This action is not available in the deal's current status.",
  10: "The locked quote has expired. The seller needs to re-quote at the current rate.",
  11: "The current quote is still valid; re-quote is possible only after it expires.",
  12: "Milestone not found.",
  13: "Only the seller or the buyer of this deal can do this.",
  14: "The amount is too large.",
  15: "This currency has no price guard rule yet.",
  16: "This currency is cross-checked against Pyth, but no signed Pyth price was sent.",
  17: "The signed Pyth price was rejected by Pyth's verifier.",
  18: "The signed Pyth price is too old. Try again; a fresh one is fetched each time.",
  19: "Reflector and Pyth disagree on this rate by more than the allowed limit, so it was not locked. Try again in a few minutes.",
  20: "USDC is trading off its $1 peg, so new rates are not locked until it recovers.",
  21: "The USDC price could not be confirmed by enough sources right now.",
  22: "The price guard is unavailable right now.",
};

/** Turns contract, wallet and RPC errors into a sentence a user can act on. */
export function describeError(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  const m = text.match(/Error\(Contract, #(\d+)\)/);
  if (m) return ERROR_TEXT[Number(m[1])] ?? `Contract error #${m[1]}.`;
  if (/User declined|rejected|denied/i.test(text)) return "The signature request was declined in the wallet.";
  if (/insufficient|underfunded|op_underfunded/i.test(text)) return "The account does not have enough XLM to pay the network fee.";
  if (/not found|Account not found/i.test(text) && /account/i.test(text))
    return "This account does not exist on testnet yet. Fund it with Friendbot first.";
  return text.length > 300 ? text.slice(0, 300) + "…" : text;
}

export const STATUS_LABEL: Record<DealStatusTag, string> = {
  Proposed: "Waiting for buyer",
  Accepted: "Accepted · awaiting escrow",
  Active: "In progress",
  Completed: "Completed",
  Cancelled: "Cancelled",
};
