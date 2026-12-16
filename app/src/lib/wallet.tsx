"use client";

import { Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import type { SignTransaction } from "@stellar/stellar-sdk/contract";
import { createContext, useCallback, useContext, useMemo, useState, useSyncExternalStore } from "react";
import { NETWORK } from "./config";
import { createPasskey, ensureFunded, passkeySupported, unlockPasskey } from "./passkey";
import { disconnectKit, pickWallet, signWithKit, VARIAL_ID } from "./wallets-kit";

/** "kit" is any browser wallet connected through Stellar Wallets Kit (Varial, xBull, Lobstr, MetaMask, …). */
export type WalletKind = "kit" | "dev" | "passkey";

export interface DevAccount {
  label: string;
  address: string;
}

interface WalletState {
  address: string | null;
  kind: WalletKind | null;
  label: string | null;
  /** Name of the browser wallet when kind is "kit", e.g. "xBull". */
  walletName: string | null;
  connecting: boolean;
  error: string | null;
  devAccounts: DevAccount[];
  passkeyAvailable: boolean;
  connectWallet: () => Promise<void>;
  createPasskeyAccount: () => Promise<void>;
  signInWithPasskey: () => Promise<void>;
  connectDev: (address: string) => void;
  disconnect: () => void;
  signTransaction: SignTransaction;
}

const WalletContext = createContext<WalletState | null>(null);
const STORAGE_KEY = "trato.wallet";

/**
 * Local development only: NEXT_PUBLIC_DEV_ACCOUNTS="seller:S...,buyer:S..." lets you
 * act as several testnet accounts without a browser wallet. Ignored in production builds.
 */
function loadDevKeys(): Map<string, { label: string; kp: Keypair }> {
  const map = new Map<string, { label: string; kp: Keypair }>();
  if (process.env.NODE_ENV !== "development") return map;
  const raw = process.env.NEXT_PUBLIC_DEV_ACCOUNTS ?? "";
  for (const entry of raw.split(",")) {
    const [label, secret] = entry.split(":").map((s) => s?.trim());
    if (!label || !secret) continue;
    try {
      const kp = Keypair.fromSecret(secret);
      map.set(kp.publicKey(), { label, kp });
    } catch {
      // ignore malformed entries
    }
  }
  return map;
}

// The connected session lives in localStorage so it survives reloads and syncs across tabs.
const SESSION_EVENT = "trato:wallet";

function subscribeSession(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(SESSION_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(SESSION_EVENT, onChange);
  };
}

interface Session {
  address: string;
  kind: WalletKind;
  /** Passkey sessions: which passkey derives the key. */
  credentialId?: string;
  /** Kit sessions: which wallet module signs, and its display name. */
  walletId?: string;
  walletName?: string;
}

/** Passkey keys live in memory only, for this page session; a reload asks for the passkey again. */
const unlockedPasskeys = new Map<string, Keypair>();

function writeSession(session: Session | null) {
  if (session) localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  else localStorage.removeItem(STORAGE_KEY);
  window.dispatchEvent(new Event(SESSION_EVENT));
}

function parseSession(raw: string | null): Session | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as {
      address?: unknown;
      kind?: unknown;
      credentialId?: unknown;
      walletId?: unknown;
      walletName?: unknown;
    };
    if (typeof s.address !== "string") return null;
    if (s.kind === "dev") return { address: s.address, kind: "dev" };
    if (s.kind === "kit" && typeof s.walletId === "string") {
      const walletName = typeof s.walletName === "string" ? s.walletName : undefined;
      return { address: s.address, kind: "kit", walletId: s.walletId, walletName };
    }
    // Sessions saved before the kit was added: Freighter is now Varial.
    if (s.kind === "freighter") return { address: s.address, kind: "kit", walletId: VARIAL_ID, walletName: "Varial" };
    if (s.kind === "passkey" && typeof s.credentialId === "string") {
      return { address: s.address, kind: "passkey", credentialId: s.credentialId };
    }
  } catch {
    // fall through
  }
  return null;
}

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const devKeys = useMemo(() => loadDevKeys(), []);
  const devAccounts = useMemo(
    () => Array.from(devKeys, ([address, { label }]) => ({ address, label })),
    [devKeys],
  );

  const raw = useSyncExternalStore(
    subscribeSession,
    () => localStorage.getItem(STORAGE_KEY),
    () => null,
  );
  const session = useMemo(() => {
    const s = parseSession(raw);
    return s && (s.kind !== "dev" || devKeys.has(s.address)) ? s : null;
  }, [raw, devKeys]);
  const address = session?.address ?? null;
  const kind = session?.kind ?? null;
  const credentialId = session?.credentialId;
  const walletId = session?.walletId;
  const walletName = session?.walletName ?? null;
  const passkeyAvailable = useSyncExternalStore(
    () => () => {},
    passkeySupported,
    () => false,
  );

  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);


  const connectWallet = useCallback(async () => {
    setConnecting(true);
    setError(null);
    try {
      const picked = await pickWallet();
      if (picked) {
        writeSession({
          address: picked.address,
          kind: "kit",
          walletId: picked.walletId,
          walletName: picked.walletName,
        });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setConnecting(false);
    }
  }, []);

  /** Shared wrapper for passkey flows: derive the key, make sure the account exists, store the session. */
  const passkeyFlow = useCallback(async (get: () => ReturnType<typeof unlockPasskey>) => {
    setConnecting(true);
    setError(null);
    try {
      const { credentialId: id, keypair } = await get();
      const addr = keypair.publicKey();
      await ensureFunded(addr);
      unlockedPasskeys.set(addr, keypair);
      writeSession({ address: addr, kind: "passkey", credentialId: id });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setConnecting(false);
    }
  }, []);

  const createPasskeyAccount = useCallback(
    () => passkeyFlow(() => createPasskey(`Trato ${new Date().toISOString().slice(0, 10)}`)),
    [passkeyFlow],
  );
  const signInWithPasskey = useCallback(() => passkeyFlow(() => unlockPasskey()), [passkeyFlow]);

  const connectDev = useCallback(
    (a: string) => {
      if (devKeys.has(a)) {
        setError(null);
        writeSession({ address: a, kind: "dev" });
      }
    },
    [devKeys],
  );

  const disconnect = useCallback(() => {
    unlockedPasskeys.clear();
    if (kind === "kit") void disconnectKit();
    writeSession(null);
  }, [kind]);

  const signTransaction = useCallback<SignTransaction>(
    async (xdr, opts) => {
      if (!address || !kind) throw new Error("Connect a wallet first.");
      if (kind === "dev" || kind === "passkey") {
        let kp: Keypair | undefined;
        if (kind === "dev") {
          kp = devKeys.get(address)?.kp;
          if (!kp) throw new Error("Unknown dev account.");
        } else {
          kp = unlockedPasskeys.get(address);
          if (!kp) {
            kp = (await unlockPasskey(credentialId)).keypair;
            if (kp.publicKey() !== address) throw new Error("That passkey belongs to a different account.");
            unlockedPasskeys.set(address, kp);
          }
        }
        const tx = TransactionBuilder.fromXDR(xdr, opts?.networkPassphrase ?? NETWORK.passphrase);
        tx.sign(kp);
        return { signedTxXdr: tx.toXDR(), signerAddress: address };
      }
      if (!walletId) throw new Error("Connect a wallet first.");
      const res = await signWithKit(walletId, xdr, {
        networkPassphrase: opts?.networkPassphrase ?? NETWORK.passphrase,
        address,
      });
      return { signedTxXdr: res.signedTxXdr, signerAddress: res.signerAddress ?? address };
    },
    [address, kind, credentialId, walletId, devKeys],
  );

  const label = kind === "dev" && address ? (devKeys.get(address)?.label ?? null) : null;

  const value: WalletState = {
    address,
    kind,
    label,
    walletName,
    connecting,
    error,
    devAccounts,
    passkeyAvailable,
    connectWallet,
    createPasskeyAccount,
    signInWithPasskey,
    connectDev,
    disconnect,
    signTransaction,
  };
  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

export function useWallet(): WalletState {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error("useWallet must be used inside WalletProvider");
  return ctx;
}
