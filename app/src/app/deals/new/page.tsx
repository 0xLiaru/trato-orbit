"use client";

import { StrKey } from "@stellar/stellar-sdk";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { ConnectGate } from "@/components/connect";
import { PriceCheckPreview } from "@/components/price-check";
import { Address, Badge, Button, Card, CountryMark, Field, inputClass, Notice, Spinner } from "@/components/ui";
import {
  BPS_TOTAL,
  CURRENCIES,
  currencyInfo,
  DEFAULT_ARBITER,
  feeBreakdown,
  INVOICE_DECIMALS,
  PLATFORM_FEE_BPS,
  SOURCE_LABEL,
  TW_FEE_BPS,
} from "@/lib/config";
import { formatInvoice, formatNumber, formatPercent, formatPerUsd, formatUsdc, isCommaDecimal, parseAmount, timeAgo } from "@/lib/format";
import { useLang, useT } from "@/lib/i18n";
import { fetchPythUpdate } from "@/lib/pyth";
import { describeError, getQuote, submit, writeClient, type Quote } from "@/lib/trato";
import { useWallet } from "@/lib/wallet";

interface MilestoneDraft {
  title: string;
  percent: string;
}

const PRESETS: { label: string; items: MilestoneDraft[] }[] = [
  {
    label: "30 / 70",
    items: [
      { title: "Shipment (bill of lading)", percent: "30" },
      { title: "Delivery confirmed", percent: "70" },
    ],
  },
  {
    label: "50 / 50",
    items: [
      { title: "Goods shipped", percent: "50" },
      { title: "Goods received", percent: "50" },
    ],
  },
  {
    label: "20 / 30 / 50",
    items: [
      { title: "Production started", percent: "20" },
      { title: "Shipment (bill of lading)", percent: "30" },
      { title: "Delivery confirmed", percent: "50" },
    ],
  },
  { label: "100% on delivery", items: [{ title: "Delivery confirmed", percent: "100" }] },
];

const TTL_OPTIONS = [
  { label: "1 hour", value: 3_600 },
  { label: "24 hours", value: 86_400 },
  { label: "3 days", value: 259_200 },
  { label: "7 days", value: 604_800 },
];

/** "30" or "12.5" percent -> basis points; null if invalid. */
function toBps(percent: string): number | null {
  const v = Number(percent.replace(",", "."));
  if (!Number.isFinite(v) || v <= 0) return null;
  const bps = Math.round(v * 100);
  return Math.abs(bps - v * 100) < 1e-6 ? bps : null;
}

/** Same split as the contract: floor each share, the last milestone takes the remainder. */
function splitLikeContract(total: bigint, bps: number[]): bigint[] {
  const parts = bps.map((b) => (total * BigInt(b)) / BigInt(BPS_TOTAL));
  parts[parts.length - 1] = total - parts.slice(0, -1).reduce((s, p) => s + p, 0n);
  return parts;
}

