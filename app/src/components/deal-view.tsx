"use client";

import { StrKey } from "@stellar/stellar-sdk";
import { Buffer } from "buffer";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  EscrowFunding,
  EscrowLink,
  EscrowSetup,
  MilestoneEscrow,
  useEscrow,
  useEscrowConfigured,
  useUsdc,
  type Role,
  type RunAction,
} from "@/components/escrow";
import { StatusBadge } from "@/components/status";
import { Timeline } from "@/components/timeline";
import { Address, Badge, Button, Card, CountryMark, Field, inputClass, Notice, Skeleton, TxLink } from "@/components/ui";
import { currencyInfo, SOURCE_LABEL } from "@/lib/config";
import { formatDateTime, formatInvoice, formatPercent, formatPerUsd, formatUsdc, timeAgo, timeLeft, toHex } from "@/lib/format";
import { useLang, useT } from "@/lib/i18n";
import { fetchPythUpdate } from "@/lib/pyth";
import { ConnectOptions } from "./connect";
import { describeError, getDeal, submit, writeClient, type Deal } from "@/lib/trato";
import { useWallet } from "@/lib/wallet";

async function sha256(file: File): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
}

export function DealView({ idParam }: { idParam: string }) {
  const id = /^\d+$/.test(idParam) ? BigInt(idParam) : null;
  const wallet = useWallet();

  const [deal, setDeal] = useState<Deal | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastTx, setLastTx] = useState<{ label: string; hash?: string } | null>(null);
  const [version, setVersion] = useState(0);
  const [now, setNow] = useState(() => Date.now() / 1000);

  // (Re)load the deal whenever the id changes or an action bumps `version`.
  useEffect(() => {
    if (id === null) return;
    let alive = true;
    getDeal(id)
      .then((d) => {
        if (!alive) return;
        setDeal(d);
        setLoadError(null);
      })
      .catch((e) => alive && setLoadError(describeError(e)));
    return () => {
      alive = false;
    };
  }, [id, version]);

  // Keep countdowns fresh.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now() / 1000), 30_000);
    return () => clearInterval(t);
  }, []);

  const load = useCallback(() => setVersion((v) => v + 1), []);

  // Escrow + USDC state (hooks must run before the early returns below).
  const configured = useEscrowConfigured();
  const { escrow, error: escrowError, loading: escrowLoading } = useEscrow(deal?.escrow ?? undefined, version);
  const usdc = useUsdc(wallet.address, version);
  const t = useT();
  const lang = useLang();

  if (id === null) return <Shell>{t("Invalid deal id.")}</Shell>;
  if (loadError) return <Shell><Notice tone="bad">{t(loadError)}</Notice></Shell>;
  if (!deal) return <Shell><LoadingDeal /></Shell>;

  const me = wallet.address;
  const role: Role =
    me === deal.seller ? "seller" : me === deal.buyer ? "buyer" : me === deal.arbiter ? "arbiter" : null;
  const status = deal.status.tag;
  const expired = Number(deal.quote_expires_at) < now;
  const info = currencyInfo(deal.currency);

  const sign = wallet.signTransaction;

  /** Runs an escrow/USDC action (may sign several transactions), then reloads everything. */
  const run: RunAction = async (label, fn) => {
    setBusy(label);
    setActionError(null);
    try {
      await fn();
      setLastTx({ label });
    } catch (e) {
      setActionError(describeError(e));
    } finally {
      setBusy(null);
      load();
    }
  };

  const allPaid =
    !!escrow && escrow.milestones.length > 0 && escrow.milestones.every((m) => m.flags?.released || m.flags?.resolved);

  /** Runs a contract call as the connected wallet, then reloads the deal. */
  async function act(label: string, build: (c: ReturnType<typeof writeClient>) => Promise<Parameters<typeof submit>[0]>) {
    if (!me) return;
    setBusy(label);
    setActionError(null);
    try {
      const { hash } = await submit(await build(writeClient(me, wallet.signTransaction)));
      setLastTx({ label, hash });
      load();
    } catch (e) {
      setActionError(describeError(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Shell>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href="/deals" className="text-sm text-muted hover:text-ink">
            ← {t("Deals")}
          </Link>
          <h1 className="mt-2 flex flex-wrap items-center gap-3 text-3xl font-semibold tracking-tight">
            {t("Deal #{id}", { id: deal.id.toString() })} <StatusBadge status={status} />
          </h1>
          <p className="mt-2 max-w-2xl text-muted">{deal.reference}</p>
        </div>
        {role && <Badge tone="accent">{t("You are the {role}", { role: t(role) })}</Badge>}
      </div>

      <Progress deal={deal} />

      {lastTx && (
        <Notice tone="ok">
          {t("{action} confirmed on testnet.", { action: t(lastTx.label) })} <TxLink hash={lastTx.hash} />
        </Notice>
      )}
      {actionError && <Notice tone="bad">{t(actionError)}</Notice>}

      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <div className="space-y-6">
          {/* Amounts */}
          <Card>
            <div className="grid gap-6 sm:grid-cols-2">
              <div>
                <p className="text-xs text-muted">{t("Invoice")}</p>
                <p className="num mt-1 text-2xl font-semibold">{formatInvoice(deal.invoice_amount, deal.currency)}</p>
                <p className="mt-1 flex items-center gap-2 text-sm text-muted">
                  <CountryMark iso={info.iso} /> {t(info.name)}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted">{t("Locked settlement")}</p>
                <p className="num mt-1 text-2xl font-semibold text-accent">{formatUsdc(deal.usdc_amount)}</p>
                <p className="num mt-1 text-sm text-muted">
                  {formatPerUsd(deal.rate, deal.rate_decimals, deal.currency)}
                </p>
              </div>
            </div>
            <dl className="mt-6 grid gap-x-6 gap-y-2 border-t border-line pt-4 text-sm sm:grid-cols-2">
              <Row label={t("Rate source")}>{t(SOURCE_LABEL[info.source])}</Row>
              <Row label={t("Oracle timestamp")}>{formatDateTime(deal.rate_timestamp, lang)}</Row>
              <RateCheckRows deal={deal} />
              <Row label={t("Created")}>{formatDateTime(deal.created_at, lang)}</Row>
              <Row label={t("Quote")}>
                {status === "Proposed" ? (
                  <span className={expired ? "text-bad" : ""}>{t(timeLeft(deal.quote_expires_at, now))}</span>
                ) : (
                  t("locked")
                )}
              </Row>
            </dl>
          </Card>

          {/* Milestones */}
          <Card>
            <h2 className="font-semibold">{t("Milestones")}</h2>
            <ol className="mt-4 space-y-4">
              {deal.milestones.map((m, i) => (
                <MilestoneRow
                  key={i}
                  index={i}
                  deal={deal}
                  canStamp={role === "seller" && status === "Active"}
                  busy={busy === `Stamp ${i}`}
                  onStamp={(hash) =>
                    act(`Stamp ${i}`, (c) =>
                      c.submit_evidence({ deal_id: deal.id, milestone: i, hash: Buffer.from(hash) }),
                    )
                  }
                >
                  {escrow && (
                    <MilestoneEscrow
                      deal={deal}
                      escrow={escrow}
                      index={i}
                      role={role}
                      me={me}
                      sign={sign}
                      busy={busy}
                      run={run}
                    />
                  )}
                </MilestoneRow>
              ))}
            </ol>
          </Card>

          <Timeline deal={deal} version={version} />

          <VerifyDocument deal={deal} />
        </div>

        {/* Side panel */}
        <aside className="space-y-4">
          <Card>
            <h2 className="font-semibold">{t("Parties")}</h2>
            <dl className="mt-4 space-y-3 text-sm">
              <Party label={t("Seller")} address={deal.seller} you={me === deal.seller} />
              <Party label={t("Buyer")} address={deal.buyer} you={me === deal.buyer} />
              <Party label={t("Arbiter")} address={deal.arbiter} you={me === deal.arbiter} />
            </dl>
          </Card>

          <Card>
            <h2 className="font-semibold">{t("Escrow")}</h2>
            {deal.escrow ? (
              <>
                <p className="mt-3 text-sm">
                  {t("Trustless Work escrow")} <EscrowLink id={deal.escrow} />
                </p>
                {escrowLoading && <Skeleton className="mt-3 h-16 w-full" />}
                {escrowError && <Notice tone="warn">{t("Could not read the escrow:")} {t(escrowError)}</Notice>}
                {escrow && (
                  <EscrowFunding deal={deal} escrow={escrow} role={role} me={me} usdc={usdc} sign={sign} busy={busy} run={run} />
                )}
              </>
            ) : status === "Accepted" ? (
              <>
                <EscrowSetup
                  deal={deal}
                  role={role}
                  me={me}
                  sign={sign}
                  configured={configured}
                  busy={busy}
                  run={run}
                  version={version}
                  linkEscrow={async (escrowId) =>
                    submit(await writeClient(me!, sign).link_escrow({ deal_id: deal.id, caller: me!, escrow: escrowId }))
                  }
                />
                {(role === "seller" || role === "buyer") && (
                  <details className="mt-4 text-sm">
                    <summary className="cursor-pointer text-xs text-muted">{t("Link an existing escrow instead")}</summary>
                    <LinkEscrow
                      busy={busy === "Link escrow"}
                      onLink={(id) => act("Link escrow", (c) => c.link_escrow({ deal_id: deal.id, caller: me!, escrow: id }))}
                    />
                  </details>
                )}
              </>
            ) : (
              <p className="mt-3 text-sm text-muted">{t("Opened after the buyer accepts the terms.")}</p>
            )}
          </Card>

          <Actions
            deal={deal}
            role={role}
            expired={expired}
            allPaid={allPaid}
            busy={busy}
            connected={!!me}
            onAccept={() => act("Accept", (c) => c.accept_deal({ deal_id: deal.id }))}
            onRequote={() => act("Re-quote", async (c) => c.requote({ deal_id: deal.id, pyth_update: await fetchPythUpdate(deal.currency) }))}
            onComplete={() => act("Complete", (c) => c.complete_deal({ deal_id: deal.id }))}
            onCancel={() => act("Cancel", (c) => c.cancel_deal({ deal_id: deal.id, caller: me! }))}
          />
        </aside>
      </div>
    </Shell>
  );
}

export function Shell({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto max-w-6xl space-y-6 px-6 py-10">{children}</div>;
}

export function LoadingDeal() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-4 w-96" />
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-muted">{label}</dt>
      <dd className="text-right">{children}</dd>
    </div>
  );
}

function Party({ label, address, you }: { label: string; address: string; you: boolean }) {
  const t = useT();
  return (
    <div>
      <dt className="text-xs text-muted">
        {label} {you && <span className="font-medium text-accent">· {t("you")}</span>}
      </dt>
      <dd className="mt-0.5">
        <Address value={address} />
      </dd>
    </div>
  );
}

const STEPS = ["Proposed", "Accepted", "Active", "Completed"] as const;
const STEP_LABEL = ["Quote locked", "Buyer accepted", "Escrow linked", "Completed"];

function Progress({ deal }: { deal: Deal }) {
  const t = useT();
  const status = deal.status.tag;
  if (status === "Cancelled") return <Notice>{t("This deal was cancelled before any funds were escrowed.")}</Notice>;
  const current = STEPS.indexOf(status);
  return (
    <ol className="grid grid-cols-4 gap-2">
      {STEP_LABEL.map((label, i) => {
        const done = i < current || status === "Completed";
        const active = i === current && status !== "Completed";
        return (
          <li key={label}>
            <div className={`h-1.5 rounded-full ${done ? "bg-ok" : active ? "bg-accent" : "bg-line"}`} />
            <p className={`mt-2 text-xs ${done || active ? "text-ink" : "text-muted"}`}>{t(label)}</p>
          </li>
        );
      })}
    </ol>
  );
}

function MilestoneRow({
  index,
  deal,
  canStamp,
  busy,
  onStamp,
  children,
}: {
  index: number;
  deal: Deal;
  canStamp: boolean;
  busy: boolean;
  onStamp: (hash: Uint8Array) => void;
  children?: React.ReactNode;
}) {
  const m = deal.milestones[index];
  const t = useT();
  const [file, setFile] = useState<{ name: string; hash: Uint8Array } | null>(null);
  const evidence = m.evidence ? toHex(new Uint8Array(m.evidence)) : null;

  return (
    <li className="rounded-xl border border-line p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-medium">
          <span className="mr-2 font-mono text-sm text-muted">{index + 1}</span>
          {t(m.title)}
        </p>
        <p className="num text-sm">
          <span className="text-muted">{formatPercent(m.bps / 100)} · {formatInvoice(m.invoice_amount, deal.currency)} = </span>
          <span className="font-semibold">{formatUsdc(m.usdc_amount)}</span>
        </p>
      </div>

      {evidence ? (
        <p className="mt-3 text-xs text-muted">
          <Badge tone="ok">{t("Document stamped")}</Badge>{" "}
          <span className="ml-1">{t(timeAgo(m.evidence_at))} · </span>
          <span className="font-mono break-all text-ink/80">sha256 {evidence}</span>
        </p>
      ) : (
        <p className="mt-3 text-xs text-muted">{t("No document stamped yet.")}</p>
      )}

      {canStamp && (
        <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-line pt-3">
          <label className="cursor-pointer rounded-md border border-dashed border-line px-3 py-1.5 text-xs hover:border-ink/40">
            {file ? file.name : t(evidence ? "Replace document…" : "Choose document…")}
            <input
              type="file"
              className="hidden"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) setFile({ name: f.name, hash: await sha256(f) });
              }}
            />
          </label>
          {file && (
            <>
              <span className="font-mono text-xs text-muted">{toHex(file.hash).slice(0, 16)}…</span>
              <Button variant="secondary" busy={busy} onClick={() => onStamp(file.hash)} className="py-1.5">
                {t("Stamp on-chain")}
              </Button>
            </>
          )}
          <span className="w-full text-xs text-muted">
            {t("Only the SHA-256 fingerprint is stored; the file never leaves your computer.")}
          </span>
        </div>
      )}
      {children}
    </li>
  );
}

