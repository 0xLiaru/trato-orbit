# Trato

**Trade deals across Latin America and Türkiye: invoice in your own currency, settle in USDC, with the exchange rate checked and locked on-chain.**

Trato is a cross-border trade payment app on [Stellar](https://stellar.org) and [Soroban](https://developers.stellar.org/docs/build/smart-contracts/overview). A seller invoices in pesos, reais, soles or lira; the contract locks the USDC amount at a rate it has verified itself; the buyer pays into a milestone escrow from any wallet or any chain; and the money is released as the goods move.

**Live on Stellar testnet: https://trato-orbit.vercel.app** · Built for **[Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail)**.

The seven demo deals cover every state; [deal #3](https://trato-orbit.vercel.app/deals/3) shows a locked rate with its checks, a stamped document and a paid milestone, and [deal #7](https://trato-orbit.vercel.app/deals/7) was funded from Arc through CCTP and through its own deposit address. Without a wallet you can browse everything; "Create account with passkey" makes a funded testnet account in one step.

## What was added during Full Orbit

Trato started as a [Build Your Bridge](https://demo.stellarpassport.xyz/hackathons/build-your-bridge-hackathon) project. Everything built in the Full Orbit window is in one diff from the `pre-full-orbit` tag:

**→ [Compare `pre-full-orbit...main`](https://github.com/0xLiaru/trato-orbit/compare/pre-full-orbit...main)**

| | Added in Full Orbit | Why it matters |
|---|---|---|
| **Price guard** | New `price-guard` contract. Every rate Trato locks is cross-checked against a signed [Pyth Pro](https://www.pyth.network) price verified on-chain, and USDC's $1 peg is checked against [Chainlink](https://chain.link) and [RedStone](https://www.redstone.finance) before anything is locked. | One oracle can be wrong or stale. A deal locks tens of thousands of dollars at one rate, so two independent sources must agree, and a de-pegged USDC blocks the lock. |
| **Pay from another chain** | [Circle CCTP v2](https://developers.circle.com/cctp/references/stellar): USDC burned on Arc, Base or Ethereum testnets is minted on Stellar straight into the deal's escrow. | The buyer may hold USDC anywhere. The payer needs no Stellar account at all. |
| **A deposit address per deal** | Each deal gets its own `W…` address (muxed contract address, [CAP-84](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0084.md), Protocol 30): the escrow plus the deal id. | Anyone (a financier, a parent company) can pay the deal from any Stellar wallet; the money lands in the escrow with no intermediary, tagged with the deal. |
| **Any Stellar wallet** | [Stellar Wallets Kit](https://github.com/Creit-Tech/Stellar-Wallets-Kit) next to passkey sign-in. | Varial, xBull, Lobstr, MetaMask (Stellar) and more, not only Freighter. |
| **Portuguese and Turkish** | Full UI in EN, ES, PT and TR, with local number and date formats. | Brazil and Türkiye are the two largest markets on the corridor. |
| **Protocol 30** | soroban-sdk 30, Stellar CLI 30. | Needed for CAP-84 and current tooling. |

## The problem

South America has no common currency. A Chilean exporter selling to Brazil, or a Turkish exporter selling to Mexico, waits days for a SWIFT wire, loses 2–4% to the FX spread, carries currency risk between invoice and payment, and has no guarantee that the buyer pays once the goods have shipped. Letters of credit fix that for large companies but cost too much for small ones.

## How Trato works

1. **Invoice in local currency.** The seller creates a deal in ARS, BRL, CLP, COP, MXN, PEN or TRY and splits it into milestones, for example 30% on shipment and 70% on delivery.
2. **Rate checked, then locked on-chain.** The `trato` contract asks `price-guard` for the rate. The guard reads [Reflector](https://reflector.network), cross-checks it against a signed Pyth Pro price, checks the USDC peg, and only then does `trato` fix the USDC amount. The deal stores which checks ran and their results.
3. **Milestone escrow.** Once the buyer accepts, a [Trustless Work](https://www.trustlesswork.com) multi-release escrow holds the USDC. It can be funded by the buyer, by anyone through the deal's deposit address, or from another chain through CCTP.
4. **Proof of delivery.** Shipping documents (bill of lading, air waybill) are hashed in the browser and the SHA-256 is stamped on the deal. Anyone can later check a file against the stamp.
5. **Release or dispute.** The buyer approves and releases each milestone; if the parties disagree, the arbiter splits it.

Every step is on an activity timeline rebuilt from on-chain events, each linked to its transaction.

Cost: 0.8% in total (0.5% Trato + 0.3% Trustless Work) plus a network fee under a cent, against $25–50 plus a 2–4% FX spread for a bank wire.

## The price guard

`contracts/price-guard` answers one question before any rate is locked: *is this the right price, and is USDC still worth a dollar?*

```
check(currency, pyth_update) →
  1. Reflector rate (through fx-proxy), not older than 30 min       → the rate that gets locked
  2. Pyth Pro update, verified by Pyth's on-chain verifier,
     signed within the last 60 s                                     → reject replays and stale prices
  3. |Reflector − Pyth| ≤ 150 bps (ARS: 300 bps)                     → two independent sources agree
  4. USDC/USD from Chainlink and RedStone within 100 bps of $1       → no lock while USDC is off its peg
  → GuardedRate { price, pyth_price, deviation_bps, market_open, peg }
```

- **Pull model.** The signed Pyth update travels inside the deal transaction (Pyth's recommended pattern), so there is no relayer to trust or keep alive and no stored price to go stale. The app fetches it server-side (`/api/pyth/[currency]`) so the API key never reaches the browser.
- **Bound to the deal contract.** `trato` requires the guard's price and timestamp to equal its own oracle quote and the guard's FX source to be its own oracle, so neither contract can be pointed at a different feed without the other noticing.
- **Honest about coverage.** Pyth quotes USD/TRY, BRL, MXN and ARS. CLP, COP and PEN are "coming soon" at Pyth, so they are locked on Reflector alone with the freshness and peg checks, and the deal records `pyth_price: null`. The UI says which case applies before the seller signs.
- **FX market hours.** The result records whether Pyth reported the market open; weekend and holiday quotes are flagged, not hidden.
- Pyth's Stellar SDK 0.5 is vendored onto soroban-sdk 30 without source changes (`vendor/pyth-lazer-stellar-sdk`, Apache-2.0).

## Paying a deal

| Who pays | How | What they need |
|---|---|---|
| The buyer | "Fund escrow" on the deal page (Trustless Work `fund_escrow`) | A Stellar wallet with USDC |
| Anyone on Stellar | The deal's deposit address `W…` (escrow + deal id) | A Stellar wallet with USDC |
| Anyone on Arc, Base or Ethereum | "Pay from another chain": approve + `depositForBurnWithHook` in their EVM wallet | USDC on that chain, no Stellar account |

**Cross-chain (CCTP).** The burn names Circle's `CctpForwarder` as mint recipient and destination caller, and the hook data names the deal's escrow as `forwardRecipient`. Once Circle attests the burn, the app's relayer calls `mint_and_forward`, which mints the USDC and hands it to the escrow in one invocation. The relayer only relays burns that pay a Trato deal's escrow, checks the message nonce first, and can never mint a message twice. Arc Testnet charges no fast-transfer fee, so there the amount is exact; Base and Ethereum Sepolia show their 1–1.3 bps fee before the payer signs. On testnet, burn to escrow took 12 seconds.

**Deposit addresses.** Under CAP-84 a transfer to a `W…` address credits the plain contract and carries the id only in the transfer event (`to_muxed_id`); the receiving contract is not called. A pooled Trato address would therefore need a trusted keeper to sort deposits by deal. Trato uses the escrow itself as the muxed contract instead, so the money never passes through anyone, and the id ties the payment to the deal. The deal page shows the address, lets any connected wallet pay it, and checks an address someone sent you: it decodes the escrow and deal id and warns if they do not belong together. Classic payments and exchange withdrawals cannot send to `W…` addresses yet; the page says so.

Trustless Work counts USDC that arrives this way as funded; this was tested on testnet before building on it.

## Stellar tools used

| Tool | Role in Trato |
|---|---|
| Soroban (soroban-sdk 30) | `trato` deal contract, `price-guard`, `fx-proxy` |
| Reflector | FX rates (local currency to USD) that get locked |
| Pyth Pro on Stellar | Signed FX prices, verified on-chain, for the cross-check |
| Chainlink, RedStone on Stellar | USDC/USD for the peg check |
| Trustless Work | Milestone-based USDC escrow |
| Circle CCTP v2 on Stellar | USDC from Arc, Base and Ethereum straight into the escrow |
| Muxed contract addresses (CAP-84, Protocol 30) | One deposit address per deal |
| Stellar Wallets Kit | Wallet connection |
| WebAuthn passkeys (PRF) | Seedless sign-in: the Stellar key is derived from the passkey |
| USDC on Stellar | Settlement asset |
| Stellar RPC events | The deal timeline |

## Architecture

```
  seller / buyer ──► trato (Soroban) ─────────────────────► Trustless Work escrow (per deal)
                     create · accept · requote                  ▲          ▲          ▲
                     link escrow · evidence · complete          │          │          │
                         │                               fund_escrow   W… deposit  CCTP mint_and_forward
                         │ check(currency, pyth_update)   (buyer)      address     (Arc / Base / Ethereum
                         ▼                                              (anyone)     burn → Circle attests
                     price-guard (Soroban)                                           → app relayer)
                      ├─ fx-proxy ──► Reflector FX testnet (ARS BRL MXN)
                      │           └─► mirror of Reflector mainnet (TRY CLP COP PEN) ◄── relayer
                      ├─ Pyth Pro verifier  (signed update inside the transaction)
                      └─ Chainlink + RedStone  (USDC/USD)
```

**Why a proxy oracle?** Reflector's testnet FX oracle quotes ARS, BRL and MXN but not TRY, CLP, COP or PEN, which only exist on its mainnet FX oracle. `fx-proxy` forwards ARS/BRL/MXN to Reflector testnet and serves TRY/CLP/COP/PEN relayed from Reflector mainnet with their original timestamps, so staleness checks still mean something. On mainnet the guard reads Reflector directly.

**Amounts.** Invoices use 2 decimals; USDC uses 7. `usdc = invoice × rate / 10^(rate_decimals + 2) × 10^7`, floored; the last milestone absorbs rounding. CCTP carries 6 decimals and Stellar mints ×10.

## Testnet deployment

| Contract | Address |
|---|---|
| `trato` | [`CAC3C2CX7CKLCXBYQVCGQFHDWBGOXCFVUFB6LUKX2FUV3WEMOMPZNPLS`](https://stellar.expert/explorer/testnet/contract/CAC3C2CX7CKLCXBYQVCGQFHDWBGOXCFVUFB6LUKX2FUV3WEMOMPZNPLS) |
| `price-guard` | [`CAJFQK3AMF45UOMVSUNTWTQD54TCSBDFIWNSZB45YMUD7N2ESR6Z7IPN`](https://stellar.expert/explorer/testnet/contract/CAJFQK3AMF45UOMVSUNTWTQD54TCSBDFIWNSZB45YMUD7N2ESR6Z7IPN) |
| `fx-proxy` | [`CA5IHH725PEPIGQJPAHIXBLXW5ANHHMRVCQ2IHUHFGTCBRGVIQUJGYF6`](https://stellar.expert/explorer/testnet/contract/CA5IHH725PEPIGQJPAHIXBLXW5ANHHMRVCQ2IHUHFGTCBRGVIQUJGYF6) |
| Pyth Pro verifier | `CAYFT5JE3UQTKT4Q6ZOZK4FXVYVT6RE3MFC7STA4UB6WAEGBT65MRU52` |
| Chainlink proxy · RedStone adapter | `CBUF6IADAWPWIDWRTHJNINKXHG2UTIQ6TU2F2HRAXWAI7OT3KJPKK6O4` · `CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3` |
| Circle `CctpForwarder` | `CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ` |
| `trato` before Full Orbit (kept for its old deals) | `CDJYYJGBNOCWCYVH4LI4CXNJURLI7GMKNMYDRNKCQVL7Y2SZ7PWGE3FP` |

Full config, including the guard's parameters and the CCTP domains: [`deployments/testnet.json`](deployments/testnet.json).

### Demo deals on testnet

| Deal | What it shows |
|---|---|
| #1 CLP · frozen salmon | Accepted, waiting for the escrow |
| #2 PEN · organic quinoa | Proposed, waiting for the buyer |
| #3 COP · roses | Escrow funded, air waybill stamped, milestone 1 paid |
| #4 COP · specialty coffee | Completed, both milestones paid |
| #5 CLP · cherries | Cancelled |
| #6 COP · coffee samples | Funded entirely from Arc Testnet through CCTP |
| #7 COP · cacao samples | Part-funded through CCTP and through its deposit address; still open |

TRY, BRL, MXN and ARS deals are seeded with the same script once a Pyth Pro key is configured, because the guard requires a signed Pyth price for them.

## Run it locally

Requirements: Rust with the `wasm32v1-none` target, [Stellar CLI](https://developers.stellar.org/docs/tools/cli) 30+, Node.js 22+.

```bash
cargo test --workspace          # 55 contract tests
stellar contract build          # trato, price-guard, fx-proxy wasm

cd app
npm install
cp .env.example .env.local      # then fill in the keys it lists
npm run dev                     # http://localhost:3000
```

`app/.env.example` lists every setting. Only `TRUSTLESS_WORK_API_KEY` is needed to browse deals and use the escrow; the others switch features on:

| Setting | Turns on |
|---|---|
| `TRUSTLESS_WORK_API_KEY` | Escrow (testnet key from dapp.trustlesswork.com) |
| `PYTH_API_KEY` | Locking TRY, BRL, MXN and ARS (Pyth Pro) |
| `CCTP_RELAYER_SECRET` | Paying from another chain (a funded testnet account that submits the Stellar mint) |
| `NEXT_PUBLIC_DEV_ACCOUNTS` | Local only: switch between demo seller, buyer and arbiter |
| `CCTP_DEMO_EVM_KEY` | `npm run cctp`: a test EVM wallet holding faucet USDC |

With the dev server running, in a second terminal:

```bash
npm run seed                    # create or advance the demo deals (re-runnable)
npm run cctp -- 7 arc 1         # pay 1 USDC into deal #7's escrow from Arc Testnet
```

## Repository layout

```
contracts/trato        Deal contract (Rust, Soroban)
contracts/price-guard  Rate cross-check and USDC peg check (Rust, Soroban)
contracts/fx-proxy     SEP-40 proxy oracle (Rust, Soroban)
vendor/                Pyth Pro Stellar SDK, vendored onto soroban-sdk 30
relayer/               Reflector mainnet → testnet FX relayer (Node.js)
deployments/           Deployed contract addresses and parameters
app/                   Web app (Next.js 16, TypeScript, Tailwind); see app/README.md
docs/                  Full Orbit plan and notes
```

## Limits and next steps

- **Testnet only.** Before mainnet: point the guard straight at Reflector mainnet and drop the proxy, and tighten the peg freshness limit (24 h on testnet, where the USDC feeds update every few hours).
- **CLP, COP, PEN** are single-source until Pyth publishes those feeds.
- **Deposit addresses** cannot be paid from exchanges yet: classic payments have no muxed-contract destination.
- **Sponsored fees** so passkey users never need XLM, and SEP-24 anchors so the seller can cash out to local currency in the same app.

## License

MIT
