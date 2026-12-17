# Stellar Hacks: Full Orbit — submission

Copy-ready texts for the DoraHacks "Create a new Build" form.

## Short fields

| Field | Value |
|---|---|
| Name of your Build | Trato |
| Brief description | Cross-border trade deals for LatAm and Türkiye: invoice in local currency, lock an oracle-checked rate, settle in USDC escrow from any chain. |
| Tags | Stellar, Soroban, Payments, Cross-border, Oracles, Escrow, CCTP, Trade finance |
| GitHub Repo | https://github.com/0xLiaru/trato-orbit |
| Website | https://trato-orbit.vercel.app |
| Video | *(once recorded)* |

## Description (paste into the editor as Markdown)

---

### Trato: trade deals across Latin America and Türkiye, settled in USDC on Stellar

**Live demo (Stellar testnet):** https://trato-orbit.vercel.app
**Repository:** https://github.com/0xLiaru/trato-orbit
**Everything built during Full Orbit, as one diff:** https://github.com/0xLiaru/trato-orbit/compare/pre-full-orbit...main

> Trato began as a Build Your Bridge project. The `pre-full-orbit` tag marks where it stood before this hackathon; all the work described under "Built during Full Orbit" was done in the submission window and is in the diff above.

### The problem

South America has no common currency. A Chilean exporter selling to Brazil, or a Turkish exporter selling to Mexico, waits days for a SWIFT wire, loses 2–4% to the FX spread, carries currency risk between invoice and payment, and has no guarantee the buyer pays once the goods have shipped. Letters of credit solve that for large companies but cost too much for small ones.

### How it works

1. **Invoice in local currency.** The seller creates a deal in ARS, BRL, CLP, COP, MXN, PEN or TRY and splits it into milestones (e.g. 30% on shipment, 70% on delivery).
2. **Rate checked, then locked on-chain.** The deal contract asks a price-guard contract for the rate. The guard reads Reflector, cross-checks it against a signed Pyth Pro price verified on-chain, checks that USDC is still worth $1 (Chainlink + RedStone), and only then is the USDC amount fixed.
3. **Milestone escrow.** A Trustless Work escrow holds the USDC. The buyer funds it, or anyone pays the deal's own deposit address, or a payer sends USDC from Arc, Base or Ethereum through Circle CCTP.
4. **Proof of delivery.** Shipping documents are hashed in the browser and the SHA-256 is stamped on the deal; anyone can later check a file against it.
5. **Release or dispute.** Each milestone is released on approval; an arbiter splits it if the parties disagree.

Total cost: 0.8% (0.5% Trato + 0.3% Trustless Work) plus a network fee under a cent, against $25–50 plus a 2–4% FX spread for a bank wire.

### Built during Full Orbit

**1. Price guard (new Soroban contract).** One oracle can be wrong or stale, and a deal locks tens of thousands of dollars at one rate. Before any rate is locked, `price-guard` checks:

- the Reflector rate is under 30 minutes old (this is the rate that gets locked);
- a Pyth Pro update, verified by Pyth's on-chain verifier and signed within the last 60 s, agrees within 150 bps (ARS: 300 bps);
- USDC/USD from Chainlink and RedStone is within 100 bps of $1, so nothing is locked while USDC is off its peg.

The Pyth update travels inside the deal transaction (pull model), so there is no relayer to trust and no stored price to go stale. The deal contract requires the guard's price and timestamp to equal its own oracle quote, and every deal stores which checks ran and their result (Pyth price, deviation, FX market open or closed, peg offset, number of fresh peg sources). CLP, COP and PEN have no Pyth feed yet, so they are locked on Reflector alone with the freshness and peg checks, and the app says so before the seller signs. Pyth's Stellar SDK is vendored onto soroban-sdk 30.

**2. Pay from another chain (Circle CCTP v2).** A payer burns USDC on Arc, Base Sepolia or Ethereum Sepolia with `depositForBurnWithHook`. Circle's `CctpForwarder` is the mint recipient and the deal's escrow is the `forwardRecipient`, so once Circle attests, one `mint_and_forward` call mints the USDC on Stellar straight into the escrow. The app's relayer submits that call, so the payer needs no Stellar account. It relays only burns that pay a Trato deal's escrow and checks the message nonce, so nothing can be minted twice. Tested on testnet: burn on Arc to USDC in the escrow in 12 seconds.

**3. A deposit address per deal (CAP-84, Protocol 30).** Each deal gets a `W…` muxed contract address: its own escrow plus the deal id. A transfer to it lands directly in the escrow and its event carries the deal id. Because a CAP-84 transfer does not call the receiving contract, a pooled Trato address would need a trusted keeper to sort money by deal; using the escrow itself avoids any intermediary. Anyone can pay it from a Stellar wallet (a financier, a parent company), and the deal page checks any `W…` address you were sent: it decodes the escrow and deal id and warns if they do not belong together.

**4. Any Stellar wallet.** Stellar Wallets Kit (Freighter, xBull, Lobstr, MetaMask Stellar and more) next to passkey sign-in.

**5. Portuguese and Turkish.** Full UI in English, Spanish, Portuguese and Turkish with local number and date formats.

**6. Protocol 30.** soroban-sdk 30 and Stellar CLI 30.

The deal timeline is rebuilt from on-chain events and tells the three funding paths apart (buyer, deposit address with the payer, CCTP with the source chain).

### Stellar and partner tech

| | |
|---|---|
| Soroban (soroban-sdk 30) | `trato` deal contract, `price-guard`, `fx-proxy` |
| Reflector | FX rates that get locked |
| Pyth Pro | Signed FX prices verified on-chain |
| Chainlink, RedStone | USDC/USD peg check |
| Trustless Work | Milestone USDC escrow |
| Circle CCTP v2 | USDC from Arc, Base, Ethereum into the escrow |
| Muxed contract addresses (CAP-84) | One deposit address per deal |
| Stellar Wallets Kit, WebAuthn passkeys | Wallets and seedless sign-in |
| Stellar RPC events | The activity timeline |

### Testnet deployment

- `trato`: `CAC3C2CX7CKLCXBYQVCGQFHDWBGOXCFVUFB6LUKX2FUV3WEMOMPZNPLS`
- `price-guard`: `CAJFQK3AMF45UOMVSUNTWTQD54TCSBDFIWNSZB45YMUD7N2ESR6Z7IPN`
- `fx-proxy`: `CA5IHH725PEPIGQJPAHIXBLXW5ANHHMRVCQ2IHUHFGTCBRGVIQUJGYF6`
- Example CCTP deposit: [burn on Arc](https://explorer.testnet.arc.io/tx/0xb50e1f6a90bb1739834be97bd9c91c42b7f29321a4649ce832ce996548be30ae) → [mint into deal #6's escrow on Stellar](https://stellar.expert/explorer/testnet/tx/901ecb90040791096e70a11e2111f1f72ee2817f15d06caef0bd8eb625a27b85)

Seven demo deals cover every state: proposed, accepted, active with a stamped air waybill and a paid milestone, completed, cancelled, funded through CCTP, and part-funded through CCTP and the deposit address.

55 contract tests (trato 22, price-guard 16, fx-proxy 6, vendored Pyth SDK 11).

### Limits

- Testnet only. For mainnet: read Reflector directly instead of the proxy, and tighten the USDC peg freshness limit.
- CLP, COP and PEN are single-source until Pyth publishes those feeds.
- Exchanges cannot withdraw to `W…` addresses yet (classic payments have no muxed-contract destination).

---
