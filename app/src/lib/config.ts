// Network and contract configuration (testnet). Mirrors deployments/testnet.json.

export const NETWORK = {
  name: "testnet",
  passphrase: "Test SDF Network ; September 2015",
  rpcUrl: process.env.NEXT_PUBLIC_RPC_URL ?? "https://soroban-testnet.stellar.org",
  explorer: "https://stellar.expert/explorer/testnet",
} as const;

/** The pre-Orbit deal contract (no price guard); the landing ticket shows its deal #2. */
export const LEGACY_TRATO = "CDJYYJGBNOCWCYVH4LI4CXNJURLI7GMKNMYDRNKCQVL7Y2SZ7PWGE3FP";

export const CONTRACTS = {
  /** Trato Orbit deal contract: every rate passes the price guard before it is locked. */
  trato: "CAC3C2CX7CKLCXBYQVCGQFHDWBGOXCFVUFB6LUKX2FUV3WEMOMPZNPLS",
  fxProxy: "CA5IHH725PEPIGQJPAHIXBLXW5ANHHMRVCQ2IHUHFGTCBRGVIQUJGYF6",
  priceGuard: "CAJFQK3AMF45UOMVSUNTWTQD54TCSBDFIWNSZB45YMUD7N2ESR6Z7IPN",
} as const;

/** Circle's testnet USDC (the asset Trustless Work escrows hold on testnet). */
export const USDC = {
  code: "USDC",
  issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  contract: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
} as const;

export const HORIZON_URL = "https://horizon-testnet.stellar.org";

/** Receives Trato's platform fee from every escrow payout. */
export const PLATFORM_ADDRESS = "GAMTEFZAM46OBCZT73MASH4PNK73APZEKUCBIOVBAKEJYHYEGNJOB2QJ";

/** Demo dispute resolver offered by default when creating a deal. */
export const DEFAULT_ARBITER = {
  label: "Trato dispute desk (demo)",
  address: "GDVALLINFTQZ4W26IS7O5UMRD2WH6DWTY3DL4HGQUZZPBLKPCSLVCFWJ",
} as const;

/**
 * Fees taken by the escrow from every payout (release or dispute resolution), both on the
 * gross milestone amount. Trato's goes to PLATFORM_ADDRESS; Trustless Work's is its
 * protocol fee (measured on testnet: 10 USDC released -> 9.92 seller, 0.05 Trato).
 */
export const PLATFORM_FEE_BPS = 50; // 0.5%
export const TW_FEE_BPS = 30; // 0.3%

export interface FeeBreakdown {
  gross: bigint;
  trato: bigint;
  escrow: bigint;
  net: bigint;
}

/** What a payout of `gross` USDC units leaves the receiver after fees. */
export function feeBreakdown(gross: bigint, platformBps: number = PLATFORM_FEE_BPS): FeeBreakdown {
  const trato = (gross * BigInt(platformBps)) / 10_000n;
  const escrow = (gross * BigInt(TW_FEE_BPS)) / 10_000n;
  return { gross, trato, escrow, net: gross - trato - escrow };
}

/** Invoice amounts carry 2 decimals; USDC carries 7. */
export const INVOICE_DECIMALS = 2;
export const USDC_DECIMALS = 7;
export const BPS_TOTAL = 10_000;

export type RateSource = "reflector" | "mirror";

export interface CurrencyInfo {
  code: string;
  name: string;
  country: string;
  iso: string;
  source: RateSource;
}

export const CURRENCIES: CurrencyInfo[] = [
  { code: "TRY", name: "Turkish lira", country: "Türkiye", iso: "TR", source: "mirror" },
  { code: "BRL", name: "Brazilian real", country: "Brazil", iso: "BR", source: "reflector" },
  { code: "MXN", name: "Mexican peso", country: "Mexico", iso: "MX", source: "reflector" },
  { code: "ARS", name: "Argentine peso", country: "Argentina", iso: "AR", source: "reflector" },
  { code: "CLP", name: "Chilean peso", country: "Chile", iso: "CL", source: "mirror" },
  { code: "COP", name: "Colombian peso", country: "Colombia", iso: "CO", source: "mirror" },
  { code: "PEN", name: "Peruvian sol", country: "Peru", iso: "PE", source: "mirror" },
];

export const currencyInfo = (code: string): CurrencyInfo =>
  CURRENCIES.find((c) => c.code === code) ?? {
    code,
    name: code,
    country: "",
    iso: "··",
    source: "reflector",
  };

export const SOURCE_LABEL: Record<RateSource, string> = {
  reflector: "Reflector FX · testnet",
  mirror: "Reflector FX · mainnet relay",
};