function VerifyDocument({ deal }: { deal: Deal }) {
  const [result, setResult] = useState<{ name: string; match: number | null } | null>(null);
  const stamped = deal.milestones.filter((m) => m.evidence).length;
  const t = useT();
  if (stamped === 0) return null;
  return (
    <Card>
      <h2 className="font-semibold">{t("Verify a document")}</h2>
      <p className="mt-1 text-sm text-muted">
        {t("Check that a file is exactly the one stamped for a milestone. The file is hashed in your browser.")}
      </p>
      <label className="mt-4 block cursor-pointer rounded-xl border border-dashed border-line px-4 py-6 text-center text-sm text-muted hover:border-ink/40">
        {t("Choose a file to verify")}
        <input
          type="file"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            const hex = toHex(await sha256(f));
            const idx = deal.milestones.findIndex((m) => m.evidence && toHex(new Uint8Array(m.evidence)) === hex);
            setResult({ name: f.name, match: idx >= 0 ? idx : null });
          }}
        />
      </label>
      {result && (
        <div className="mt-3">
          {result.match !== null ? (
            <Notice tone="ok">
              ✓ {t("{file} matches the document stamped for milestone {n} ({title}).", {
                file: result.name,
                n: result.match + 1,
                title: t(deal.milestones[result.match].title),
              })}
            </Notice>
          ) : (
            <Notice tone="bad">✗ {t("{file} does not match any stamped document. It may have been altered.", { file: result.name })}</Notice>
          )}
        </div>
      )}
    </Card>
  );
}

