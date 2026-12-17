// A deal's history, rebuilt from on-chain events: the Trato contract's own events plus
// the Trustless Work escrow's. Public RPC keeps events for about 7 days, so older
// entries fall back to what the deal record itself stores.

import { Address, nativeToScVal, rpc, scValToNative } from "@stellar/stellar-sdk";
import { STELLAR_CCTP, chainByDomain } from "./cctp";
import { CONTRACTS, NETWORK, USDC } from "./config";
import { formatInvoice, formatPerUsd, formatUsdc, toHex } from "./format";
import type { Deal } from "./trato";

export type EventSource = "trato" | "escrow" | "cctp" | "deposit";
export type EventTone = "neutral" | "accent" | "ok" | "bad";

export interface TimelineEvent {
  id: string;
  at: Date;
  source: EventSource;
  tone: EventTone;
  /** Fixed English text, translated at display. */
  title: string;
  /** Milestone name the title refers to, shown after it. */
  subject?: string;
  detail?: string;
  tx?: string;
}

const server = () => new rpc.Server(NETWORK.rpcUrl);

/** Ledger sequence encoded in an event cursor (TOID: ledger in the high 32 bits). */
const cursorLedger = (cursor: string) => Number(BigInt(cursor.split("-")[0]) >> 32n);

/**
 * RPC scans a bounded ledger window per request, so a page can come back empty before the
 * range is done: keep following the cursor until it reaches the latest ledger.
 */
async function fetchAll(filter: rpc.Api.EventFilter, sinceUnix: number): Promise<rpc.Api.EventResponse[]> {
  const s = server();
  const health = await s.getHealth();
  // Ledgers close about every 5-6 s; assume 4 s so the estimate lands before the deal.
  const back = Math.ceil((Date.now() / 1000 - sinceUnix) / 4) + 200;
  const startLedger = Math.max(health.oldestLedger + 1, health.latestLedger - back);

  const out: rpc.Api.EventResponse[] = [];
  let res = await s.getEvents({ startLedger, filters: [filter], limit: 100 });
  for (let page = 0; page < 60; page++) {
    out.push(...res.events);
    if (!res.cursor || cursorLedger(res.cursor) >= res.latestLedger) break;
    res = await s.getEvents({ cursor: res.cursor, filters: [filter], limit: 100 });
  }
  return out;
}

const native = (v: Parameters<typeof scValToNative>[0]) => scValToNative(v) as unknown;
const name = (e: rpc.Api.EventResponse) => String(native(e.topic[0]));

interface MilestoneSnap {
  status?: string;
  evidence?: string;
  flags?: { approved?: boolean; disputed?: boolean; released?: boolean; resolved?: boolean };
}

function snapshot(value: unknown): MilestoneSnap[] | null {
  const first = Array.isArray(value) ? value[0] : value;
  if (first && typeof first === "object" && "milestones" in first) {
    return (first as { milestones: MilestoneSnap[] }).milestones;
  }
  return null;
}

function changedIndex(prev: MilestoneSnap[] | null, next: MilestoneSnap[] | null): number | null {
  if (!prev || !next) return null;
  for (let i = 0; i < next.length; i++) {
    const a = prev[i];
    const b = next[i];
    if (!a) return i;
    if (a.status !== b.status || a.evidence !== b.evidence || JSON.stringify(a.flags) !== JSON.stringify(b.flags)) return i;
  }
  return null;
}

