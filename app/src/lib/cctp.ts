// Cross-chain deposits with Circle CCTP v2: USDC burned on an EVM chain is minted on Stellar
// and handed straight to the deal's Trustless Work escrow.
//
// The burn names Circle's CctpForwarder as both mint recipient and destination caller, with
// the escrow contract as forwardRecipient in the hook data. Once Circle attests the burn,
// anyone may call mint_and_forward(message, attestation) on Stellar: it mints the USDC to the
// forwarder and transfers it to the escrow in the same invocation. The escrow counts any USDC
// it holds as funded, so no Stellar account is needed on the paying side.
//
// Reference: developers.circle.com/cctp/references/stellar

import { StrKey } from "@stellar/stellar-sdk";
import type { Chain } from "viem";
import { arcTestnet, baseSepolia, sepolia } from "viem/chains";
import { Buffer } from "buffer";

export const STELLAR_DOMAIN = 27;
export const IRIS_URL = "https://iris-api-sandbox.circle.com";

/** Circle's Stellar testnet CCTP contracts. */
export const STELLAR_CCTP = {
  forwarder: "CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ",
  messageTransmitter: "CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY",
  tokenMessengerMinter: "CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP",
} as const;

/** TokenMessengerV2: the same address on every EVM testnet. */
export const TOKEN_MESSENGER = "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA" as const;

/** Fast Transfer: attested after soft finality, in seconds rather than minutes. */
export const FAST_FINALITY = 1000;

export interface SourceChain {
  key: string;
  name: string;
  domain: number;
  chain: Chain;
  usdc: `0x${string}`;
  explorer: string;
  /** Where to get test USDC (and gas, if not paid in USDC). */
  gasNote: string;
}

export const SOURCE_CHAINS: SourceChain[] = [
  {
    key: "arc",
    name: "Arc Testnet",
    domain: 26,
    chain: arcTestnet,
    usdc: "0x3600000000000000000000000000000000000000",
    explorer: arcTestnet.blockExplorers.default.url,
    gasNote: "Gas is paid in USDC.",
  },
  {
    key: "base",
    name: "Base Sepolia",
    domain: 6,
    chain: baseSepolia,
    usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    explorer: baseSepolia.blockExplorers.default.url,
    gasNote: "Needs Base Sepolia ETH for gas.",
  },
  {
    key: "sepolia",
    name: "Ethereum Sepolia",
    domain: 0,
    chain: sepolia,
    usdc: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
    explorer: sepolia.blockExplorers.default.url,
    gasNote: "Needs Sepolia ETH for gas.",
  },
];

export const sourceChain = (key: string) => SOURCE_CHAINS.find((c) => c.key === key);
export const chainByDomain = (domain: number) => SOURCE_CHAINS.find((c) => c.domain === domain);

// ---------------------------------------------------------------- encoding

const hex = (b: Uint8Array) => `0x${Buffer.from(b).toString("hex")}` as `0x${string}`;

/** A Stellar contract address as the 32-byte value CCTP messages carry. */
export const contractToBytes32 = (strkey: string) => hex(StrKey.decodeContract(strkey));

/**
 * Hook data that tells CctpForwarder where to send the minted USDC:
 * 24 zero bytes, u32 version 0, u32 length, then the recipient strkey as UTF-8.
 */
export function forwarderHookData(recipient: string): `0x${string}` {
  const ok =
    StrKey.isValidContract(recipient) ||
    StrKey.isValidEd25519PublicKey(recipient) ||
    StrKey.isValidMed25519PublicKey(recipient);
  if (!ok) throw new Error(`Not a Stellar address: ${recipient}`);
  const r = Buffer.from(recipient, "utf8");
  const out = Buffer.alloc(32 + r.length);
  out.writeUInt32BE(0, 24);
  out.writeUInt32BE(r.length, 28);
  r.copy(out, 32);
  return hex(out);
}

/** CCTP amounts use 6 decimals; Stellar USDC has 7 and scales the minted amount by 10. */
export const toCctpUnits = (usdc: number) => BigInt(Math.ceil(+(usdc * 1e6).toFixed(1)));
export const fromCctpUnits = (units: bigint) => Number(units) / 1e6;

export interface BurnPlan {
  /** Burned on the source chain (6 decimals). */
  amount: bigint;
  /** Most the attester may keep for a Fast Transfer. */
  maxFee: bigint;
  /** What reaches the escrow at the very least. */
  minted: bigint;
  feeBps: number;
}

/**
 * Burns enough that the escrow receives at least `need` USDC after the Fast Transfer fee.
 * Arc Testnet charges none, so there it is exact.
 */
