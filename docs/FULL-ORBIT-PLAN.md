# Trato × Stellar Hacks: Full Orbit — Plan

Hackathon: https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail
Submissions: **2026-12-14 19:00 → 2026-12-29 23:00 (UTC+3)**. Only work done in this window is scored; the repo as it stands at the deadline is judged.

Scoring: Working product 30 · Innovation 25 · Market fit 25 · Code quality 20.

Baseline: tag `pre-full-orbit` (`9dffa25`). Judges' diff: https://github.com/0xLiaru/trato/compare/pre-full-orbit...main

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
- New Soroban contract exposing SEP-40 `lastprice`, so `trato` uses it via `set_oracle` with no contract change.
- Sources: Reflector (SEP-40) + Pyth Pro (relayer pushes signed updates; the contract verifies them through the Pyth verifier and stores them).
- Rules: both fresh and within a configurable bps deviation → accept; too far apart → reject; one source only → configurable (reject, or accept flagged "single source"). CLP/COP/PEN stay single-source (Reflector mirror) and are labeled as such.
- **USDC peg check**: Chainlink USDC/USD + RedStone USDC; block new deals if USDC is off peg by more than a threshold.
- Separate crate on `soroban-sdk 26` for the Pyth SDK, or port the Apache-2.0 parser to SDK 30.
- Unit tests + fuzzing; deploy to testnet; point `trato` at it.
- UI: per-source prices, the accepted rate, and "deviation / stale / single source" badges on the quote screen.

### 21–23 Dec — Deposit from any chain (Circle CCTP)
- Buyer funds a deal with USDC from Base Sepolia / Ethereum Sepolia: burn on EVM → attestation → mint on Stellar → fund the escrow.

### 24–26 Dec — Per-deal deposit addresses (muxed contract addresses, Protocol 30)
- Each deal gets its own address (contract `C…` + deal id), payable from any wallet or an exchange.
- The contract matches the incoming USDC to the deal and forwards it to the Trustless Work escrow.
- First step: confirm that USDC (SAC) transfers to a muxed contract address work on testnet as needed.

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
