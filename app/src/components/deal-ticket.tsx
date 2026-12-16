"use client";

import { LEGACY_TRATO, NETWORK } from "@/lib/config";
import { formatNumber, formatPercent } from "@/lib/format";
import { useT } from "@/lib/i18n";

/**
 * Hero illustration: deal #2 as it actually ran on testnet (500,000 TRY invoice, rate
 * locked by the contract, two milestones paid out of a Trustless Work escrow).
 */
export function DealTicket() {
  const t = useT();
  return (
    <div className="relative">
      {/* soft backdrop */}
      <div aria-hidden className="absolute -inset-6 -z-10 rounded-[2rem] bg-gradient-to-br from-accent-soft via-paper to-ok-soft/60" />

      <div className="overflow-hidden rounded-2xl border border-line bg-card shadow-[0_24px_60px_-30px_rgba(20,32,46,0.35)]">
        {/* route */}
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <div className="flex items-center gap-3">
            <Place iso="TR" city="Malatya" role={t("Exporter")} />
            <svg viewBox="0 0 64 12" className="h-3 w-14 text-accent" aria-hidden>
              <path d="M0 6h58" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 3" />
              <path d="M56 1l6 5-6 5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            </svg>
            <Place iso="BR" city="São Paulo" role={t("Importer")} />
          </div>
          <span className="rounded-full bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok">{t("Completed")}</span>
        </div>

        {/* amounts */}
        <div className="grid grid-cols-2 gap-4 px-5 py-5">
          <div>
            <p className="text-xs text-muted">{t("Invoice")}</p>
            <p className="num mt-1 text-2xl font-semibold">{formatNumber(500000, 0)} TRY</p>
            <p className="mt-1 text-xs text-muted">{t("20 t dried apricots")}</p>
          </div>
          <div className="text-right">
            <p className="text-xs text-muted">{t("Locked on-chain")}</p>
            <p className="num mt-1 text-2xl font-semibold text-accent">{formatNumber(9795.1, 2, 2)} USDC</p>
            <p className="num mt-1 text-xs text-muted">1 USD = {formatNumber(51.0459, 4)} TRY · Reflector</p>
          </div>
        </div>

        {/* milestones */}
        <div className="space-y-3 border-t border-line px-5 py-4">
          <Milestone title={t("Shipment · bill of lading")} pct={30} usdc={formatNumber(2938.53, 2, 2)} state={t("Paid to seller")} tone="ok" fill={100} />
          <Milestone title={t("Delivery confirmed")} pct={70} usdc={formatNumber(6856.57, 2, 2)} state={t("Dispute resolved 50/50")} tone="accent" fill={100} split />
        </div>

        {/* proof strip */}
        <div className="flex flex-wrap items-center gap-2 border-t border-line bg-paper/60 px-5 py-3 text-[11px] text-muted">
          <Chip>{t("Soroban deal contract")}</Chip>
          <Chip>{t("Reflector FX oracle")}</Chip>
          <Chip>{t("Trustless Work escrow")}</Chip>
          <a
            href={`${NETWORK.explorer}/contract/${LEGACY_TRATO}`}
            target="_blank"
            rel="noreferrer"
            className="ml-auto font-medium text-accent hover:underline"
          >
            {t("Open on testnet")} →
          </a>
        </div>
      </div>

    </div>
  );
}

function Place({ iso, city, role }: { iso: string; city: string; role: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-ink font-mono text-[11px] font-semibold text-paper">
        {iso}
      </span>
      <span className="leading-tight">
        <span className="block text-sm font-medium">{city}</span>
        <span className="block text-[11px] text-muted">{role}</span>
      </span>
    </div>
  );
}

function Milestone({
  title,
  pct,
  usdc,
  state,
  tone,
  fill,
  split,
}: {
  title: string;
  pct: number;
  usdc: string;
  state: string;
  tone: "ok" | "accent";
  fill: number;
  split?: boolean;
}) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span>
          <span className="mr-2 font-mono text-xs text-muted">{formatPercent(pct)}</span>
          {title}
        </span>
        <span className="num font-medium">{usdc}</span>
      </div>
      <div className="mt-1.5 flex h-1.5 overflow-hidden rounded-full bg-line">
        {split ? (
          <>
            <div className="h-full bg-ok" style={{ width: `${fill / 2}%` }} />
            <div className="h-full bg-accent" style={{ width: `${fill / 2}%` }} />
          </>
        ) : (
          <div className={`h-full ${tone === "ok" ? "bg-ok" : "bg-accent"}`} style={{ width: `${fill}%` }} />
        )}
      </div>
      <p className={`mt-1 text-[11px] ${tone === "ok" ? "text-ok" : "text-accent-strong"}`}>{state}</p>
    </div>
  );
}

function Chip({ children }: { children: React.ReactNode }) {
  return <span className="rounded-full border border-line bg-card px-2 py-0.5">{children}</span>;
}
