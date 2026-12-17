"use client";

import type { SignTransaction } from "@stellar/stellar-sdk/contract";
import { useEffect, useState } from "react";
import {
  approveMilestone,
  deployEscrow,
  disputeMilestone,
  escrowConfigured,
  fundEscrow,
  getEscrow,
  markMilestoneDone,
  matchesDeal,
  releaseMilestone,
  resolveDispute,
  stageOf,
  usdcToNumber,
  type EscrowInfo,
  type EscrowMilestone,
  type MilestoneStage,
} from "@/lib/escrow";
import { feeBreakdown, NETWORK, PLATFORM_FEE_BPS, TW_FEE_BPS } from "@/lib/config";
import { formatNumber, formatUsdc, toHex } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { addUsdcTrustline, buyTestUsdc, usdcStatus, type UsdcStatus } from "@/lib/usdc";
import type { Deal } from "@/lib/trato";
import { Badge, Button, Notice } from "./ui";
import { CrossChainDeposit } from "./cctp-deposit";
import { DepositAddress } from "./deposit-address";

export type Role = "seller" | "buyer" | "arbiter" | null;

/** Runs one user action: busy flag, error text and a reload afterwards are handled by the caller. */
export type RunAction = (label: string, fn: () => Promise<unknown>) => Promise<void>;

// ---------------------------------------------------------------- data hooks

export function useEscrowConfigured(): boolean | null {
  const [configured, setConfigured] = useState<boolean | null>(null);
  useEffect(() => {
    escrowConfigured().then(setConfigured);
  }, []);
  return configured;
}

export function useEscrow(contractId: string | undefined, version: number) {
  const [state, setState] = useState<{ id?: string; escrow?: EscrowInfo | null; error?: string }>({});
  useEffect(() => {
    if (!contractId) return;
    let alive = true;
    getEscrow(contractId)
      .then((escrow) => alive && setState({ id: contractId, escrow }))
      .catch((e) => alive && setState({ id: contractId, error: e instanceof Error ? e.message : String(e) }));
    return () => {
      alive = false;
    };
  }, [contractId, version]);
  const current = state.id === contractId ? state : {};
  return { escrow: current.escrow, error: current.error, loading: !!contractId && !("escrow" in current) && !current.error };
}

export function useUsdc(address: string | null, version: number): UsdcStatus | null {
  const [state, setState] = useState<{ address?: string; status?: UsdcStatus }>({});
  useEffect(() => {
    if (!address) return;
    let alive = true;
    usdcStatus(address).then((status) => alive && setState({ address, status }));
    return () => {
      alive = false;
    };
  }, [address, version]);
  return state.address === address ? (state.status ?? null) : null;
}

// ---------------------------------------------------------------- create + link

export function EscrowSetup({
  deal,
  role,
  me,
  sign,
  configured,
  busy,
  run,
  linkEscrow,
  version,
}: {
  deal: Deal;
  role: Role;
  me: string | null;
  sign: SignTransaction;
  configured: boolean | null;
  busy: string | null;
  run: RunAction;
  linkEscrow: (escrowId: string) => Promise<unknown>;
  version: number;
}) {
  const [created, setCreated] = useState<string | null>(null);
  const seller = useUsdc(deal.seller, version);
  const buyer = useUsdc(deal.buyer, version);
  const canAct = (role === "seller" || role === "buyer") && !!me;
  const ready = !!seller?.hasTrustline && !!buyer?.hasTrustline;
  const t = useT();

  if (!canAct) {
    return <p className="mt-3 text-sm text-muted">{t("Terms accepted. Waiting for the seller or buyer to open the escrow.")}</p>;
  }
  if (configured === false) {
    return (
      <Notice tone="warn">
        {t("Escrow API is not configured on this server (missing Trustless Work API key).")}
      </Notice>
    );
  }
  return (
    <div className="mt-3 space-y-3">
      <p className="text-sm text-muted">
        {t("Opens a Trustless Work multi-release escrow with the locked USDC amounts, then links it to this deal. Two signatures.")}
      </p>
      <ul className="space-y-2 text-sm">
        <TrustlineCheck label={t("Seller can receive USDC")} party="seller" status={seller} role={role} me={me} sign={sign} busy={busy} run={run} />
        <TrustlineCheck label={t("Buyer holds USDC")} party="buyer" status={buyer} role={role} me={me} sign={sign} busy={busy} run={run} />
      </ul>
      <ol className="space-y-1 text-xs text-muted">
        <li>{created ? "✓" : "1."} {t("Deploy escrow (Trustless Work)")}</li>
        <li>2. {t("Link escrow to deal (Trato contract)")}</li>
      </ol>
      <Button
        className="w-full"
        busy={busy === "Open escrow"}
        disabled={configured === null || (!created && !ready)}
        onClick={() =>
          run("Open escrow", async () => {
            const id = created ?? (await deployEscrow(deal, me!, sign));
            setCreated(id);
            await linkEscrow(id);
          })
        }
      >
        {t(created ? "Link escrow to deal" : "Open escrow")}
      </Button>
      {created && (
        <p className="break-all font-mono text-xs text-muted">
          {t("Escrow {id} deployed; linking it is the remaining step.", { id: created })}
        </p>
      )}
    </div>
  );
}

