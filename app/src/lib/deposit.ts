// Per-deal deposit addresses with muxed contract addresses (CAP-84, Protocol 30).
//
// A deal's deposit address is its Trustless Work escrow muxed with the deal id: W… = escrow
// contract + u64 id. The USDC contract credits the escrow itself, so the money never passes
// through Trato or anyone else, and its transfer event carries `to_muxed_id`, which ties the
// payment to the deal. Anyone can pay it from a Stellar wallet: a financier, a parent company,
// the buyer's bank. The address also decodes back to its escrow and deal, so a payer can check
// an address they were sent before paying it.
//
// Only Soroban transfers can target W addresses: classic payments and exchange withdrawals
// cannot (their destination type has no contract form).

import { Address, Contract, StrKey, TransactionBuilder, nativeToScVal, rpc } from "@stellar/stellar-sdk";
import type { SignTransaction } from "@stellar/stellar-sdk/contract";
import { NETWORK, USDC } from "./config";
import { usdcStatus } from "./usdc";
import { getDeal, type Deal } from "./trato";

/** The deal's deposit address: its escrow muxed with the deal id. */
export function depositAddress(escrow: string, dealId: bigint): string {
  const raw = new Uint8Array(40);
  raw.set(StrKey.decodeContract(escrow), 0);
  new DataView(raw.buffer).setBigUint64(32, dealId, false);
  return StrKey.encodeMuxedContract(raw as Parameters<typeof StrKey.encodeMuxedContract>[0]);
}

/** Splits a W… address into the contract it credits and its 64-bit id. */
export function parseDepositAddress(w: string): { escrow: string; id: bigint } | null {
  const s = w.trim();
  if (!StrKey.isValidMuxedContract(s)) return null;
  const raw = StrKey.decodeMuxedContract(s);
  return {
    escrow: StrKey.encodeContract(raw.subarray(0, 32) as Parameters<typeof StrKey.encodeContract>[0]),
    id: new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getBigUint64(32, false),
  };
}

export type AddressCheck =
  | { kind: "invalid" }
  | { kind: "unknown"; escrow: string; id: bigint }
  | { kind: "mismatch"; escrow: string; id: bigint; deal: Deal }
  | { kind: "ok"; deal: Deal };

/** Whether a W… address really is the deposit address of a Trato deal. */
export async function checkDepositAddress(w: string): Promise<AddressCheck> {
  const parsed = parseDepositAddress(w);
  if (!parsed) return { kind: "invalid" };
  let deal: Deal;
  try {
    deal = await getDeal(parsed.id);
  } catch {
    return { kind: "unknown", ...parsed };
  }
  return deal.escrow === parsed.escrow ? { kind: "ok", deal } : { kind: "mismatch", ...parsed, deal };
}

/** Pays USDC to a deposit address from any Stellar account; returns the transaction hash. */
export async function payDepositAddress(from: string, w: string, usdc: number, sign: SignTransaction): Promise<string> {
  if (!parseDepositAddress(w)) throw new Error("Not a deposit address.");
  const status = await usdcStatus(from);
  if (!status.hasTrustline || status.usdc + 1e-7 < usdc) throw new Error("This account does not hold enough USDC.");

  const s = new rpc.Server(NETWORK.rpcUrl);
  const units = BigInt(Math.round(usdc * 1e7));
  const op = new Contract(USDC.contract).call(
    "transfer",
    new Address(from).toScVal(),
    Address.fromString(w).toScVal(),
    nativeToScVal(units, { type: "i128" }),
  );
  const tx = new TransactionBuilder(await s.getAccount(from), { fee: "1000000", networkPassphrase: NETWORK.passphrase })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const sim = await s.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  const { signedTxXdr } = await sign(rpc.assembleTransaction(tx, sim).build().toXDR(), {
    networkPassphrase: NETWORK.passphrase,
    address: from,
  });
  const sent = await s.sendTransaction(TransactionBuilder.fromXDR(signedTxXdr, NETWORK.passphrase));
  if (sent.status === "ERROR") throw new Error("The network rejected the payment.");
  const done = await s.pollTransaction(sent.hash, { attempts: 40 });
  if (done.status !== "SUCCESS") throw new Error(`The payment ended as ${done.status}.`);
  return sent.hash;
}
