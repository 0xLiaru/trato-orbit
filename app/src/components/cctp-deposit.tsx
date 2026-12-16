"use client";

// "Pay from another chain": funds the deal's escrow with USDC from an EVM testnet through
// Circle CCTP. The payer signs two EVM transactions (approve, burn) in their own wallet; the
// app's relayer completes the mint on Stellar, so no Stellar account is needed to pay.

import { useEffect, useRef, useState } from "react";
import { createPublicClient, createWalletClient, custom, formatUnits, http, type EIP1193Provider } from "viem";
import {
  ERC20_ABI,
  SOURCE_CHAINS,
  TOKEN_MESSENGER,
  TOKEN_MESSENGER_ABI,
  burnArgs,
  chainByDomain,
  fastFeeBps,
  planBurn,
  type BurnPlan,
  type SourceChain,
} from "@/lib/cctp";
import { formatNumber } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { describeError, type Deal } from "@/lib/trato";
import { Button, Notice, Spinner } from "./ui";
import type { RunAction } from "./escrow";

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

interface Pending {
  domain: number;
  burnTx: `0x${string}`;
  amount: number;
}

type Phase = "idle" | "approving" | "burning" | "attesting" | "minted";

const storageKey = (dealId: bigint) => `trato.cctp.${dealId.toString()}`;
const short = (s: string) => `${s.slice(0, 6)}…${s.slice(-4)}`;

function loadPending(dealId: bigint): Pending | null {
  try {
    return JSON.parse(localStorage.getItem(storageKey(dealId)) ?? "null") as Pending | null;
  } catch {
    return null;
  }
}

