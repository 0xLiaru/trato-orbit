# Trato × Stellar Hacks: Full Orbit — Plan

Hackathon: https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail
Submissions: **2026-12-14 19:00 → 2026-12-29 23:00 (UTC+3)**. Only work done in this window is scored; the repo as it stands at the deadline is judged.

Scoring: Working product 30 · Innovation 25 · Market fit 25 · Code quality 20.

Baseline: tag `pre-full-orbit` (`9dffa25`). Judges' diff: https://github.com/0xLiaru/trato-orbit/compare/pre-full-orbit...main

## Done before the window (13 Dec)

- [x] `pre-full-orbit` tag pushed
- [x] soroban-sdk 29 → 30 on branch `chore/soroban-sdk-30` (22 tests pass, both wasm build with CLI 30.0.1) — not committed yet
- [ ] Register on DoraHacks
- [ ] Ask in the Stellar Hacks Telegram whether extending a previous hackathon project is allowed

## Oracle findings (verified 13 Dec)

| Provider | FX on Stellar? | Notes |
|---|---|---|
| Reflector | ARS, BRL, MXN on testnet; TRY, CLP, COP, PEN only on mainnet | Already used (via `fx-proxy` + relayer mirror) |
| Pyth Pro | USD/TRY, USD/BRL, USD/MXN, USD/ARS stable; CLP, COP, PEN "coming soon" | Needs API key (14-day free trial). FX market hours: closed weekends, 25 Dec, 1 Jan; ARS only 10:00–15:00 Buenos Aires. `pyth-lazer-stellar-sdk` 0.5 pins `soroban-sdk ^26`. Testnet verifier `CAYFT5JE3UQTKT4Q6ZOZK4FXVYVT6RE3MFC7STA4UB6WAEGBT65MRU52` |
| Chainlink | No fiat FX (BTC, ETH, XLM, LINK, USDC, USDT, EURC, FLHY, XAUM) | Testnet proxy `CBUF6IADAWPWIDWRTHJNINKXHG2UTIQ6TU2F2HRAXWAI7OT3KJPKK6O4`, USDC/USD feed `0x01a80ff216000332…` |
| RedStone | No fiat FX | Testnet multi-feed adapter `CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3` (includes USDC) |

Consequences:
- The price guard is a **cross-check** (Reflector + Pyth), not a three-way median.
- Chainlink + RedStone are used for a **USDC peg check** (Trato currently assumes USDC = 1 USD).
- Start the Pyth trial around **17 Dec** so it still runs while judges test (or ask Pyth for hackathon access).
- Freshness checks must tolerate FX market closures.

## Schedule

### 14–15 Dec — Quick wins
- **Stellar Wallets Kit**: replace the Freighter-only connect with Wallets Kit (Varial, xBull, Lobstr, MetaMask Stellar, …), keep passkey sign-in.
- **Portuguese + Turkish UI**: add `pt` and `tr` to the existing i18n (Brazil and Türkiye are target markets).
- Merge the SDK 30 branch.

### 16–20 Dec — `price-guard` contract (core innovation)
- **Done 17 Dec:** `contracts/price-guard` on testnet as `CAJFQK3AMF45UOMVSUNTWTQD54TCSBDFIWNSZB45YMUD7N2ESR6Z7IPN`; 16 unit tests.
  - `check(currency, pyth_update)` returns the rate to lock, or fails with the first check that did not pass.
  - Reflector (through the FX proxy) is the rate that gets locked. For TRY/BRL/MXN/ARS a signed Pyth Pro update is required: it is verified through Pyth's testnet verifier (`CAYFT5JE…MRU52`), must be ≤ 60 s old (no replay), and must be within 150 bps of Reflector (ARS 300 bps).
  - CLP/COP/PEN have no Pyth feed yet ("coming soon"): freshness + peg only, reported as `pyth_price: null`.
  - USDC peg: Chainlink + RedStone; any fresh reading more than 100 bps off $1 blocks the lock; at least one fresh source required. `peg()` is a view for the UI.
  - Pyth SDK 0.5 vendored onto soroban-sdk 30 (`vendor/pyth-lazer-stellar-sdk`, source unchanged, Apache-2.0).
