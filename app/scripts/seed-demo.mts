/**
 * Seeds the demo deals on the Trato Orbit testnet contract.
 *
 *   cd app && npm run dev            # the script uses the app's /api/tw and /api/pyth routes
 *   npm run seed                     # in a second terminal
 *
 * Every deal is found by its reference and moved forward only as far as its scenario says,
 * so the script can be run again at any time: finished scenarios are left alone, and a run
 * that stopped halfway continues where it stopped. Scenarios in TRY, BRL, MXN and ARS need
 * PYTH_API_KEY (the price guard cross-checks them against Pyth) and are skipped without it.
 *
 * Signs with the demo accounts in NEXT_PUBLIC_DEV_ACCOUNTS (app/.env.local). Testnet only.
 */

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Asset, BASE_FEE, Horizon, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { basicNodeSigner, type SignTransaction } from "@stellar/stellar-sdk/contract";
import { Buffer } from "buffer";

process.loadEnvFile(".env.local");
const APP_URL = process.env.SEED_APP_URL ?? "http://localhost:3000"; // where `npm run dev` serves the app

// The app's helpers call its own API routes with relative URLs; point them at the dev server.
const nodeFetch = globalThis.fetch;
globalThis.fetch = (input, init) =>
  nodeFetch(typeof input === "string" && input.startsWith("/") ? APP_URL + input : input, init);

const { HORIZON_URL, NETWORK, USDC, DEFAULT_ARBITER } = await import("../src/lib/config");
const { listDeals, getDeal, writeClient, submit, describeError } = await import("../src/lib/trato");
const { fetchPythUpdate, isCrossChecked } = await import("../src/lib/pyth");
const escrow = await import("../src/lib/escrow");
type Deal = Awaited<ReturnType<typeof getDeal>>;

// ---------------------------------------------------------------- accounts

const accounts = new Map<string, Keypair>();
for (const entry of (process.env.NEXT_PUBLIC_DEV_ACCOUNTS ?? "").split(",")) {
  const [label, secret] = entry.split(":").map((s) => s?.trim());
  if (label && secret) accounts.set(label, Keypair.fromSecret(secret));
}
function account(label: string): { address: string; sign: SignTransaction } {
  const kp = accounts.get(label);
  if (!kp) throw new Error(`NEXT_PUBLIC_DEV_ACCOUNTS has no "${label}" account.`);
  return { address: kp.publicKey(), sign: basicNodeSigner(kp, NETWORK.passphrase).signTransaction };
}
const seller = account("seller");
const buyer = account("buyer");
const arbiter = account("arbiter");
if (arbiter.address !== DEFAULT_ARBITER.address) throw new Error("The arbiter demo account is not the default arbiter.");

// ---------------------------------------------------------------- scenarios

type Stage = "pending" | "released" | "resolved-50-50";

interface Scenario {
  reference: string;
  currency: string;
  /** Invoice amount in major units (e.g. 500000 for 500,000.00 TRY). */
  amount: number;
  milestones: [title: string, bps: number][];
  quoteTtl: number;
  target: "Proposed" | "Accepted" | "Active" | "Completed" | "Cancelled";
  /** Active/Completed deals: where each milestone ends up in the escrow. */
  stages?: Stage[];
  /** Active deals: leave the escrow unfunded (it is funded cross-chain with `npm run cctp`). */
  unfunded?: boolean;
  /** Milestone index -> demo document stamped on-chain before it is marked delivered. */
  documents?: Record<number, string>;
}

const DAY = 86_400;

