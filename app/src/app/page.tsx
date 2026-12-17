"use client";

import Link from "next/link";
import { DealTicket } from "@/components/deal-ticket";
import { LiveRates } from "@/components/live-rates";
import { NetworkStats } from "@/components/network-stats";
import { CONTRACTS, NETWORK, USDC } from "@/lib/config";
import { useT } from "@/lib/i18n";

const STEPS = [
  {
    n: "01",
    title: "Invoice in your currency",
    body: "The seller creates a deal in pesos, reais, soles or lira, and splits it into milestones such as shipment and delivery.",
    tag: "create_deal",
  },
  {
    n: "02",
    title: "Rate locked on-chain",
    body: "The Trato contract reads the FX rate from the Reflector oracle and locks the USDC amount. Neither side carries currency risk while goods are in transit.",
    tag: "quote · accept_deal",
  },
  {
    n: "03",
    title: "Paid per milestone",
    body: "The buyer funds a Trustless Work escrow in USDC. Each milestone is released when it is approved, with an arbiter for disputes.",
    tag: "fund · approve · release",
  },
  {
    n: "04",
    title: "Proof that can't be changed",
    body: "Shipping documents are fingerprinted (SHA-256) and stamped on-chain, so both sides can later prove what was delivered and when.",
    tag: "submit_evidence",
  },
];

const COMPARISON: { row: string; wire: string; lc: string; trato: string }[] = [
  { row: "Time to settle", wire: "1–5 business days", lc: "5–10 business days", trato: "Seconds per milestone" },
  { row: "Typical cost", wire: "$25–50 fee + 2–4% FX spread", lc: "0.75–2% of deal value", trato: "0.8% all-in (0.5% Trato + 0.3% escrow), network fee under a cent" },
  { row: "Currency risk", wire: "Carried by one side until paid", lc: "Carried by one side until paid", trato: "Rate locked when the buyer accepts" },
  { row: "Payment protection", wire: "None after sending", lc: "Bank checks documents", trato: "Escrow released per milestone, arbiter for disputes" },
  { row: "Proof of delivery", wire: "Emails and PDFs", lc: "Paper documents", trato: "SHA-256 stamps on-chain, verifiable by anyone" },
];

const explorer = (kind: "contract" | "account", id: string) => `${NETWORK.explorer}/${kind}/${id}`;

