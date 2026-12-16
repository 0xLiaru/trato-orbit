"use client";

import { shortAddress } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { useWallet } from "@/lib/wallet";
import { Card } from "./ui";

const ROLE_HINT: Record<string, string> = {
  seller: "Exporter: issues the invoice, ships, gets paid",
  buyer: "Importer: accepts the rate, funds the escrow, approves",
  arbiter: "Dispute desk: splits a disputed milestone",
};

/** Every way to sign in: passkey, any Stellar wallet (through Wallets Kit) and, on local builds, the demo roles. */
export function ConnectOptions({ onDone }: { onDone?: () => void }) {
  const w = useWallet();
  const t = useT();
  const done = () => onDone?.();

  return (
    <>
      {w.passkeyAvailable && (
        <>
          <MenuItem
            onClick={async () => {
              done();
              await w.signInWithPasskey();
            }}
          >
            <span className="font-medium">{t("Sign in with passkey")}</span>
            <span className="block text-xs text-muted">{t("Face ID, Touch ID or Windows Hello")}</span>
          </MenuItem>
          <MenuItem
            onClick={async () => {
              done();
              await w.createPasskeyAccount();
            }}
          >
            <span className="font-medium">{t("Create account with passkey")}</span>
            <span className="block text-xs text-muted">{t("No extension or seed phrase. Funded on testnet.")}</span>
          </MenuItem>
          <div className="my-1 border-t border-line" />
        </>
      )}
      <MenuItem
        onClick={async () => {
          // Close the menu first so the wallet picker opens on a clean page.
          done();
          await w.connectWallet();
        }}
      >
        <span className="font-medium">{t("Stellar wallet")}</span>
        <span className="block text-xs text-muted">{t("Varial, xBull, Lobstr, MetaMask and more")}</span>
      </MenuItem>
      {w.devAccounts.length > 0 && (
        <details className="group mt-1 border-t border-line pt-1">
          <summary className="flex cursor-pointer list-none items-center justify-between rounded-lg px-3 py-2 text-sm hover:bg-ink/5">
            <span>
              <span className="font-medium">{t("Demo roles")}</span>
              <span className="block text-xs text-muted">{t("Test accounts to play each side of a deal")}</span>
            </span>
            <span className="text-muted transition-transform group-open:rotate-90">›</span>
          </summary>
          <p className="px-3 pt-1 pb-2 text-xs leading-relaxed text-muted">
            {t("Pre-funded testnet accounts, available only on this local build. Switch between them to walk one deal through every step without three separate wallets.")}
          </p>
          {w.devAccounts.map((a) => (
            <MenuItem
              key={a.address}
              onClick={() => {
                w.connectDev(a.address);
                done();
              }}
            >
              <span className="flex items-baseline justify-between gap-2">
                <span className="font-medium capitalize">{t(a.label)}</span>
                <span className="font-mono text-[11px] text-muted">{shortAddress(a.address, 4)}</span>
              </span>
              <span className="block text-xs text-muted">{t(ROLE_HINT[a.label.toLowerCase()] ?? "Test account")}</span>
            </MenuItem>
          ))}
        </details>
      )}
    </>
  );
}

/** Shown in place of a form or action panel until a wallet is connected. */
export function ConnectGate({ title, text }: { title: string; text: string }) {
  const w = useWallet();
  const t = useT();
  return (
    <Card className="max-w-md">
      <h2 className="font-semibold">{title}</h2>
      <p className="mt-1 text-sm text-muted">{text}</p>
      <div className="-mx-3 mt-4">
        <ConnectOptions />
      </div>
      {w.connecting && <p className="mt-3 text-xs text-muted">{t("Connecting…")}</p>}
      {w.error && <p className="mt-3 rounded-lg bg-bad-soft px-3 py-2 text-xs text-bad">{t(w.error)}</p>}
    </Card>
  );
}

export function MenuItem({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button onClick={onClick} className="block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-ink/5">
      {children}
    </button>
  );
}