const SCENARIOS: Scenario[] = [
  {
    reference: "INV-2026-014 / 20 t dried apricots, Malatya to Sao Paulo",
    currency: "TRY",
    amount: 500_000,
    milestones: [["Shipment (bill of lading)", 3000], ["Delivery confirmed", 7000]],
    quoteTtl: DAY,
    target: "Completed",
    stages: ["released", "resolved-50-50"],
  },
  {
    reference: "INV-BR-2026-0412 / 18 t green coffee, Santos to Istanbul",
    currency: "BRL",
    amount: 574_000,
    milestones: [["Order confirmed (proforma)", 2000], ["Loaded at Santos (bill of lading)", 3000], ["Customs cleared in Istanbul", 5000]],
    quoteTtl: 7 * DAY,
    target: "Proposed",
  },
  {
    reference: "INV-MX-0087 / 2 reefer containers of Hass avocados, Michoacan to Mersin",
    currency: "MXN",
    amount: 1_480_000,
    milestones: [["Shipped (bill of lading)", 4000], ["Delivered and inspected", 6000]],
    quoteTtl: 7 * DAY,
    target: "Accepted",
  },
  {
    reference: "INV-AR-1120 / 1 container of Malbec wine, Mendoza to Izmir",
    currency: "ARS",
    amount: 68_000_000,
    milestones: [["Delivered to Izmir warehouse", 10000]],
    quoteTtl: DAY,
    target: "Cancelled",
  },
  {
    reference: "PO-CO-3391 / trial air shipment of fresh-cut roses, Bogota to Istanbul",
    currency: "COP",
    amount: 10_500_000,
    milestones: [["Air waybill issued", 5000], ["Received in Istanbul", 5000]],
    quoteTtl: DAY,
    target: "Active",
    stages: ["released", "pending"],
    documents: { 0: "public/demo/air-waybill-PO-CO-3391.txt" },
  },
  {
    reference: "INV-CO-2026-031 / 2 t specialty coffee, Medellin to Istanbul",
    currency: "COP",
    amount: 15_000_000,
    milestones: [["Shipment (bill of lading)", 3000], ["Delivery confirmed", 7000]],
    quoteTtl: DAY,
    target: "Completed",
    stages: ["released", "released"],
  },
  {
    reference: "INV-CO-2026-044 / 3 kg green coffee samples by air courier, Medellin to Istanbul",
    currency: "COP",
    amount: 25_000,
    milestones: [["Samples received in Istanbul", 10000]],
    quoteTtl: DAY,
    target: "Active",
    unfunded: true,
  },
  {
    reference: "INV-CO-2026-045 / 2 kg cacao nib samples by air courier, Tumaco to Istanbul",
    currency: "COP",
    amount: 20_000,
    milestones: [["Samples received in Istanbul", 10000]],
    quoteTtl: DAY,
    target: "Active",
    unfunded: true,
  },
  {
    reference: "INV-CL-0001 / 20 t frozen salmon fillets, Puerto Montt to Istanbul",
    currency: "CLP",
    amount: 52_000_000,
    milestones: [["Shipment (bill of lading)", 3000], ["Delivery confirmed", 7000]],
    quoteTtl: 7 * DAY,
    target: "Accepted",
  },
  {
    reference: "INV-PE-0001 / 25 t organic quinoa, Callao to Istanbul",
    currency: "PEN",
    amount: 500_000,
    milestones: [["Shipment (bill of lading)", 3000], ["Delivery confirmed", 7000]],
    quoteTtl: DAY,
    target: "Proposed",
  },
  {
    reference: "INV-CL-0907 / 12 t fresh cherries, Rancagua to Istanbul",
    currency: "CLP",
    amount: 30_000_000,
    milestones: [["Shipped (bill of lading)", 3000], ["Cold-chain delivery confirmed", 7000]],
    quoteTtl: DAY,
    target: "Cancelled",
  },
];

// ---------------------------------------------------------------- steps

