"use client";

// The deal's own deposit address (CAP-84 muxed contract address: escrow + deal id), with a
// one-click payment from any connected Stellar account and a checker for addresses a payer
// was sent by someone else.

import type { SignTransaction } from "@stellar/stellar-sdk/contract";
import { useState } from "react";
import { checkDepositAddress, depositAddress, payDepositAddress, type AddressCheck } from "@/lib/deposit";
import { formatNumber, formatUsdc } from "@/lib/format";
import { useT } from "@/lib/i18n";
import type { Deal } from "@/lib/trato";
import { Button, Notice } from "./ui";
import type { RunAction, Role } from "./escrow";

export function DepositAddress({
  deal,
  escrowId,
  missing,
  me,
  role,
  sign,
  busy,
  run,
}: {
  deal: Deal;
  escrowId: string;
  missing: number;
  me: string | null;
  role: Role;
  sign: SignTransaction;
  busy: string | null;
  run: RunAction;
}) {
  const t = useT();
  const w = depositAddress(escrowId, deal.id);
  const [copied, setCopied] = useState(false);
  const [amount, setAmount] = useState(String(missing));
  const value = Number(amount.replace(",", "."));
  const valid = value > 0 && value <= missing + 1e-7;
  const canPay = !!me && role !== "seller" && role !== "arbiter";

  return (
    <div className="space-y-3 rounded-lg border border-line p-4">
      <div className="flex items-baseline justify-between">
        <h4 className="text-sm font-medium">{t("Deal deposit address")}</h4>
        <span className="text-xs text-muted">CAP-84 · Protocol 30</span>
      </div>
      <div className="flex items-start gap-2">
        <code className="min-w-0 flex-1 rounded bg-ink/5 px-2 py-1.5 font-mono text-xs break-all">{w}</code>
        <button
          type="button"
          onClick={() => {
            navigator.clipboard.writeText(w);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }}
          className="shrink-0 pt-1.5 text-xs text-muted hover:text-ink"
        >
          {copied ? t("copied") : t("copy")}
        </button>
      </div>
      <p className="text-xs text-muted">
        {t(
          "Any Stellar wallet can pay USDC to this address: it lands straight in this deal's escrow and the payment carries the deal number #{id}. Exchange withdrawals cannot send to it yet.",
          { id: deal.id.toString() },
        )}
      </p>

      {canPay && (
        <div className="flex gap-2">
          <input
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="num w-32 rounded-lg border border-line bg-card px-3 py-2 text-sm"
            aria-label={t("Amount in USDC")}
          />
          <Button
            variant="secondary"
            className="flex-1"
            busy={busy === "Pay deposit address"}
            disabled={!valid}
            onClick={() => run("Pay deposit address", () => payDepositAddress(me!, w, value, sign))}
          >
            {t("Pay {n} USDC from this wallet", { n: valid ? formatNumber(value, 7) : "…" })}
          </Button>
        </div>
      )}

      <AddressChecker />
    </div>
  );
}

function AddressChecker() {
  const t = useT();
  const [input, setInput] = useState("");
  const [result, setResult] = useState<AddressCheck | null>(null);
  const [checking, setChecking] = useState(false);

  async function check() {
    setChecking(true);
    try {
      setResult(await checkDepositAddress(input));
    } finally {
      setChecking(false);
    }
  }

  return (
    <details className="text-xs">
      <summary className="cursor-pointer text-muted hover:text-ink">{t("Check an address you were sent")}</summary>
      <div className="mt-2 flex gap-2">
        <input
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
            setResult(null);
          }}
          placeholder="W…"
          className="min-w-0 flex-1 rounded-lg border border-line bg-card px-3 py-2 font-mono text-xs"
          aria-label={t("Deposit address to check")}
        />
        <Button variant="secondary" busy={checking} disabled={!input.trim()} onClick={check}>
          {t("Check")}
        </Button>
      </div>
      {result && (
        <div className="mt-2">
          {result.kind === "ok" && (
            <Notice tone="ok">
              {t("This is the deposit address of deal #{id}: {ref}. It pays that deal's escrow ({usdc}).", {
                id: result.deal.id.toString(),
                ref: result.deal.reference,
                usdc: formatUsdc(result.deal.usdc_amount),
              })}
            </Notice>
          )}
          {result.kind === "mismatch" && (
            <Notice tone="bad">
              {t("Do not pay: this address names deal #{id} but does not pay that deal's escrow.", { id: result.id.toString() })}
            </Notice>
          )}
          {result.kind === "unknown" && (
            <Notice tone="bad">{t("Do not pay: no Trato deal #{id} exists.", { id: result.id.toString() })}</Notice>
          )}
          {result.kind === "invalid" && <Notice tone="warn">{t("Not a deposit address. Deposit addresses start with W.")}</Notice>}
        </div>
      )}
    </details>
  );
}