- **Design change from the first draft:** pull model, not a SEP-40 wrapper fed by a relayer. Pyth updates travel inside the deal transaction (Pyth's recommended pattern), so there is no relayer to trust or keep alive and no stored price to go stale. Cost: `trato` changes (below).
- **Done 17 Dec — wired into `trato`:** new testnet deal contract `CAC3C2CX7CKLCXBYQVCGQFHDWBGOXCFVUFB6LUKX2FUV3WEMOMPZNPLS` (the pre-Orbit one, `CDJYY…E3FP`, keeps its old deals for the original site).
  - `create_deal` / `requote` take `pyth_update: Option<Bytes>` and run `price_guard.check`; the guard must read the same FX oracle and return the same price, or the lock fails.
  - Each deal stores `rate_check`: `Unchecked`, or `Guarded` with Pyth price, deviation, market open/closed, USDC peg offset and fresh source count. Guard failures surface as trato errors 15–22.
  - 22 trato tests (6 run the real price-guard with mocked Pyth/Chainlink/RedStone via its `testutils` feature).
  - App: `/api/pyth/[currency]` fetches the signed `leEcdsa` update with `PYTH_API_KEY` (server-side only); deal page shows cross-check and USDC peg rows; error texts in EN/ES/PT/TR.
  - Verified live: CLP deal #1 (CLI) and PEN deal #2 (UI) locked through the guard; TRY without an update is refused (#16).
- **Next:**
  - Get the Pyth Pro trial key, put it in `app/.env.local` as `PYTH_API_KEY`, then verify a TRY/BRL lock end to end.
  - Quote screen: show which check will run (cross-checked vs single source) and the live peg before signing.
  - Demo deals: `cd app && npm run seed` (dev server running). Re-runnable; seeded 17 Dec: #1 CLP accepted, #2 PEN proposed, #3 COP roses active (air waybill stamped, milestone 1 paid), #4 COP coffee completed, #5 CLP cancelled. TRY (completed with a 50/50 dispute), BRL, MXN and ARS scenarios run once `PYTH_API_KEY` is set.
  - Mainnet values: tighter `max_peg_age` (testnet feeds update every few hours, hence 24 h now).

### 21–23 Dec — Deposit from any chain (Circle CCTP)
- Buyer funds a deal with USDC from Base Sepolia / Ethereum Sepolia: burn on EVM → attestation → mint on Stellar → fund the escrow.
- Built 17 Dec (testnet, Stellar CCTP domain 27):
  - The burn names Circle's `CctpForwarder` as mint recipient and destination caller; hook data carries the deal's escrow as `forwardRecipient`, so the mint lands straight in the escrow. Checked first: Trustless Work counts USDC sent directly to an escrow as funded, and releases work from it.
  - `/api/cctp/relay` (relayer key `CCTP_RELAYER_SECRET`) calls `mint_and_forward` once Circle attests; it relays only burns that pay a Trato deal's escrow and is idempotent (nonce check). The payer needs no Stellar account.
  - Sources: Arc Testnet (gas and fast fee in USDC: fee 0), Base Sepolia (1.3 bps fast fee), Ethereum Sepolia (1 bps).
  - Deal page: "Pay from another chain" panel (EVM wallet via EIP-1193); timeline shows the deposit with its source chain. `npm run cctp -- <deal> [arc|base|sepolia]` does the same from a script with `CCTP_DEMO_EVM_KEY`.
  - Tested end to end on testnet from Arc: deal #6 fully funded (7.166309 USDC, mint tx 901ecb90…), deal #7 part-funded with 1 USDC in 12 s (mint tx e852ac3a…); #7 stays open for a wallet test in the panel. The relayer has its own account (sharing the FX pusher's account caused a sequence clash).

### 24–26 Dec — Per-deal deposit addresses (muxed contract addresses, Protocol 30)
- Each deal gets its own address (contract `C…` + deal id), payable from any wallet or an exchange.
- The contract matches the incoming USDC to the deal and forwards it to the Trustless Work escrow.
- First step: confirm that USDC (SAC) transfers to a muxed contract address work on testnet as needed.
- Built 17 Dec, design changed after reading CAP-84: a SAC transfer to `W…` credits the plain contract and only the transfer event carries `to_muxed_id`; the receiving contract is not called and cannot see the id. A pooled Trato address would need a trusted keeper to sort deposits by deal, so instead each deal's address is **its own escrow muxed with the deal id**: money lands straight in the escrow (no custody, no keeper) and the id ties the payment to the deal.
  - Tested on testnet: 0.1 USDC to a `W` escrow address credited the escrow, event `{amount, to_muxed_id}`; deal #7 paid 2 USDC from the demo buyer through the UI.
  - Deal page: the address with copy, "Pay from this wallet" for any connected account (a financier or parent company can pay too), and a checker that decodes a `W…` someone sent and says whether it really pays that deal's escrow (ok / wrong escrow / no such deal / not a W address).
  - Timeline: transfers into the escrow are sorted into CCTP deposits and deposit-address payments (payer shown; an id other than the deal's is flagged).
  - Limits: classic payments and exchange withdrawals cannot send to `W` addresses (their destination type has no contract form).
  - Fixed on the way: `getDeal` returned `{error}` for a missing deal instead of throwing, so `/deals/999` showed a broken page.

### 27 Dec — Sponsored fees
- OpenZeppelin Relayer (Channels) pays fees, so passkey users need no XLM.

### 28 Dec — Submission prep
- End-to-end testnet run with transaction hashes.
- README: "Added during Full Orbit" section with the compare link; update "How to run" and `AGENTS.md`; one command to start the demo.
- New demo video (optional).

### 29 Dec — Buffer, submit early (deadline 23:00 UTC+3)

## Stretch (only if time is left)
- Stellar Registry publish with reproducible build + "verified source" badge
- Deal notifications via Watchpost (prior work — disclose it; the integration is new)
- EURC settlement

## Cut order if behind
Registry → notifications → sponsored fees → muxed deposit addresses → CCTP. **The price guard is never cut.**