export default function Home() {
  const t = useT();
  return (
    <div className="mx-auto max-w-6xl px-6">
      {/* Hero */}
      <section className="grid items-center gap-14 py-16 lg:grid-cols-[1.05fr_1fr] lg:py-24">
        <div>
          <p className="mb-4 inline-flex items-center gap-2 rounded-full border border-line bg-card px-3 py-1 text-xs font-medium text-accent">
            <span className="h-1.5 w-1.5 rounded-full bg-accent" /> {t("Cross-border trade on Stellar")}
          </p>
          <h1 className="text-4xl font-semibold leading-[1.1] tracking-tight sm:text-5xl lg:text-6xl">
            {t("Invoice in your currency.")}
            <br />
            <span className="text-accent">{t("Settle in USDC.")}</span>
          </h1>
          <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted">
            {t("Trato lets exporters and importers across Latin America and Türkiye close deals with an exchange rate locked on-chain and payment released milestone by milestone. No SWIFT wait, no letter of credit, no currency surprise.")}
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link
              href="/deals/new"
              className="rounded-lg bg-accent px-5 py-3 text-sm font-medium text-white shadow-sm transition-colors hover:bg-accent-strong"
            >
              {t("Create a deal")}
            </Link>
            <Link
              href="/deals"
              className="rounded-lg border border-line bg-card px-5 py-3 text-sm font-medium transition-colors hover:border-ink/40"
            >
              {t("Browse deals")}
            </Link>
          </div>
          <ul className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted">
            <li>✓ {t("Sign in with a passkey")}</li>
            <li>✓ {t("7 currencies")}</li>
            <li>✓ {t("Live on Stellar testnet")}</li>
          </ul>
        </div>
        <DealTicket />
      </section>

      {/* Live numbers */}
      <section className="pb-16">
        <NetworkStats />
      </section>

      {/* How it works */}
      <section className="border-t border-line py-16">
        <SectionHead
          kicker={t("How it works")}
          title={t("From invoice to payout in four steps")}
          body={t("Each step is a call on a Stellar smart contract, so both sides see the same state at the same time.")}
        />
        <ol className="relative mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          <div aria-hidden className="absolute top-5 right-8 left-8 hidden h-px bg-line lg:block" />
          {STEPS.map((s) => (
            <li key={s.n} className="relative">
              <span className="relative z-10 inline-flex h-10 w-10 items-center justify-center rounded-full border border-line bg-card font-mono text-sm text-accent">
                {s.n}
              </span>
              <h3 className="mt-4 font-semibold">{t(s.title)}</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted">{t(s.body)}</p>
              <p className="mt-3 inline-block rounded-md bg-ink/5 px-2 py-0.5 font-mono text-[11px] text-ink/70">{s.tag}</p>
            </li>
          ))}
        </ol>
      </section>

      {/* Rates */}
      <section className="grid gap-10 border-t border-line py-16 lg:grid-cols-[1fr_1.1fr]">
        <div>
          <SectionHead
            kicker={t("Live FX")}
            title={t("The rate comes from an oracle, not from us")}
            body={t("When a deal is created the contract itself reads Reflector's FX feed, rejects prices older than 30 minutes and stores the rate with its timestamp. Nobody can quote a better or worse rate by hand.")}
          />
          <div className="mt-8 space-y-4 text-sm">
            <SourceRow
              title={t("Reflector FX · testnet")}
              body={t("ARS, BRL and MXN are read directly from Reflector's testnet oracle.")}
            />
            <SourceRow
              title={t("Reflector FX · mainnet relay")}
              body={t("TRY, CLP, COP and PEN only exist on Reflector mainnet. A relayer copies those prices, with their original timestamps, into Trato's proxy oracle every few minutes.")}
            />
          </div>
        </div>
        <LiveRates />
      </section>

      {/* Comparison */}
      <section className="border-t border-line py-16">
        <SectionHead
          kicker={t("Why Trato")}
          title={t("Compared with how trade is paid today")}
          body={t("Typical figures for a mid-size shipment between Latin America and Türkiye.")}
        />
        <div className="mt-10 overflow-x-auto rounded-2xl border border-line bg-card">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead>
              <tr className="border-b border-line text-xs text-muted">
                <th className="px-5 py-3 font-medium" />
                <th className="px-5 py-3 font-medium">{t("Bank wire (SWIFT)")}</th>
                <th className="px-5 py-3 font-medium">{t("Letter of credit")}</th>
                <th className="bg-accent-soft/60 px-5 py-3 font-semibold text-accent-strong">Trato</th>
              </tr>
            </thead>
            <tbody>
              {COMPARISON.map((r) => (
                <tr key={r.row} className="border-b border-line last:border-0">
                  <td className="px-5 py-3.5 font-medium">{t(r.row)}</td>
                  <td className="px-5 py-3.5 text-muted">{t(r.wire)}</td>
                  <td className="px-5 py-3.5 text-muted">{t(r.lc)}</td>
                  <td className="bg-accent-soft/30 px-5 py-3.5 font-medium">{t(r.trato)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Architecture */}
      <section className="border-t border-line py-16">
        <SectionHead
          kicker={t("Under the hood")}
          title={t("Every piece is on-chain and open to inspect")}
          body={t("Click any box to see the contract or account on Stellar Expert.")}
        />
        <div className="mt-10 grid items-stretch gap-4 lg:grid-cols-[1fr_auto_1.2fr_auto_1fr]">
          <div className="flex flex-col gap-4">
            <ArchBox
              title={t("Reflector FX oracle")}
              sub={t("testnet · ARS, BRL, MXN")}
              href={explorer("contract", "CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W")}
            />
            <ArchBox
              title={t("Mainnet relayer")}
              sub="GitHub Actions · TRY, CLP, COP, PEN"
              href="https://github.com/0xLiaru/trato/actions/workflows/relay-fx.yml"
            />
          </div>
          <Arrow />
          <div className="flex flex-col gap-4">
            <ArchBox
              title={t("FX proxy oracle")}
              sub={t("Soroban · routes each currency to its source")}
              href={explorer("contract", CONTRACTS.fxProxy)}
              emphasis
            />
            <ArchBox
              title={t("Trato deal contract")}
              sub={t("Soroban · terms, locked rate, milestones, document stamps")}
              href={explorer("contract", CONTRACTS.trato)}
              emphasis
            />
          </div>
          <Arrow />
          <div className="flex flex-col gap-4">
            <ArchBox
              title={t("Trustless Work escrow")}
              sub={t("multi-release · one per deal")}
              href="https://www.trustlesswork.com"
            />
            <ArchBox title="USDC" sub={t("Circle testnet asset")} href={explorer("account", USDC.issuer)} />
          </div>
        </div>
        <p className="mt-6 text-center text-xs text-muted">
          {t("55 contract tests · open source on")}{" "}
          <a href="https://github.com/0xLiaru/trato" className="underline decoration-dotted hover:text-ink">
            GitHub
          </a>
        </p>
      </section>

      {/* CTA */}
      <section className="mb-16 rounded-3xl bg-ink px-8 py-12 text-paper sm:px-12">
        <div className="flex flex-wrap items-center justify-between gap-6">
          <div>
            <h2 className="text-2xl font-semibold tracking-tight">{t("Try a full deal in two minutes")}</h2>
            <p className="mt-2 max-w-xl text-sm text-paper/70">
              {t("Create an account with a passkey, invoice in your currency, and watch the rate lock and the escrow pay out on Stellar testnet.")}
            </p>
          </div>
          <Link
            href="/deals/new"
            className="rounded-lg bg-accent px-5 py-3 text-sm font-medium text-white transition-colors hover:bg-accent-strong"
          >
            {t("Create a deal")} →
          </Link>
        </div>
      </section>
    </div>
  );
}

function SectionHead({ kicker, title, body }: { kicker: string; title: string; body: string }) {
  return (
    <div className="max-w-2xl">
      <p className="text-xs font-semibold uppercase tracking-wider text-accent">{kicker}</p>
      <h2 className="mt-2 text-3xl font-semibold tracking-tight">{title}</h2>
      <p className="mt-3 leading-relaxed text-muted">{body}</p>
    </div>
  );
}

function SourceRow({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex gap-3">
      <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-accent" />
      <p>
        <span className="font-medium">{title}.</span> <span className="text-muted">{body}</span>
      </p>
    </div>
  );
}

function ArchBox({ title, sub, href, emphasis }: { title: string; sub: string; href: string; emphasis?: boolean }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={`block flex-1 rounded-xl border px-4 py-4 transition-colors hover:border-ink/40 ${
        emphasis ? "border-accent/40 bg-accent-soft/40" : "border-line bg-card"
      }`}
    >
      <p className="font-medium">{title}</p>
      <p className="mt-1 text-xs text-muted">{sub}</p>
    </a>
  );
}

function Arrow() {
  return (
    <div aria-hidden className="flex items-center justify-center text-muted">
      <svg viewBox="0 0 24 24" className="h-5 w-5 rotate-90 lg:rotate-0">
        <path d="M4 12h15M14 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="1.6" />
      </svg>
    </div>
  );
}