function tratoEvent(e: rpc.Api.EventResponse, deal: Deal): Omit<TimelineEvent, "id" | "at" | "tx" | "source"> | null {
  const v = native(e.value) as Record<string, unknown>;
  switch (name(e)) {
    case "deal_created":
      return {
        tone: "accent",
        title: "Deal created, rate locked",
        detail: `${formatInvoice(v.invoice_amount as bigint, deal.currency)} → ${formatUsdc(v.usdc_amount as bigint)} · ${formatPerUsd(v.rate as bigint, deal.rate_decimals, deal.currency)}`,
      };
    case "deal_requoted":
      return {
        tone: "neutral",
        title: "Re-quoted at the current rate",
        detail: `${formatUsdc(v.usdc_amount as bigint)} · ${formatPerUsd(v.rate as bigint, deal.rate_decimals, deal.currency)}`,
      };
    case "deal_accepted":
      return { tone: "accent", title: "Buyer accepted the terms", detail: "USDC amount is final from here on" };
    case "escrow_linked":
      return { tone: "accent", title: "Escrow linked to the deal", detail: String(v.escrow).slice(0, 6) + "…" + String(v.escrow).slice(-6) };
    case "evidence_submitted": {
      const m = Number(v.milestone);
      const hash = v.hash instanceof Uint8Array ? toHex(v.hash) : "";
      return {
        tone: "neutral",
        title: "Document stamped",
        subject: deal.milestones[m]?.title ?? `milestone ${m + 1}`,
        detail: hash ? `sha256 ${hash.slice(0, 12)}…${hash.slice(-6)}` : undefined,
      };
    }
    case "deal_completed":
      return { tone: "ok", title: "Deal completed" };
    case "deal_cancelled":
      return { tone: "bad", title: "Deal cancelled" };
    default:
      return null;
  }
}

function escrowEvents(events: rpc.Api.EventResponse[], deal: Deal): TimelineEvent[] {
  let prev: MilestoneSnap[] | null = null;
  const out: TimelineEvent[] = [];
  const title = (i: number | null) => (i === null ? "a milestone" : deal.milestones[i]?.title ?? `milestone ${i + 1}`);

  for (const e of events) {
    const n = name(e);
    const value = native(e.value);
    const next = snapshot(value);
    let i = changedIndex(prev, next);
    let entry: Omit<TimelineEvent, "id" | "at" | "tx" | "source"> | null = null;

    switch (n) {
      case "tw_init":
        entry = { tone: "neutral", title: "Escrow deployed on Trustless Work", detail: `${deal.milestones.length} milestones, USDC` };
        break;
      case "tw_fund": {
        const amount = Array.isArray(value) ? (value[1] as bigint) : undefined;
        entry = { tone: "ok", title: "Escrow funded by the buyer", detail: amount !== undefined ? formatUsdc(amount) : undefined };
        break;
      }
      case "tw_ms_change":
        entry = { tone: "neutral", title: "Marked delivered", subject: title(i) };
        break;
      case "tw_ms_approve":
        entry = { tone: "accent", title: "Approved by the buyer", subject: title(i) };
        break;
      case "tw_release": {
        // Release events carry no state: the released milestone is the approved, unpaid one.
        if (prev) {
          i = prev.findIndex((m) => m.flags?.approved && !m.flags?.released);
          if (i >= 0) prev = prev.map((m, k) => (k === i ? { ...m, flags: { ...m.flags, released: true } } : m));
          else i = null;
        }
        const amount = i !== null && i >= 0 ? formatUsdc(deal.milestones[i].usdc_amount) : undefined;
        entry = { tone: "ok", title: "Paid to the seller", subject: title(i), detail: amount };
        break;
      }
      case "tw_dispute":
        entry = { tone: "bad", title: "Dispute opened", subject: title(i) };
        break;
      case "tw_disp_resolve":
        entry = { tone: "ok", title: "Dispute resolved by the arbiter", subject: title(i), detail: "Funds split as decided" };
        break;
      default:
        break;
    }
    if (next) prev = next;
    if (entry) {
      out.push({ ...entry, id: e.id, at: new Date(e.ledgerClosedAt), tx: e.txHash, source: "escrow" });
    }
  }
  return out;
}

/**
 * USDC sent straight into the escrow rather than through Trustless Work's fund call:
 * - minted by Circle's CctpForwarder: paid from another chain (the source chain comes from
 *   the MessageTransmitter event in the same transaction);
 * - sent to the deal's deposit address (W…, CAP-84): the transfer event carries the deal id
 *   as `to_muxed_id`. A different id means the money reached this escrow under another
 *   reference, which is shown as such.
 */
