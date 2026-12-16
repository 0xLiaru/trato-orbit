"use client";

import type { StellarWalletsKit as Kit } from "@creit.tech/stellar-wallets-kit/sdk";
import type { Networks } from "@creit.tech/stellar-wallets-kit/types";
import { NETWORK } from "./config";

/**
 * Stellar Wallets Kit: one picker for Varial (formerly Freighter), xBull, Lobstr, Albedo,
 * Rabet, Hana, MetaMask and the other browser wallets. The kit touches the DOM, so it is
 * loaded on first use in the browser and never during server rendering.
 */

/** Wallet id the kit uses for Varial; sessions saved as "freighter" before the kit map to it. */
export const VARIAL_ID = "varial";

let kitPromise: Promise<typeof Kit> | null = null;

function loadKit(): Promise<typeof Kit> {
  kitPromise ??= (async () => {
    const [{ StellarWalletsKit }, { defaultModules }, { SwkAppLightTheme }] = await Promise.all([
      import("@creit.tech/stellar-wallets-kit/sdk"),
      import("@creit.tech/stellar-wallets-kit/modules/utils"),
      import("@creit.tech/stellar-wallets-kit/types"),
    ]);
    StellarWalletsKit.init({
      modules: defaultModules(),
      network: NETWORK.passphrase as Networks,
      theme: SwkAppLightTheme,
      authModal: { showInstallLabel: true },
    });
    return StellarWalletsKit;
  })().catch((e) => {
    kitPromise = null;
    throw e;
  });
  return kitPromise;
}

/** The kit rejects with `{ code, message }` objects; turn them into Errors (or null when the user just closed the picker). */
function toError(e: unknown): Error | null {
  if (e instanceof Error) return e;
  if (e && typeof e === "object" && "message" in e) {
    const { code, message } = e as { code?: number; message?: unknown };
    if (code === -1) return null;
    return new Error(String(message));
  }
  return new Error(String(e));
}

class NetworkMismatch extends Error {
  constructor() {
    super("Your wallet is on another network. Switch it to Testnet and try again.");
  }
}

/** Opens the wallet picker. Resolves to null if the user closes it without choosing. */
export async function pickWallet(): Promise<{ address: string; walletId: string; walletName: string } | null> {
  const kit = await loadKit();
  let address: string;
  try {
    ({ address } = await kit.authModal());
  } catch (e) {
    const err = toError(e);
    if (!err) return null;
    throw err;
  }
  const { productId, productName } = kit.selectedModule;
  try {
    const net = await kit.getNetwork();
    if (net.networkPassphrase && net.networkPassphrase !== NETWORK.passphrase) {
      throw new NetworkMismatch();
    }
  } catch (e) {
    // Some wallets cannot report their network; only a clear mismatch stops the sign-in.
    if (e instanceof NetworkMismatch) throw e;
  }
  return { address, walletId: productId, walletName: productName };
}

export async function signWithKit(
  walletId: string,
  xdr: string,
  opts: { networkPassphrase: string; address: string },
): Promise<{ signedTxXdr: string; signerAddress?: string }> {
  const kit = await loadKit();
  kit.setWallet(walletId);
  try {
    return await kit.signTransaction(xdr, opts);
  } catch (e) {
    throw toError(e) ?? new Error("Signing was cancelled.");
  }
}

export async function disconnectKit(): Promise<void> {
  if (!kitPromise) return;
  try {
    await (await kitPromise).disconnect();
  } catch {
    // Disconnecting is best effort; the session is cleared either way.
  }
}