function LinkEscrow({ busy, onLink }: { busy: boolean; onLink: (escrow: string) => void }) {
  const [value, setValue] = useState("");
  const valid = StrKey.isValidContract(value);
  const t = useT();
  return (
    <div className="mt-4 space-y-3 border-t border-line pt-4">
      <Field label={t("Escrow contract id")} hint={t("The Trustless Work multi-release escrow holding this deal's USDC.")}>
        <input
          className={`${inputClass} font-mono`}
          value={value}
          onChange={(e) => setValue(e.target.value.trim())}
          placeholder="C…"
        />
      </Field>
      <Button variant="secondary" className="w-full" disabled={!valid} busy={busy} onClick={() => onLink(value)}>
        {t("Link escrow")}
      </Button>
    </div>
  );
}

function Actions({
  deal,
  role,
  expired,
  allPaid,
  busy,
  connected,
  onAccept,
  onRequote,
  onComplete,
  onCancel,
}: {
  deal: Deal;
  role: Role;
  expired: boolean;
  allPaid: boolean;
  busy: string | null;
  connected: boolean;
  onAccept: () => void;
  onRequote: () => void;
  onComplete: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  const status = deal.status.tag;
  const buttons: React.ReactNode[] = [];

  if (status === "Proposed" && role === "buyer") {
    buttons.push(
      expired ? (
        <Notice key="exp" tone="warn">
          {t("The quote expired. Ask the seller to re-quote at the current rate.")}
        </Notice>
      ) : (
        <Button key="accept" className="w-full" busy={busy === "Accept"} onClick={onAccept}>
          {t("Accept terms")} · {formatUsdc(deal.usdc_amount)}
        </Button>
      ),
    );
  }
  if (status === "Proposed" && role === "seller") {
    buttons.push(
      expired ? (
        <Button key="requote" className="w-full" busy={busy === "Re-quote"} onClick={onRequote}>
          {t("Re-quote at current rate")}
        </Button>
      ) : (
        <p key="wait" className="text-sm text-muted">
          {t("Share this page with the buyer. They accept with their wallet before the quote expires.")}
        </p>
      ),
    );
  }
  if (status === "Active" && role === "buyer") {
    buttons.push(
      allPaid ? (
        <Button key="complete" className="w-full" busy={busy === "Complete"} onClick={onComplete}>
          {t("Mark deal completed")}
        </Button>
      ) : (
        <p key="pay" className="text-sm text-muted">
          {t("Approve each milestone as it is delivered. The deal can be closed once every milestone is paid out.")}
        </p>
      ),
    );
  }
  if (status === "Active" && role === "seller") {
    buttons.push(
      <p key="deliver" className="text-sm text-muted">
        {t("Stamp the shipping documents and mark each milestone delivered. The buyer then releases the USDC.")}
      </p>,
    );
  }
  if ((status === "Proposed" || status === "Accepted") && (role === "seller" || role === "buyer")) {
    buttons.push(
      <Button key="cancel" variant="danger" className="w-full" busy={busy === "Cancel"} onClick={onCancel}>
        {t("Cancel deal")}
      </Button>,
    );
  }

  return (
    <Card>
      <h2 className="font-semibold">{t("Actions")}</h2>
      <div className="mt-4 space-y-3">
        {!connected ? (
          <>
            <p className="text-sm text-muted">{t("Connect the wallet of the seller or buyer to act on this deal.")}</p>
            <div className="-mx-3">
              <ConnectOptions />
            </div>
          </>
        ) : buttons.length ? (
          buttons
        ) : (
          <p className="text-sm text-muted">
            {t(role ? "Nothing to do right now." : "Your connected account is not a party to this deal.")}
          </p>
        )}
      </div>
    </Card>
  );
}

/** What the on-chain price guard found when the rate was locked. */
function RateCheckRows({ deal }: { deal: Deal }) {
  const t = useT();
  const check = deal.rate_check;
  if (check.tag === "Unchecked") return <Row label={t("Price check")}>{t("Oracle only (no price guard)")}</Row>;
  const g = check.values[0];
  return (
    <>
      <Row label={t("Cross-check")}>
        {g.pyth_price === undefined || g.pyth_price === null ? (
          <span className="text-muted">{t("Single source: no Pyth feed for this currency yet")}</span>
        ) : (
          <span className="num">
            {t("Pyth {rate}", { rate: formatPerUsd(g.pyth_price, deal.rate_decimals, deal.currency) })} ·{" "}
            <span className="text-ok">{t("{bps} bps apart", { bps: String(g.deviation_bps ?? 0) })}</span>
            {g.market_open === false && <span className="text-muted"> · {t("FX market closed")}</span>}
          </span>
        )}
      </Row>
      <Row label={t("USDC peg")}>
        <span className="num">
          {t("{pct} from $1 · {n} sources", { pct: formatPercent(g.peg_offset_bps / 100), n: String(g.peg_sources) })}
        </span>
      </Row>
    </>
  );
}