function TrustlineCheck({
  label,
  party,
  status,
  role,
  me,
  sign,
  busy,
  run,
}: {
  label: string;
  party: "seller" | "buyer";
  status: UsdcStatus | null;
  role: Role;
  me: string | null;
  sign: SignTransaction;
  busy: string | null;
  run: RunAction;
}) {
  const t = useT();
  if (!status) return <li className="text-xs text-muted">{t(party === "seller" ? "Checking seller…" : "Checking buyer…")}</li>;
  if (status.hasTrustline) return <li className="text-xs text-ok">✓ {label}</li>;
  const mine = role === party && !!me;
  return (
    <li className="space-y-2">
      <p className="text-xs text-warn">
        {t(mine ? "Your account needs a USDC trustline first." : party === "seller" ? "Waiting for the seller to add a USDC trustline." : "Waiting for the buyer to add a USDC trustline.")}
      </p>
      {mine && status.exists && (
        <Button
          variant="secondary"
          className="w-full"
          busy={busy === "Add trustline"}
          onClick={() => run("Add trustline", () => addUsdcTrustline(me!, sign))}
        >
          {t("Add USDC trustline")}
        </Button>
      )}
    </li>
  );
}

// ---------------------------------------------------------------- funding

export function EscrowFunding({
  deal,
  escrow,
  role,
  me,
  usdc,
  sign,
  busy,
  run,
}: {
  deal: Deal;
  escrow: EscrowInfo;
  role: Role;
  me: string | null;
  usdc: UsdcStatus | null;
  sign: SignTransaction;
  busy: string | null;
  run: RunAction;
}) {
  const total = usdcToNumber(deal.usdc_amount);
  const released = escrow.milestones
    .filter((m) => m.flags?.released || m.flags?.resolved)
    .reduce((s, m) => s + m.amount, 0);
  const balance = escrow.balance ?? 0;
  const funded = Math.min(total, balance + released);
  const missing = Math.max(0, +(total - funded).toFixed(7));
  const pct = total > 0 ? Math.round((funded / total) * 100) : 0;
  const ok = matchesDeal(escrow, deal);
  const t = useT();

  return (
    <div className="mt-3 space-y-4">
      <div>
        <div className="flex items-baseline justify-between text-sm">
          <span className="text-muted">{t("Funded")}</span>
          <span className="num font-medium">
            {formatNumber(funded)} / {formatUsdc(deal.usdc_amount)}
          </span>
        </div>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-line">
          <div className="h-full rounded-full bg-ok transition-all" style={{ width: `${pct}%` }} />
        </div>
        <p className="mt-2 text-xs text-muted">
          {t("In escrow now:")} <span className="num">{formatNumber(balance)} USDC</span>
          {released > 0 && (
            <>
              {" · "}{t("distributed:")} <span className="num">{formatNumber(released)} USDC</span>
            </>
          )}
        </p>
      </div>

      <div>
        {ok ? (
          <Badge tone="ok">✓ {t("Escrow matches the locked terms")}</Badge>
        ) : (
          <Badge tone="bad">{t("Escrow terms differ from the deal")}</Badge>
        )}
        <FeeTable deal={deal} escrow={escrow} />
      </div>

      {role === "buyer" && me && missing > 0 && (
        <UsdcReadiness
          me={me}
          usdc={usdc}
          need={missing}
          sign={sign}
          busy={busy}
          run={run}
          action={
            <Button
              className="w-full"
              busy={busy === "Fund escrow"}
              disabled={!usdc || usdc.usdc + 1e-7 < missing}
              onClick={() => run("Fund escrow", () => fundEscrow(escrow.contractId ?? deal.escrow!, missing, me, sign))}
            >
              {t("Fund escrow")} · {formatNumber(missing)} USDC
            </Button>
          }
        />
      )}
      {missing > 0 && (
        <DepositAddress
          deal={deal}
          escrowId={escrow.contractId ?? deal.escrow!}
          missing={missing}
          me={me}
          role={role}
          sign={sign}
          busy={busy}
          run={run}
        />
      )}
      {missing > 0 && role !== "seller" && role !== "arbiter" && (
        <CrossChainDeposit deal={deal} escrowId={escrow.contractId ?? deal.escrow!} missing={missing} run={run} />
      )}
      {role === "seller" && me && usdc && !usdc.hasTrustline && (
        <div className="space-y-2">
          <Notice tone="warn">{t("Add a USDC trustline so this account can receive milestone payments.")}</Notice>
          <Button
            variant="secondary"
            className="w-full"
            busy={busy === "Add trustline"}
            onClick={() => run("Add trustline", () => addUsdcTrustline(me, sign))}
          >
            {t("Add USDC trustline")}
          </Button>
        </div>
      )}
      {role === "seller" && usdc?.hasTrustline && (
        <p className="text-xs text-muted">
          {t("Your USDC balance:")} <span className="num">{formatNumber(usdc.usdc)}</span>
        </p>
      )}
    </div>
  );
}

