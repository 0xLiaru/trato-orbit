"use client";

import { useEffect, useState } from "react";
import { Badge, Notice, Spinner } from "@/components/ui";
import { formatPercent, formatPerUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { deviationBps, getGuardRule, getPeg, previewPyth, type CurrencyGuard, type PegStatus, type PythPreview } from "@/lib/price-guard";

/** How often the peg and the Pyth price are refreshed while the form is open. */
const REFRESH_MS = 30_000;

interface Checks {
  rule: CurrencyGuard | null;
  peg: PegStatus | null;
  pyth: PythPreview | null;
}

/**
 * Shows, before the seller signs, the checks the price guard will run on this rate: the Pyth
 * cross-check (or that the currency is single-source) and the USDC peg. The contract repeats
 * them with a fresh signed update when the deal is created; this is a preview.
 */
export function PriceCheckPreview({ currency, rate, rateDecimals }: { currency: string; rate: bigint; rateDecimals: number }) {
  const t = useT();
  const [checks, setChecks] = useState<{ currency: string; value: Checks } | null>(null);

  useEffect(() => {
    let alive = true;
    async function load() {
      const [rule, peg] = await Promise.all([getGuardRule(currency).catch(() => null), getPeg().catch(() => null)]);
      const feed = rule?.pyth_feed;
      const pyth = feed === undefined || feed === null ? null : await previewPyth(currency, rule!.pyth_inverted);
      if (alive) setChecks({ currency, value: { rule, peg, pyth } });
    }
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [currency]);

  const c = checks?.currency === currency ? checks.value : null;
  const reflector = Number(rate) / 10 ** rateDecimals;

  let crossCheck: React.ReactNode;
  let blocked: string | null = null;
  if (!c) {
    crossCheck = <Spinner className="text-muted" />;
  } else if (!c.rule) {
    crossCheck = <span className="text-bad">{t("No price guard rule")}</span>;
    blocked = "This currency has no price guard rule yet.";
  } else if (!c.pyth) {
    crossCheck = <Badge tone="neutral">{t("Single source")}</Badge>;
  } else if (c.pyth.state === "unconfigured") {
    crossCheck = <Badge tone="warn">{t("Pyth not configured")}</Badge>;
    blocked = "Pyth Pro is not configured on this server, so this currency cannot be locked here yet.";
  } else if (c.pyth.state === "error") {
    crossCheck = <span className="text-bad">{t(c.pyth.message)}</span>;
  } else {
    const bps = deviationBps(reflector, c.pyth.usdPerUnit);
    const limit = c.rule.max_deviation_bps;
    const pythRate = BigInt(Math.round(c.pyth.usdPerUnit * 10 ** rateDecimals));
    crossCheck = (
      <span className="num">
        {t("Pyth {rate}", { rate: formatPerUsd(pythRate, rateDecimals, currency) })} ·{" "}
        <span className={bps <= limit ? "text-ok" : "text-bad"}>
          {t("{bps} of {limit} bps", { bps: String(bps), limit: String(limit) })}
        </span>
        {!c.pyth.marketOpen && <span className="text-muted"> · {t("FX market closed")}</span>}
      </span>
    );
    if (bps > limit) blocked = "Reflector and Pyth disagree on this rate by more than the allowed limit, so it was not locked. Try again in a few minutes.";
  }

  let peg: React.ReactNode;
  if (!c) peg = <Spinner className="text-muted" />;
  else if (!c.peg) peg = <span className="text-muted">{t("unavailable")}</span>;
  else {
    peg = (
      <span className={`num ${c.peg.ok ? "text-ok" : "text-bad"}`}>
        {t("{pct} from $1 · {n} sources", {
          pct: formatPercent(c.peg.max_offset_bps / 100),
          n: String(c.peg.fresh_sources),
        })}
      </span>
    );
    if (!c.peg.ok)
      blocked ??=
        c.peg.fresh_sources === 0
          ? "The USDC price could not be confirmed by enough sources right now."
          : "USDC is trading off its $1 peg, so new rates are not locked until it recovers.";
  }

  return (
    <div className="mt-4 border-t border-line pt-4">
      <p className="text-xs font-medium uppercase tracking-wide text-muted">{t("Checked on-chain before locking")}</p>
      <dl className="mt-2 space-y-1.5 text-sm">
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted">{t("Cross-check")}</dt>
          <dd className="text-right">{crossCheck}</dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted">{t("USDC peg")}</dt>
          <dd className="text-right">{peg}</dd>
        </div>
      </dl>
      {c && !blocked && c.rule && !c.pyth && (
        <p className="mt-2 text-xs text-muted">{t("Pyth does not quote this currency yet, so the rate comes from Reflector alone.")}</p>
      )}
      {blocked && (
        <div className="mt-3">
          <Notice tone="warn">{t(blocked)}</Notice>
        </div>
      )}
    </div>
  );
}