export function planBurn(need: number, feeBps: number): BurnPlan {
  const minted = toCctpUnits(need);
  if (feeBps <= 0) return { amount: minted, maxFee: 0n, minted, feeBps: 0 };
  const scale = 1_000_000n;
  const keep = scale - BigInt(Math.ceil((feeBps / 10_000) * Number(scale)));
  const amount = (minted * scale + keep - 1n) / keep + 1n;
  return { amount, maxFee: amount - minted, minted, feeBps };
}

/** Fast Transfer fee in basis points for a route to Stellar, from Circle's API. */
export async function fastFeeBps(sourceDomain: number): Promise<number> {
  const res = await fetch(`${IRIS_URL}/v2/burn/USDC/fees/${sourceDomain}/${STELLAR_DOMAIN}`);
  if (!res.ok) throw new Error(`Circle fee lookup failed (HTTP ${res.status}).`);
  const rows = (await res.json()) as { finalityThreshold: number; minimumFee: number }[];
  return rows.find((r) => r.finalityThreshold === FAST_FINALITY)?.minimumFee ?? 0;
}

// ---------------------------------------------------------------- messages

export interface Attested {
  message: `0x${string}`;
  attestation: `0x${string}`;
}

/** Circle's attestation for a burn, or null while it is still pending. */
export async function fetchAttestation(sourceDomain: number, txHash: string): Promise<Attested | null> {
  const res = await fetch(`${IRIS_URL}/v2/messages/${sourceDomain}?transactionHash=${txHash}`, { cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Circle attestation lookup failed (HTTP ${res.status}).`);
  const body = (await res.json()) as { messages?: { message: string; attestation: string; status: string }[] };
  const m = body.messages?.[0];
  if (!m || m.status !== "complete" || !m.attestation?.startsWith("0x")) return null;
  return { message: m.message as `0x${string}`, attestation: m.attestation as `0x${string}` };
}

export interface ParsedMessage {
  sourceDomain: number;
  destinationDomain: number;
  nonce: Buffer;
  recipient: Buffer;
  destinationCaller: Buffer;
  mintRecipient: Buffer;
  /** 6 decimals, before the fee. */
  amount: bigint;
  feeExecuted: bigint;
  forwardRecipient: string | null;
}

const u32 = (b: Buffer, at: number) => b.readUInt32BE(at);
const u256 = (b: Buffer, at: number) => BigInt(`0x${b.subarray(at, at + 32).toString("hex")}`);

/** Reads a CCTP v2 message carrying a burn (MessageV2 header + BurnMessageV2 body). */
export function parseMessage(message: string): ParsedMessage {
  const b = Buffer.from(message.replace(/^0x/, ""), "hex");
  if (b.length < 148 + 228) throw new Error("Not a CCTP burn message.");
  const body = b.subarray(148);
  const hook = body.subarray(228);
  let forwardRecipient: string | null = null;
  if (hook.length >= 32) {
    const len = u32(hook, 28);
    if (hook.length >= 32 + len) forwardRecipient = hook.subarray(32, 32 + len).toString("utf8");
  }
  return {
    sourceDomain: u32(b, 4),
    destinationDomain: u32(b, 8),
    nonce: b.subarray(12, 44),
    recipient: b.subarray(76, 108),
    destinationCaller: b.subarray(108, 140),
    mintRecipient: body.subarray(36, 68),
    amount: u256(body, 68),
    feeExecuted: u256(body, 164),
    forwardRecipient,
  };
}

// ---------------------------------------------------------------- EVM ABIs

export const ERC20_ABI = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "allowance", stateMutability: "view", inputs: [{ name: "o", type: "address" }, { name: "s", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "s", type: "address" }, { name: "v", type: "uint256" }], outputs: [{ type: "bool" }] },
] as const;

export const TOKEN_MESSENGER_ABI = [
  {
    type: "function",
    name: "depositForBurnWithHook",
    stateMutability: "nonpayable",
    inputs: [
      { name: "amount", type: "uint256" },
      { name: "destinationDomain", type: "uint32" },
      { name: "mintRecipient", type: "bytes32" },
      { name: "burnToken", type: "address" },
      { name: "destinationCaller", type: "bytes32" },
      { name: "maxFee", type: "uint256" },
      { name: "minFinalityThreshold", type: "uint32" },
      { name: "hookData", type: "bytes" },
    ],
    outputs: [],
  },
] as const;

/** Arguments for depositForBurnWithHook that send `plan.amount` to a Stellar escrow. */
export function burnArgs(chain: SourceChain, plan: BurnPlan, escrow: string) {
  const forwarder = contractToBytes32(STELLAR_CCTP.forwarder);
  return [
    plan.amount,
    STELLAR_DOMAIN,
    forwarder,
    chain.usdc,
    forwarder,
    plan.maxFee,
    FAST_FINALITY,
    forwarderHookData(escrow),
  ] as const;
}