export default function NewDealPage() {
  const router = useRouter();
  const wallet = useWallet();
  const t = useT();
  const lang = useLang();

  const [currency, setCurrency] = useState("TRY");
  const [amountText, setAmountText] = useState("500000");
  const [buyer, setBuyer] = useState("");
  const [arbiter, setArbiter] = useState<string>(DEFAULT_ARBITER.address);
  const [reference, setReference] = useState("");
  const [ttl, setTtl] = useState(86_400);
  // Untouched presets are translated on render; once edited, the drafts are the user's text.
  const [preset, setPreset] = useState(0);
  const [custom, setCustom] = useState<MilestoneDraft[] | null>(null);
  const milestones = custom ?? PRESETS[preset].items.map((i) => ({ ...i, title: t(i.title) }));
  const setMilestones = (update: (ms: MilestoneDraft[]) => MilestoneDraft[]) => setCustom(update(milestones));

  // Last quote result, tagged with the currency+amount it was fetched for.
  const [quoted, setQuoted] = useState<{ key: string; quote?: Quote; error?: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const commaDecimal = lang !== "en";
  const amount = useMemo(() => parseAmount(amountText, INVOICE_DECIMALS, commaDecimal), [amountText, commaDecimal]);
  const bpsList = milestones.map((m) => toBps(m.percent));
  const bpsTotal = bpsList.reduce<number>((s, b) => s + (b ?? 0), 0);

  // Live quote, debounced.
  const quoteKey = amount && amount > 0n ? `${currency}:${amount}` : null;
  useEffect(() => {
    if (!quoteKey || !amount) return;
    let alive = true;
    const timer = setTimeout(() => {
      getQuote(currency, amount)
        .then((quote) => alive && setQuoted({ key: quoteKey, quote }))
        .catch((e) => alive && setQuoted({ key: quoteKey, error: describeError(e) }));
    }, 400);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [currency, amount, quoteKey]);

  const current = quoted && quoted.key === quoteKey ? quoted : null;
  const quoting = !!quoteKey && !current;
  const quoteError = current?.error ?? null;

  const problems: string[] = [];
  if (!wallet.address) problems.push(t("Connect the seller's wallet."));
  if (!amount || amount <= 0n) problems.push(t("Enter the invoice amount."));
  if (!StrKey.isValidEd25519PublicKey(buyer)) problems.push(t("Enter the buyer's Stellar address (G…)."));
  else if (buyer === wallet.address) problems.push(t("The buyer must be a different account from yours."));
  if (!StrKey.isValidEd25519PublicKey(arbiter)) problems.push(t("Enter a valid arbiter address."));
  else if (arbiter === wallet.address || arbiter === buyer) problems.push(t("The arbiter must be independent of seller and buyer."));
  if (!reference.trim()) problems.push(t("Add an invoice reference."));
  if (milestones.some((m, i) => !m.title.trim() || bpsList[i] === null)) problems.push(t("Every milestone needs a name and a share."));
  if (bpsTotal !== BPS_TOTAL) problems.push(t("Milestone shares must add up to 100%."));

  async function onSubmit() {
    if (!wallet.address || !amount || problems.length) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      // Signed Pyth price for the on-chain cross-check (undefined for single-source currencies).
      const pyth_update = await fetchPythUpdate(currency);
      const client = writeClient(wallet.address, wallet.signTransaction);
      const tx = await client.create_deal({
        seller: wallet.address,
        buyer,
        arbiter,
        currency,
        invoice_amount: amount,
        milestones: milestones.map((m, i) => ({ title: m.title.trim(), bps: bpsList[i]! })),
        reference: reference.trim(),
        quote_ttl: BigInt(ttl),
        pyth_update,
      });
      const { result } = await submit(tx);
      router.push(`/deals/${result.toString()}`);
    } catch (e) {
      setSubmitError(describeError(e));
      setSubmitting(false);
    }
  }

  const info = currencyInfo(currency);
  const preview = current?.quote ?? null;

  if (!wallet.address) {
    return (
      <div className="mx-auto max-w-6xl px-6 py-10">
        <h1 className="text-3xl font-semibold tracking-tight">{t("New deal")}</h1>
        <div className="mt-8">
          <ConnectGate
            title={t("Connect your wallet to start")}
            text={t("You create the deal as the seller, so Trato needs your account first. Sign in with a passkey or connect a Stellar wallet.")}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl px-6 py-10">
      <h1 className="text-3xl font-semibold tracking-tight">{t("New deal")}</h1>
      <p className="mt-2 text-muted">
        {t("You are the seller. Invoice in your currency; the contract locks the USDC amount when you create the deal.")}
      </p>

      <div className="mt-8 grid gap-6 lg:grid-cols-[1fr_380px]">
        <div className="space-y-6">
          <Card>
            <h2 className="mb-4 font-semibold">{t("Invoice")}</h2>
            <div className="grid gap-4 sm:grid-cols-[180px_1fr]">
              <Field label={t("Currency")}>
                <select className={inputClass} value={currency} onChange={(e) => setCurrency(e.target.value)}>
                  {CURRENCIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code} · {t(c.name)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={t("Amount ({currency})", { currency })} hint={amount ? formatInvoice(amount, currency) : t("Up to 2 decimals")}>
                <input
                  className={`${inputClass} num`}
                  inputMode="decimal"
                  value={amountText}
                  onChange={(e) => setAmountText(e.target.value)}
                  placeholder={isCommaDecimal() ? "500.000,00" : "500,000.00"}
                />
              </Field>
            </div>
            <div className="mt-4">
              <Field label={t("Reference")} hint={t("Invoice number and goods, visible to both parties and stored on-chain.")}>
                <input
                  className={inputClass}
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  placeholder="INV-2026-014 · 20 t dried apricots, Malatya → São Paulo"
                  maxLength={200}
                />
              </Field>
            </div>
          </Card>

          <Card>
            <h2 className="mb-4 font-semibold">{t("Parties")}</h2>
            <div className="space-y-4">
              <div>
                <span className="mb-1.5 block text-sm font-medium">{t("Seller (you)")}</span>
                {wallet.address ? (
                  <Address value={wallet.address} label={wallet.label ?? undefined} />
                ) : (
                  <span className="text-sm text-muted">{t("Connect your wallet from the top right.")}</span>
                )}
              </div>
              <Field label={t("Buyer address")} hint={t("The importer who will fund the escrow.")}>
                <input
                  className={`${inputClass} font-mono`}
                  value={buyer}
                  onChange={(e) => setBuyer(e.target.value.trim())}
                  placeholder="G…"
                />
              </Field>
              {wallet.devAccounts.length > 0 && (
                <div className="-mt-2 flex flex-wrap gap-2">
                  {wallet.devAccounts
                    .filter((a) => a.address !== wallet.address && a.address !== arbiter)
                    .map((a) => (
                      <button
                        key={a.address}
                        type="button"
                        onClick={() => setBuyer(a.address)}
                        className="rounded-md border border-dashed border-line px-2 py-1 text-xs text-muted hover:text-ink"
                      >
                        {t("use demo {role}", { role: t(a.label) })}
                      </button>
                    ))}
                </div>
              )}
              <Field
                label={t("Arbiter")}
                hint={
                  arbiter === DEFAULT_ARBITER.address
                    ? `${t(DEFAULT_ARBITER.label)}. ${t("Resolves disputes in the escrow.")}`
                    : t("Resolves disputes in the escrow. Must be independent of both parties.")
                }
              >
                <input
                  className={`${inputClass} font-mono`}
                  value={arbiter}
                  onChange={(e) => setArbiter(e.target.value.trim())}
                />
              </Field>
            </div>
          </Card>

          <Card>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-semibold">{t("Milestones")}</h2>
              <div className="flex flex-wrap gap-1.5">
                {PRESETS.map((p, pi) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => {
                      setPreset(pi);
                      setCustom(null);
                    }}
                    className="rounded-md border border-line px-2.5 py-1 text-xs hover:border-ink/40"
                  >
                    {t(p.label)}
                  </button>
                ))}
              </div>
            </div>
            <ol className="space-y-3">
              {milestones.map((m, i) => (
                <li key={i} className="grid grid-cols-[24px_1fr_96px_32px] items-center gap-3">
                  <span className="font-mono text-sm text-muted">{i + 1}</span>
                  <input
                    className={inputClass}
                    value={m.title}
                    placeholder={t("Milestone name")}
                    onChange={(e) =>
                      setMilestones((ms) => ms.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))
                    }
                  />
                  <div className="relative">
                    <input
                      className={`${inputClass} num pr-7 text-right`}
                      value={m.percent}
                      inputMode="decimal"
                      onChange={(e) =>
                        setMilestones((ms) => ms.map((x, j) => (j === i ? { ...x, percent: e.target.value } : x)))
                      }
                    />
                    <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-muted">%</span>
                  </div>
                  <button
                    type="button"
                    disabled={milestones.length === 1}
                    onClick={() => setMilestones((ms) => ms.filter((_, j) => j !== i))}
                    className="h-8 w-8 rounded-md text-muted hover:bg-ink/5 hover:text-bad disabled:opacity-30"
                    aria-label={t("Remove milestone")}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ol>
            <div className="mt-4 flex items-center justify-between">
              <button
                type="button"
                disabled={milestones.length >= 10}
                onClick={() => setMilestones((ms) => [...ms, { title: "", percent: "" }])}
                className="text-sm font-medium text-accent hover:text-accent-strong disabled:opacity-40"
              >
                + {t("Add milestone")}
              </button>
              <Badge tone={bpsTotal === BPS_TOTAL ? "ok" : "warn"}>{t("Total {pct}%", { pct: bpsTotal / 100 })}</Badge>
            </div>
          </Card>
        </div>

        {/* Summary */}
        <aside className="space-y-4 lg:sticky lg:top-6 lg:self-start">
          <Card className="p-0">
            <div className="flex items-center gap-3 border-b border-line px-6 py-4">
              <CountryMark iso={info.iso} />
              <div>
                <p className="text-sm font-semibold">{t("Locked quote preview")}</p>
                <p className="text-xs text-muted">{t(SOURCE_LABEL[info.source])}</p>
              </div>
              {quoting && <Spinner className="ml-auto text-muted" />}
            </div>
            <div className="px-6 py-5">
              {preview ? (
                <>
                  <p className="text-xs text-muted">{t("Buyer pays into escrow")}</p>
                  <p className="num mt-1 text-3xl font-semibold tracking-tight">{formatUsdc(preview.usdc_amount)}</p>
                  <p className="num mt-1 text-sm text-muted">
                    {t("for {amount}", { amount: formatInvoice(preview.invoice_amount, currency) })}
                  </p>
                  <dl className="mt-4 space-y-1.5 text-sm">
                    <div className="flex justify-between">
                      <dt className="text-muted">{t("Rate")}</dt>
                      <dd className="num">{formatPerUsd(preview.rate, preview.rate_decimals, currency)}</dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-muted">{t("Oracle update")}</dt>
                      <dd>{t(timeAgo(preview.rate_timestamp))}</dd>
                    </div>
                  </dl>
                  <PriceCheckPreview currency={currency} rate={preview.rate} rateDecimals={preview.rate_decimals} />
                  <dl className="mt-4 space-y-1.5 border-t border-line pt-4 text-sm">
                    <div className="flex justify-between">
                      <dt className="text-muted">{t("Trato fee ({pct}%)", { pct: formatNumber(PLATFORM_FEE_BPS / 100) })}</dt>
                      <dd className="num text-muted">− {formatUsdc(feeBreakdown(preview.usdc_amount).trato)}</dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-muted">{t("Escrow fee ({pct}%)", { pct: formatNumber(TW_FEE_BPS / 100) })}</dt>
                      <dd className="num text-muted">− {formatUsdc(feeBreakdown(preview.usdc_amount).escrow)}</dd>
                    </div>
                    <div className="flex justify-between font-medium">
                      <dt>{t("You receive")}</dt>
                      <dd className="num">{formatUsdc(feeBreakdown(preview.usdc_amount).net)}</dd>
                    </div>
                  </dl>
                  {bpsTotal === BPS_TOTAL && (
                    <ul className="mt-4 space-y-1.5 border-t border-line pt-4 text-sm">
                      {splitLikeContract(preview.usdc_amount, bpsList.map((b) => b ?? 0)).map((part, i) => (
                        <li key={i} className="flex justify-between gap-3">
                          <span className="truncate text-muted">
                            {formatPercent((bpsList[i] ?? 0) / 100)} · {milestones[i].title || t("Untitled")}
                          </span>
                          <span className="num shrink-0">{formatUsdc(part)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              ) : quoteError ? (
                <Notice tone="warn">{t(quoteError)}</Notice>
              ) : (
                <p className="text-sm text-muted">{t("Enter an amount to see the USDC price.")}</p>
              )}
            </div>
          </Card>

          <Card>
            <Field label={t("Quote valid for")} hint={t("The buyer must accept before it expires, or you re-quote.")}>
              <select className={inputClass} value={ttl} onChange={(e) => setTtl(Number(e.target.value))}>
                {TTL_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {t(o.label)}
                  </option>
                ))}
              </select>
            </Field>
            {problems.length > 0 && (
              <ul className="mt-4 list-disc space-y-1 pl-5 text-xs text-muted">
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
            {submitError && (
              <div className="mt-4">
                <Notice tone="bad">{t(submitError)}</Notice>
              </div>
            )}
            <Button
              className="mt-4 w-full"
              disabled={problems.length > 0 || !preview}
              busy={submitting}
              onClick={onSubmit}
            >
              {t(submitting ? "Waiting for signature…" : "Create deal and lock rate")}
            </Button>
          </Card>
        </aside>
      </div>
    </div>
  );
}