async function directDeposits(deal: Deal, escrow: string): Promise<TimelineEvent[]> {
  const addr = (a: string) => new Address(a).toScVal().toXDR("base64");
  const transfer = nativeToScVal("transfer", { type: "symbol" }).toXDR("base64");
  const transfers = await fetchAll(
    { type: "contract", contractIds: [USDC.contract], topics: [[transfer, "*", addr(escrow), "*"]] },
    Number(deal.created_at),
  );
  const out = await Promise.all(
    transfers.map(async (e): Promise<TimelineEvent | null> => {
      const from = String(native(e.topic[1]));
      const v = native(e.value);
      const amount = typeof v === "bigint" ? v : ((v as { amount?: bigint } | null)?.amount ?? 0n);
      const muxedId = typeof v === "object" && v !== null && "to_muxed_id" in v ? BigInt((v as { to_muxed_id: bigint }).to_muxed_id) : null;
      const base = { id: e.id, at: new Date(e.ledgerClosedAt), tx: e.txHash, tone: "ok" as const };

      if (from === STELLAR_CCTP.forwarder) {
        let chain: string | undefined;
        try {
          const res = await server().getEvents({
            startLedger: e.ledger,
            filters: [{ type: "contract", contractIds: [STELLAR_CCTP.messageTransmitter] }],
            limit: 20,
          });
          const received = res.events.find((x) => x.txHash === e.txHash && name(x) === "message_received");
          const body = (received ? native(received.value) : null) as { source_domain?: number } | null;
          if (body?.source_domain !== undefined) {
            const domain = Number(body.source_domain);
            chain = chainByDomain(domain)?.name ?? `CCTP domain ${domain}`;
          }
        } catch {
          // the amount alone still tells the story
        }
        return {
          ...base,
          source: "cctp",
          title: "Escrow funded from another chain",
          detail: [formatUsdc(amount), chain].filter(Boolean).join(" · "),
        };
      }
      if (muxedId !== null) {
        const payer = `${from.slice(0, 5)}…${from.slice(-5)}`;
        return muxedId === deal.id
          ? { ...base, source: "deposit", title: "Paid to the deal's deposit address", detail: `${formatUsdc(amount)} · ${payer}` }
          : {
              ...base,
              source: "deposit",
              tone: "bad",
              title: "Paid under another reference",
              detail: `${formatUsdc(amount)} · ${payer} · #${muxedId}`,
            };
      }
      return null; // Trustless Work's own fund call: already shown from the escrow's events
    }),
  );
  return out.filter((x): x is TimelineEvent => x !== null);
}

export async function loadTimeline(deal: Deal): Promise<TimelineEvent[]> {
  const dealTopic = nativeToScVal(deal.id, { type: "u64" }).toXDR("base64");
  const [tratoRaw, escrowRaw, crossChain] = await Promise.all([
    fetchAll({ type: "contract", contractIds: [CONTRACTS.trato], topics: [["*", dealTopic]] }, Number(deal.created_at)),
    deal.escrow
      ? fetchAll({ type: "contract", contractIds: [deal.escrow] }, Number(deal.created_at))
      : Promise.resolve([]),
    deal.escrow ? directDeposits(deal, deal.escrow).catch(() => []) : Promise.resolve([]),
  ]);

  const events: TimelineEvent[] = [];
  for (const e of tratoRaw) {
    const entry = tratoEvent(e, deal);
    if (entry) events.push({ ...entry, id: e.id, at: new Date(e.ledgerClosedAt), tx: e.txHash, source: "trato" });
  }
  events.push(...escrowEvents(escrowRaw, deal), ...crossChain);

  // Older than the RPC's retention window: fall back to the deal record.
  if (!events.some((e) => e.title.startsWith("Deal created"))) {
    events.push({
      id: "created",
      at: new Date(Number(deal.created_at) * 1000),
      source: "trato",
      tone: "accent",
      title: "Deal created, rate locked",
      detail: `${formatInvoice(deal.invoice_amount, deal.currency)} → ${formatUsdc(deal.usdc_amount)}`,
    });
  }
  return events.sort((a, b) => a.at.getTime() - b.at.getTime() || a.id.localeCompare(b.id));
}