function FeeTable({ deal, escrow }: { deal: Deal; escrow: EscrowInfo }) {
  // Escrows opened before the fee existed carry platformFee 0: use what this escrow stores.
  const bps = Math.round((escrow.platformFee ?? PLATFORM_FEE_BPS / 100) * 100);
  const f = feeBreakdown(deal.usdc_amount, bps);
  const tratoPct = formatNumber(bps / 100);
  const t = useT();
  return (
    <dl className="mt-3 space-y-1 rounded-lg bg-paper px-3 py-2.5 text-xs">
      <FeeRow label={t("Escrowed by the buyer")} value={formatUsdc(f.gross)} />
      <FeeRow label={t("Trato fee ({pct}%)", { pct: tratoPct })} value={`− ${formatUsdc(f.trato)}`} muted />
      <FeeRow label={t("Trustless Work fee ({pct}%)", { pct: formatNumber(TW_FEE_BPS / 100) })} value={`− ${formatUsdc(f.escrow)}`} muted />
      <div className="border-t border-line pt-1">
        <FeeRow label={t("Seller receives")} value={formatUsdc(f.net)} strong />
      </div>
    </dl>
  );
}

function FeeRow({ label, value, muted, strong }: { label: string; value: string; muted?: boolean; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className={muted ? "text-muted" : ""}>{label}</dt>
      <dd className={`num ${strong ? "font-semibold" : muted ? "text-muted" : ""}`}>{value}</dd>
    </div>
  );
}

function UsdcReadiness({
  me,
  usdc,
  need,
  sign,
  busy,
  run,
  action,
}: {
  me: string;
  usdc: UsdcStatus | null;
  need: number;
  sign: SignTransaction;
  busy: string | null;
  run: RunAction;
  action: React.ReactNode;
}) {
  const t = useT();
  if (!usdc) return <p className="text-xs text-muted">{t("Checking your USDC balance…")}</p>;
  if (!usdc.exists)
    return (
      <Notice tone="warn">
        {t("This account is not on testnet yet.")}{" "}
        <a className="underline" href={`https://friendbot.stellar.org/?addr=${me}`} target="_blank" rel="noreferrer">
          {t("Fund it with Friendbot")}
        </a>
        .
      </Notice>
    );
  if (!usdc.hasTrustline)
    return (
      <Button
        variant="secondary"
        className="w-full"
        busy={busy === "Add trustline"}
        onClick={() => run("Add trustline", () => addUsdcTrustline(me, sign))}
      >
        {t("Step 1 · Add USDC trustline")}
      </Button>
    );
  const short = Math.max(0, +(need - usdc.usdc).toFixed(7));
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted">
        {t("Your USDC:")} <span className="num font-medium text-ink">{formatNumber(usdc.usdc)}</span>
      </p>
      {short > 0 && (
        <Button
          variant="secondary"
          className="w-full"
          busy={busy === "Get test USDC"}
          onClick={() => run("Get test USDC", () => buyTestUsdc(me, Math.ceil(short * 100) / 100, sign))}
        >
          {t("Get {amount} test USDC (swap XLM on testnet DEX)", { amount: formatNumber(Math.ceil(short * 100) / 100) })}
        </Button>
      )}
      {action}
    </div>
  );
}

// ---------------------------------------------------------------- per-milestone

const STAGE: Record<MilestoneStage, { label: string; tone: "neutral" | "accent" | "ok" | "warn" | "bad" }> = {
  pending: { label: "Awaiting delivery", tone: "neutral" },
  done: { label: "Delivered · awaiting approval", tone: "accent" },
  approved: { label: "Approved · awaiting release", tone: "accent" },
  released: { label: "Paid to seller", tone: "ok" },
  disputed: { label: "In dispute", tone: "bad" },
  resolved: { label: "Resolved by arbiter", tone: "ok" },
};