export function CrossChainDeposit({ deal, escrowId, missing, run }: { deal: Deal; escrowId: string; missing: number; run: RunAction }) {
  const t = useT();
  // A burn still waiting for Circle (the page was reloaded mid-transfer) resumes from here.
  const [pending, setPending] = useState<Pending | null>(() => loadPending(deal.id));
  const [open, setOpen] = useState(!!pending);
  const [phase, setPhase] = useState<Phase>(pending ? "attesting" : "idle");
  const [relay, setRelay] = useState<boolean | null>(null);
  const [chain, setChain] = useState<SourceChain>((pending && chainByDomain(pending.domain)) || SOURCE_CHAINS[0]);
  const [fee, setFee] = useState<{ domain: number; bps: number } | null>(null);
  const [payer, setPayer] = useState<`0x${string}` | null>(null);
  const [held, setHeld] = useState<{ key: string; value: bigint } | null>(null);
  const [mintTx, setMintTx] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [waited, setWaited] = useState(0);
  const dealId = deal.id;
  // The parent re-creates run on every render; keep the latest without restarting the poll.
  const runRef = useRef(run);
  useEffect(() => {
    runRef.current = run;
  }, [run]);

  const plan: BurnPlan | null = fee && fee.domain === chain.domain ? planBurn(missing, fee.bps) : null;
  const balanceKey = `${payer}:${chain.key}`;
  const balance = held?.key === balanceKey ? held.value : null;

  useEffect(() => {
    fetch("/api/cctp/relay")
      .then((r) => r.json() as Promise<{ enabled: boolean }>)
      .then((b) => setRelay(b.enabled))
      .catch(() => setRelay(false));
  }, [dealId]);

  useEffect(() => {
    if (!open) return;
    fastFeeBps(chain.domain)
      .then((bps) => setFee({ domain: chain.domain, bps }))
      .catch((e: unknown) => setError(describeError(e)));
  }, [open, chain]);

  useEffect(() => {
    if (!payer) return;
    const key = `${payer}:${chain.key}`;
    createPublicClient({ chain: chain.chain, transport: http() })
      .readContract({ address: chain.usdc, abi: ERC20_ABI, functionName: "balanceOf", args: [payer] })
      .then((value) => setHeld({ key, value }))
      .catch(() => setHeld(null));
  }, [payer, chain]);

  // Poll the relay until Circle has attested the burn and the mint has landed on Stellar.
  useEffect(() => {
    if (phase !== "attesting" || !pending) return;
    let stop = false;
    const started = Date.now();
    const tick = async () => {
      while (!stop) {
        setWaited(Math.round((Date.now() - started) / 1000));
        try {
          const res = await fetch("/api/cctp/relay", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sourceDomain: pending.domain, txHash: pending.burnTx }),
          });
          const body = (await res.json()) as { status?: string; hash?: string; message?: string };
          if (!res.ok) throw new Error(body.message ?? `HTTP ${res.status}`);
          if (body.status === "minted") {
            localStorage.removeItem(storageKey(dealId));
            setMintTx(body.hash ?? null);
            setPhase("minted");
            await runRef.current("Cross-chain deposit", async () => {});
            return;
          }
        } catch (e) {
          setError(describeError(e));
        }
        await new Promise((r) => setTimeout(r, 4000));
      }
    };
    void tick();
    return () => {
      stop = true;
    };
  }, [phase, pending, dealId]);

  async function connect() {
    setError(null);
    if (!window.ethereum) return setError(t("No EVM wallet found in this browser. Install MetaMask, Rabby or another EVM wallet."));
    try {
      const [addr] = await createWalletClient({ transport: custom(window.ethereum) }).requestAddresses();
      setPayer(addr);
    } catch (e) {
      setError(describeError(e));
    }
  }

  async function pay() {
    if (!window.ethereum || !payer || !plan) return;
    setError(null);
    try {
      const wallet = createWalletClient({ account: payer, chain: chain.chain, transport: custom(window.ethereum) });
      const pub = createPublicClient({ chain: chain.chain, transport: http() });
      if ((await wallet.getChainId()) !== chain.chain.id) {
        try {
          await wallet.switchChain({ id: chain.chain.id });
        } catch {
          await wallet.addChain({ chain: chain.chain });
          await wallet.switchChain({ id: chain.chain.id });
        }
      }
      const allowance = await pub.readContract({ address: chain.usdc, abi: ERC20_ABI, functionName: "allowance", args: [payer, TOKEN_MESSENGER] });
      if (allowance < plan.amount) {
        setPhase("approving");
        const hash = await wallet.writeContract({ address: chain.usdc, abi: ERC20_ABI, functionName: "approve", args: [TOKEN_MESSENGER, plan.amount] });
        await pub.waitForTransactionReceipt({ hash });
      }
      setPhase("burning");
      const burnTx = await wallet.writeContract({
        address: TOKEN_MESSENGER,
        abi: TOKEN_MESSENGER_ABI,
        functionName: "depositForBurnWithHook",
        args: burnArgs(chain, plan, escrowId),
      });
      const receipt = await pub.waitForTransactionReceipt({ hash: burnTx });
      if (receipt.status !== "success") throw new Error("The burn transaction failed on the source chain.");
      const p: Pending = { domain: chain.domain, burnTx, amount: Number(plan.minted) / 1e6 };
      localStorage.setItem(storageKey(dealId), JSON.stringify(p));
      setPending(p);
      setPhase("attesting");
    } catch (e) {
      setPhase("idle");
      setError(describeError(e));
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full rounded-lg border border-dashed border-line px-4 py-3 text-left text-sm hover:border-ink/40"
      >
        <span className="font-medium">{t("Pay from another chain")}</span>
        <span className="mt-0.5 block text-xs text-muted">{t("USDC on Arc, Base or Ethereum testnets, moved by Circle CCTP. No Stellar account needed.")}</span>
      </button>
    );
  }

  const busy = phase === "approving" || phase === "burning" || phase === "attesting";
  const short6 = (v: bigint) => formatNumber(Number(formatUnits(v, 6)), 6, 2);

  return (
    <div className="space-y-3 rounded-lg border border-line p-4">
      <div className="flex items-baseline justify-between">
        <h4 className="text-sm font-medium">{t("Pay from another chain")}</h4>
        <span className="text-xs text-muted">Circle CCTP</span>
      </div>

      {relay === false && <Notice tone="warn">{t("Cross-chain deposits are not configured on this server.")}</Notice>}

      {phase === "idle" && (
        <>
          <div className="grid grid-cols-3 gap-2">
            {SOURCE_CHAINS.map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={() => setChain(c)}
                className={`rounded-lg border px-2 py-2 text-xs ${c.key === chain.key ? "border-accent bg-accent-soft text-accent-strong" : "border-line hover:border-ink/40"}`}
              >
                {c.name}
              </button>
            ))}
          </div>
          <dl className="space-y-1 text-xs">
            <div className="flex justify-between">
              <dt className="text-muted">{t("Burned on {chain}", { chain: chain.name })}</dt>
              <dd className="num">{plan ? `${short6(plan.amount)} USDC` : "…"}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted">{t("Circle fast transfer fee")}</dt>
              <dd className="num">{plan ? (plan.maxFee > 0n ? `≤ ${short6(plan.maxFee)} USDC` : t("none")) : "…"}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted">{t("Arrives in the escrow")}</dt>
              <dd className="num font-medium">{plan ? `${short6(plan.minted)} USDC` : "…"}</dd>
            </div>
          </dl>
          <p className="text-xs text-muted">{t(chain.gasNote)}</p>
          {!payer ? (
            <Button variant="secondary" className="w-full" onClick={connect}>
              {t("Connect EVM wallet")}
            </Button>
          ) : (
            <>
              <p className="text-xs text-muted">
                {short(payer)} · {balance === null ? "…" : t("{n} USDC on {chain}", { n: short6(balance), chain: chain.name })}
              </p>
              <Button
                className="w-full"
                disabled={!plan || !relay || (balance !== null && plan !== null && balance < plan.amount)}
                onClick={pay}
              >
                {plan ? t("Send {n} USDC to the escrow", { n: short6(plan.minted) }) : t("Send to the escrow")}
              </Button>
            </>
          )}
        </>
      )}

      {phase !== "idle" && (
        <ol className="space-y-2 text-sm">
          <Step done={phase !== "approving" && phase !== "burning"} active={phase === "approving" || phase === "burning"}>
            {phase === "approving" ? t("Approve USDC in your wallet") : t("Burn on {chain}", { chain: chain.name })}
            {pending && (
              <a className="ml-2 text-xs text-accent hover:underline" href={`${chain.explorer}/tx/${pending.burnTx}`} target="_blank" rel="noreferrer">
                tx {short(pending.burnTx)}
              </a>
            )}
          </Step>
          <Step done={phase === "minted"} active={phase === "attesting"}>
            {t("Circle attests the burn")}
            {phase === "attesting" && <span className="num ml-2 text-xs text-muted">{waited}s</span>}
          </Step>
          <Step done={phase === "minted"} active={false}>
            {t("Minted on Stellar into the escrow")}
            {mintTx && (
              <a className="ml-2 text-xs text-accent hover:underline" href={`https://stellar.expert/explorer/testnet/tx/${mintTx}`} target="_blank" rel="noreferrer">
                tx {short(mintTx)}
              </a>
            )}
          </Step>
        </ol>
      )}

      {error && <Notice tone="bad">{error}</Notice>}
      {busy && <p className="text-xs text-muted">{t("Keep this page open until the mint. If you leave, it picks up again when you reopen this deal in this browser.")}</p>}
    </div>
  );
}

function Step({ done, active, children }: { done: boolean; active: boolean; children: React.ReactNode }) {
  return (
    <li className={`flex items-center gap-2 ${done ? "text-ok" : active ? "text-ink" : "text-muted"}`}>
      <span className="inline-flex h-4 w-4 items-center justify-center">{done ? "✓" : active ? <Spinner className="h-3.5 w-3.5" /> : "○"}</span>
      <span>{children}</span>
    </li>
  );
}