const log = (deal: Deal | null, msg: string) => console.log(`  ${deal ? `#${deal.id}` : "  "} ${msg}`);

async function contractCall<T>(
  who: { address: string; sign: SignTransaction },
  build: (c: ReturnType<typeof writeClient>) => Promise<Parameters<typeof submit<T>>[0]>,
) {
  return submit<T>(await build(writeClient(who.address, who.sign)));
}

async function findOrCreate(s: Scenario, existing: Deal[]): Promise<Deal> {
  const found = existing.find((d) => d.reference === s.reference && d.seller === seller.address);
  if (found) return found;
  const { result } = await contractCall(seller, async (c) =>
    c.create_deal({
      seller: seller.address,
      buyer: buyer.address,
      arbiter: arbiter.address,
      currency: s.currency,
      invoice_amount: BigInt(Math.round(s.amount * 100)),
      milestones: s.milestones.map(([title, bps]) => ({ title, bps })),
      reference: s.reference,
      quote_ttl: BigInt(s.quoteTtl),
      pyth_update: await fetchPythUpdate(s.currency),
    }),
  );
  const deal = await getDeal(result);
  log(deal, `created, ${s.currency} rate locked`);
  return deal;
}

const horizon = new Horizon.Server(HORIZON_URL);
const usdc = new Asset(USDC.code, USDC.issuer);

async function usdcBalance(address: string): Promise<number> {
  const acc = await horizon.loadAccount(address);
  const line = acc.balances.find((b) => "asset_code" in b && b.asset_code === USDC.code && "asset_issuer" in b && b.asset_issuer === USDC.issuer);
  return Number(line?.balance ?? 0);
}

/** Tops the buyer up from the seller's test USDC so it can fund the escrow. */
async function ensureBuyerUsdc(need: number) {
  const have = await usdcBalance(buyer.address);
  if (have >= need) return;
  const short = +(need - have + 1).toFixed(7);
  const available = (await usdcBalance(seller.address)) - 1;
  if (available < short) throw new Error(`The buyer needs ${short} more test USDC and the seller has only ${available}.`);
  const acc = await horizon.loadAccount(seller.address);
  const tx = new TransactionBuilder(acc, { fee: BASE_FEE, networkPassphrase: NETWORK.passphrase })
    .addOperation(Operation.payment({ destination: buyer.address, asset: usdc, amount: short.toFixed(7) }))
    .setTimeout(120)
    .build();
  const { signedTxXdr } = await seller.sign(tx.toXDR(), { networkPassphrase: NETWORK.passphrase });
  await horizon.submitTransaction(TransactionBuilder.fromXDR(signedTxXdr, NETWORK.passphrase));
  console.log(`       moved ${short} test USDC from the demo seller to the demo buyer`);
}

async function openEscrow(deal: Deal): Promise<Deal> {
  const id = await escrow.deployEscrow(deal, seller.address, seller.sign);
  log(deal, `escrow deployed ${id}`);
  await contractCall(seller, (c) => c.link_escrow({ deal_id: deal.id, caller: seller.address, escrow: id }));
  log(deal, "escrow linked");
  return getDeal(deal.id);
}

async function fund(deal: Deal, contractId: string) {
  const info = await escrow.getEscrow(contractId);
  const total = deal.milestones.reduce((s, m) => s + escrow.usdcToNumber(m.usdc_amount), 0);
  const missing = +(total - (info?.balance ?? 0)).toFixed(7);
  const released = info?.milestones.some((m) => m.flags?.released || m.flags?.resolved);
  if (missing <= 0 || released) return;
  await ensureBuyerUsdc(missing);
  await escrow.fundEscrow(contractId, missing, buyer.address, buyer.sign);
  log(deal, `escrow funded with ${missing} USDC`);
}

async function stamp(deal: Deal, index: number, path: string): Promise<Deal> {
  const hash = createHash("sha256").update(readFileSync(path)).digest();
  const current = deal.milestones[index].evidence;
  if (current && Buffer.from(current).equals(hash)) return deal;
  await contractCall(seller, (c) => c.submit_evidence({ deal_id: deal.id, milestone: index, hash: Buffer.from(hash) }));
  log(deal, `milestone ${index + 1}: ${path.split("/").pop()} stamped (sha256 ${hash.toString("hex").slice(0, 12)}…)`);
  return getDeal(deal.id);
}

async function advanceMilestone(deal: Deal, contractId: string, index: number, stage: Stage) {
  if (stage === "pending") return;
  const read = async () => escrow.stageOf((await escrow.getEscrow(contractId))!.milestones[index]);
  let now = await read();
  const m = `milestone ${index + 1}`;
  if (now === "pending") {
    const ev = deal.milestones[index].evidence;
    const note = ev ? `sha256:${Buffer.from(ev).toString("hex")} (stamped on Trato deal #${deal.id})` : "Marked delivered in Trato";
    await escrow.markMilestoneDone(contractId, index, note, seller.address, seller.sign);
    log(deal, `${m}: marked delivered`);
    now = "done";
  }
  if (stage === "released") {
    if (now === "done") {
      await escrow.approveMilestone(contractId, index, buyer.address, buyer.sign);
      log(deal, `${m}: approved by the buyer`);
      now = "approved";
    }
    if (now === "approved") {
      await escrow.releaseMilestone(contractId, index, buyer.address, buyer.sign);
      log(deal, `${m}: released to the seller`);
    }
  } else {
    if (now === "done") {
      await escrow.disputeMilestone(contractId, index, buyer.address, buyer.sign);
      log(deal, `${m}: disputed by the buyer`);
      now = "disputed";
    }
    if (now === "disputed") {
      const amount = (await escrow.getEscrow(contractId))!.milestones[index].amount;
      const half = +(amount / 2).toFixed(7);
      await escrow.resolveDispute(
        contractId,
        index,
        arbiter.address,
        [
          { address: seller.address, amount: half },
          { address: buyer.address, amount: +(amount - half).toFixed(7) },
        ],
        arbiter.sign,
      );
      log(deal, `${m}: dispute resolved 50/50 by the arbiter`);
    }
  }
}

const ORDER = ["Proposed", "Accepted", "Active", "Completed"] as const;
const reached = (deal: Deal, status: (typeof ORDER)[number]) =>
  deal.status.tag !== "Cancelled" && ORDER.indexOf(deal.status.tag as (typeof ORDER)[number]) >= ORDER.indexOf(status);

async function run(s: Scenario, existing: Deal[]) {
  console.log(`\n${s.currency} · ${s.reference} → ${s.target}`);
  let deal = await findOrCreate(s, existing);

  if (s.target === "Cancelled") {
    if (deal.status.tag !== "Cancelled") {
      await contractCall(buyer, (c) => c.cancel_deal({ deal_id: deal.id, caller: buyer.address }));
      log(deal, "cancelled by the buyer");
    }
    return;
  }
  if (s.target === "Proposed") return log(deal, "waiting for the buyer");

  if (deal.status.tag === "Proposed") {
    if (Date.now() / 1000 > Number(deal.quote_expires_at)) {
      await contractCall(seller, async (c) => c.requote({ deal_id: deal.id, pyth_update: await fetchPythUpdate(deal.currency) }));
      log(deal, "quote expired; re-quoted at the current rate");
    }
    await contractCall(buyer, (c) => c.accept_deal({ deal_id: deal.id }));
    log(deal, "accepted by the buyer");
    deal = await getDeal(deal.id);
  }
  if (s.target === "Accepted") return;

  if (!reached(deal, "Active")) deal = await openEscrow(deal);
  const contractId = deal.escrow!;
  if (s.unfunded) return log(deal, "escrow open, waiting for a cross-chain deposit (npm run cctp)");
  await fund(deal, contractId);
  for (const [i, path] of Object.entries(s.documents ?? {})) deal = await stamp(deal, Number(i), path);
  for (const [i, stage] of (s.stages ?? []).entries()) await advanceMilestone(deal, contractId, i, stage);

  if (s.target === "Completed" && deal.status.tag !== "Completed") {
    await contractCall(buyer, (c) => c.complete_deal({ deal_id: deal.id }));
    log(deal, "completed by the buyer");
  }
}

// ---------------------------------------------------------------- main

const pythReady = (await nodeFetch(`${APP_URL}/api/pyth/TRY`).catch(() => null))?.status === 200;
if (!(await escrow.escrowConfigured())) throw new Error(`Escrow API not reachable at ${APP_URL}. Start the app (npm run dev) with TRUSTLESS_WORK_API_KEY set.`);
console.log(`Trato demo seed · app ${APP_URL} · Pyth ${pythReady ? "ready" : "not configured (TRY/BRL/MXN/ARS skipped)"}`);

const existing = await listDeals(200);
let failed = 0;
for (const s of SCENARIOS) {
  if (isCrossChecked(s.currency) && !pythReady) {
    console.log(`\n${s.currency} · ${s.reference} → skipped (needs PYTH_API_KEY)`);
    continue;
  }
  try {
    await run(s, existing);
  } catch (e) {
    failed++;
    console.error(`  ✗ ${describeError(e)}`);
  }
}
console.log(failed ? `\nDone with ${failed} failed scenario(s); run again to continue them.` : "\nDone.");
process.exitCode = failed ? 1 : 0;