export function MilestoneEscrow({
  deal,
  escrow,
  index,
  role,
  me,
  sign,
  busy,
  run,
}: {
  deal: Deal;
  escrow: EscrowInfo;
  index: number;
  role: Role;
  me: string | null;
  sign: SignTransaction;
  busy: string | null;
  run: RunAction;
}) {
  const m: EscrowMilestone | undefined = escrow.milestones[index];
  const contractId = escrow.contractId ?? deal.escrow!;
  const [toSeller, setToSeller] = useState(50);
  const t = useT();
  if (!m) return null;

  const stage = stageOf(m);
  const funded = (escrow.balance ?? 0) + 1e-7 >= m.amount || stage === "released" || stage === "resolved";
  const evidence = deal.milestones[index]?.evidence;
  const key = (a: string) => `${a} · milestone ${index + 1}`;

  const buttons: React.ReactNode[] = [];
  if (me && role === "seller" && stage === "pending") {
    buttons.push(
      <Button
        key="done"
        variant="secondary"
        busy={busy === key("Mark delivered")}
        onClick={() =>
          run(key("Mark delivered"), () =>
            markMilestoneDone(
              contractId,
              index,
              evidence
                ? `sha256:${toHex(new Uint8Array(evidence))} (stamped on Trato deal #${deal.id.toString()})`
                : "Marked delivered in Trato",
              me,
              sign,
            ),
          )
        }
      >
        {t("Mark delivered")}
      </Button>,
    );
  }
  if (me && role === "buyer" && stage === "done") {
    buttons.push(
      <Button
        key="approve"
        busy={busy === key("Approve and release")}
        disabled={!funded}
        onClick={() =>
          run(key("Approve and release"), async () => {
            await approveMilestone(contractId, index, me, sign);
            await releaseMilestone(contractId, index, me, sign);
          })
        }
      >
        {t("Approve and pay")} {formatUsdc(BigInt(Math.round(m.amount * 1e7)))}
      </Button>,
    );
  }
  if (me && role === "buyer" && stage === "approved") {
    buttons.push(
      <Button key="release" busy={busy === key("Release")} disabled={!funded} onClick={() => run(key("Release"), () => releaseMilestone(contractId, index, me, sign))}>
        {t("Release payment")}
      </Button>,
    );
  }
  if (me && (role === "seller" || role === "buyer") && (stage === "pending" || stage === "done" || stage === "approved") && funded) {
    buttons.push(
      <Button key="dispute" variant="danger" busy={busy === key("Dispute")} onClick={() => run(key("Dispute"), () => disputeMilestone(contractId, index, me, sign))}>
        {t("Open dispute")}
      </Button>,
    );
  }

  return (
    <div className="mt-3 space-y-3 border-t border-line pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={STAGE[stage].tone}>{t(STAGE[stage].label)}</Badge>
        {!funded && stage === "pending" && <span className="text-xs text-muted">{t("escrow not funded yet")}</span>}
      </div>
      {buttons.length > 0 && <div className="flex flex-wrap gap-2">{buttons}</div>}

      {me && role === "arbiter" && stage === "disputed" && (
        <div className="space-y-2 rounded-lg bg-paper p-3">
          <p className="text-sm font-medium">{t("Resolve dispute")}</p>
          <input
            type="range"
            min={0}
            max={100}
            value={toSeller}
            onChange={(e) => setToSeller(Number(e.target.value))}
            className="w-full accent-[var(--color-accent)]"
          />
          <p className="num text-xs text-muted">
            {t("{a}% to seller ({x} USDC) · {b}% back to buyer ({y} USDC)", {
              a: toSeller,
              x: formatNumber((m.amount * toSeller) / 100, 2, 2),
              b: 100 - toSeller,
              y: formatNumber((m.amount * (100 - toSeller)) / 100, 2, 2),
            })}
          </p>
          <Button
            busy={busy === key("Resolve")}
            onClick={() => {
              const sellerPart = +((m.amount * toSeller) / 100).toFixed(7);
              const buyerPart = +(m.amount - sellerPart).toFixed(7);
              const distributions = [
                { address: deal.seller, amount: sellerPart },
                { address: deal.buyer, amount: buyerPart },
              ].filter((d) => d.amount > 0);
              return run(key("Resolve"), () => resolveDispute(contractId, index, me, distributions, sign));
            }}
          >
            {t("Resolve and pay out")}
          </Button>
        </div>
      )}
    </div>
  );
}

export function EscrowLink({ id }: { id: string }) {
  return (
    <a
      className="font-mono underline decoration-dotted hover:text-accent"
      href={`${NETWORK.explorer}/contract/${id}`}
      target="_blank"
      rel="noreferrer"
    >
      {id.slice(0, 6)}…{id.slice(-6)}
    </a>
  );
}
