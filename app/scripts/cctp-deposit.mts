/**
 * Funds a deal's escrow from an EVM testnet with Circle CCTP: burn USDC there, wait for
 * Circle's attestation, then let the app's relayer mint it on Stellar into the escrow.
 *
 *   cd app && npm run dev                          # the relay runs in the app (/api/cctp/relay)
 *   npm run cctp -- <deal id> [arc|base|sepolia] [usdc]   # in a second terminal
 *
 * Pays with CCTP_DEMO_EVM_KEY from app/.env.local. That wallet needs test USDC on the source
 * chain (faucet.circle.com) and, except on Arc where gas is USDC, some ETH for gas.
 * Sends what the escrow is still missing, or the given USDC amount if less. Testnet only.
 */

import { createPublicClient, createWalletClient, formatUnits, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";

process.loadEnvFile(".env.local");
const APP_URL = process.env.SEED_APP_URL ?? "http://localhost:3000"; // where `npm run dev` serves the app
const nodeFetch = globalThis.fetch;
globalThis.fetch = (input, init) =>
  nodeFetch(typeof input === "string" && input.startsWith("/") ? APP_URL + input : input, init);

const { getDeal } = await import("../src/lib/trato");
const escrow = await import("../src/lib/escrow");
const cctp = await import("../src/lib/cctp");

const [dealArg, chainArg = "arc", amountArg] = process.argv.slice(2);
if (!dealArg) throw new Error("Usage: npm run cctp -- <deal id> [arc|base|sepolia] [usdc]");
const source = cctp.sourceChain(chainArg);
if (!source) throw new Error(`Unknown chain "${chainArg}". Use one of: ${cctp.SOURCE_CHAINS.map((c) => c.key).join(", ")}.`);
const key = process.env.CCTP_DEMO_EVM_KEY as `0x${string}` | undefined;
if (!key) throw new Error("CCTP_DEMO_EVM_KEY is missing in app/.env.local.");

const account = privateKeyToAccount(key);
const pub = createPublicClient({ chain: source.chain, transport: http() });
const wallet = createWalletClient({ chain: source.chain, transport: http(), account });

const deal = await getDeal(BigInt(dealArg));
if (!deal.escrow) throw new Error(`Deal #${dealArg} has no escrow yet; the seller deploys it after the buyer accepts.`);
const info = await escrow.getEscrow(deal.escrow);
const total = deal.milestones.reduce((s, m) => s + escrow.usdcToNumber(m.usdc_amount), 0);
const missing = +(total - (info?.balance ?? 0)).toFixed(7);
if (missing <= 0) {
  console.log(`Deal #${dealArg}'s escrow is already fully funded.`);
  process.exit(0);
}

const send = amountArg ? Math.min(missing, Number(amountArg)) : missing;
if (!(send > 0)) throw new Error(`Not a USDC amount: ${amountArg}`);
const plan = cctp.planBurn(send, await cctp.fastFeeBps(source.domain));
const usdc = (v: bigint) => `${formatUnits(v, 6)} USDC`;
console.log(`Deal #${dealArg} · escrow ${deal.escrow}`);
console.log(`Missing ${missing} USDC, sending ${send} · burning ${usdc(plan.amount)} on ${source.name} (fast fee ≤ ${usdc(plan.maxFee)}, ${plan.feeBps} bps)`);
console.log(`Payer ${account.address}`);

const balance = await pub.readContract({ address: source.usdc, abi: cctp.ERC20_ABI, functionName: "balanceOf", args: [account.address] });
if (balance < plan.amount) throw new Error(`The payer holds ${usdc(balance)} on ${source.name}; get test USDC at faucet.circle.com.`);

const allowance = await pub.readContract({
  address: source.usdc,
  abi: cctp.ERC20_ABI,
  functionName: "allowance",
  args: [account.address, cctp.TOKEN_MESSENGER],
});
if (allowance < plan.amount) {
  const hash = await wallet.writeContract({ address: source.usdc, abi: cctp.ERC20_ABI, functionName: "approve", args: [cctp.TOKEN_MESSENGER, plan.amount] });
  await pub.waitForTransactionReceipt({ hash });
  console.log(`approve   ${source.explorer}/tx/${hash}`);
}

const burn = await wallet.writeContract({
  address: cctp.TOKEN_MESSENGER,
  abi: cctp.TOKEN_MESSENGER_ABI,
  functionName: "depositForBurnWithHook",
  args: cctp.burnArgs(source, plan, deal.escrow),
});
await pub.waitForTransactionReceipt({ hash: burn });
console.log(`burn      ${source.explorer}/tx/${burn}`);

const started = Date.now();
for (;;) {
  const res = await fetch("/api/cctp/relay", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sourceDomain: source.domain, txHash: burn }),
  });
  const body = (await res.json()) as { status?: string; message?: string; hash?: string; amount?: number };
  if (!res.ok) throw new Error(body.message ?? `Relay failed (HTTP ${res.status}).`);
  if (body.status === "minted") {
    console.log(`mint      https://stellar.expert/explorer/testnet/tx/${body.hash ?? "(already minted)"}`);
    console.log(`Done in ${Math.round((Date.now() - started) / 1000)} s: ${body.amount} USDC is in deal #${dealArg}'s escrow.`);
    break;
  }
  process.stdout.write(".");
  await new Promise((r) => setTimeout(r, 4000));
}
