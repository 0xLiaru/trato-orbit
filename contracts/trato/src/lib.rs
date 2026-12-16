//! # Trato deal contract
//!
//! A cross-border trade deal between a seller (exporter) and a buyer (importer):
//!
//! 1. The seller creates a deal invoiced in a local currency (e.g. 2,500,000.00 ARS).
//!    The contract reads the FX rate from a Reflector oracle and locks the USDC amount
//!    for every milestone (e.g. 30% on shipment, 70% on delivery).
//! 2. The buyer accepts the terms before the quote expires. If it expired, the seller
//!    can re-quote at the current rate.
//! 3. A Trustless Work multi-release escrow holding the USDC is linked to the deal.
//!    Funds move in the escrow; this contract keeps the agreed terms, the locked rate
//!    and tamper-proof evidence (document hashes) for each milestone.
//! 4. The buyer closes the deal once every milestone is settled.
//!
//! When a price guard is configured (`set_price_guard`), every rate is checked by it before
//! it is locked: the FX rate is cross-checked against a signed Pyth Pro update, and the USDC
//! peg against Chainlink and RedStone. The guard's findings are stored with the deal.
//!
//! Amounts: invoice amounts use 2 decimals (minor units, e.g. cents/centavos);
//! USDC amounts use 7 decimals, as Stellar assets do. USDC is treated as 1:1 with USD.

#![no_std]

mod guard;
mod oracle;

use guard::{GuardError, PriceGuardClient};
use oracle::{Asset, ReflectorClient};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address,
    Bytes, BytesN, Env, String, Symbol, Vec,
};

/// Decimals of invoice amounts (minor units).
pub const INVOICE_DECIMALS: u32 = 2;
/// Decimals of Stellar asset amounts (USDC).
pub const USDC_DECIMALS: u32 = 7;
/// Basis points in 100%.
pub const BPS_TOTAL: u32 = 10_000;
/// Maximum milestones per deal (Trustless Work allows up to 50; trade deals need few).
pub const MAX_MILESTONES: u32 = 10;
/// Bounds for how long a locked quote stays valid for the buyer to accept.
pub const MIN_QUOTE_TTL: u64 = 5 * 60;
pub const MAX_QUOTE_TTL: u64 = 7 * 24 * 60 * 60;

const DAY_IN_LEDGERS: u32 = 17_280;
const DEAL_TTL_THRESHOLD: u32 = 30 * DAY_IN_LEDGERS;
const DEAL_TTL_EXTEND: u32 = 120 * DAY_IN_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    CurrencyNotSupported = 1,
    PriceUnavailable = 2,
    PriceStale = 3,
    InvalidAmount = 4,
    InvalidMilestones = 5,
    InvalidParties = 6,
    InvalidQuoteTtl = 7,
    DealNotFound = 8,
    InvalidStatus = 9,
    QuoteExpired = 10,
    QuoteStillValid = 11,
    MilestoneNotFound = 12,
    NotAParty = 13,
    Overflow = 14,
    /// The price guard has no rule for this currency.
    CurrencyNotGuarded = 15,
    /// The currency is cross-checked against Pyth, but no Pyth update was sent.
    PythUpdateRequired = 16,
    /// Pyth's verifier rejected the update, or it has no price for the currency.
    PythUpdateInvalid = 17,
    /// The Pyth update was signed too long ago.
    PythUpdateStale = 18,
    /// The FX oracle and Pyth disagree by more than the allowed limit.
    PriceDeviation = 19,
    /// USDC is trading off its $1 peg.
    UsdcDepegged = 20,
    /// Too few USDC price sources have fresh data to confirm the peg.
    PegUnverified = 21,
    /// The price guard could not be reached, or reads a different FX oracle than Trato.
    PriceGuardUnavailable = 22,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DealStatus {
    /// Created by the seller with a locked quote, waiting for the buyer.
    Proposed,
    /// Buyer accepted the terms; waiting for the escrow to be linked.
    Accepted,
    /// Escrow linked; goods and milestones in progress.
    Active,
    /// All milestones settled; closed by the buyer.
    Completed,
    /// Cancelled before the escrow was linked.
    Cancelled,
}

/// Milestone terms as provided by the seller.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MilestoneInput {
    pub title: String,
    /// Share of the invoice in basis points (3000 = 30%).
    pub bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Milestone {
    pub title: String,
    pub bps: u32,
    /// Local-currency amount for this milestone (2 decimals).
    pub invoice_amount: i128,
    /// USDC amount for this milestone at the locked rate (7 decimals).
    pub usdc_amount: i128,
    /// SHA-256 hash of the latest evidence document (e.g. bill of lading).
    pub evidence: Option<BytesN<32>>,
    pub evidence_at: u64,
}

/// A rate read from the oracle.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Quote {
    pub currency: Symbol,
    pub invoice_amount: i128,
    /// USD value of 1 unit of `currency`, scaled by 10^rate_decimals.
    pub rate: i128,
    pub rate_decimals: u32,
    /// Oracle timestamp of the rate (unix seconds).
    pub rate_timestamp: u64,
    pub usdc_amount: i128,
}

/// What the price guard found when the rate was locked.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardCheck {
    /// Pyth's rate in the same format as `Deal::rate`; `None` when the currency has no
    /// Pyth feed and the rate comes from a single source.
    pub pyth_price: Option<i128>,
    /// Gap between the locked rate and Pyth, in basis points.
    pub deviation_bps: Option<u32>,
    /// False when Pyth reported the FX market closed (weekends, holidays).
    pub market_open: Option<bool>,
    /// Largest distance of a fresh USDC reading from $1, in basis points.
    pub peg_offset_bps: u32,
    /// USDC price sources with fresh data.
    pub peg_sources: u32,
}

/// How the locked rate was checked.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RateCheck {
    /// No price guard was configured: the rate is the oracle's, checked for freshness only.
    Unchecked,
    /// The rate passed the price guard.
    Guarded(GuardCheck),
}

impl RateCheck {
    pub fn deviation_bps(&self) -> Option<u32> {
        match self {
            RateCheck::Guarded(g) => g.deviation_bps,
            RateCheck::Unchecked => None,
        }
    }
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Deal {
    pub id: u64,
    pub seller: Address,
    pub buyer: Address,
    pub arbiter: Address,
    /// Free text shown to both parties, e.g. invoice number and goods.
    pub reference: String,
    pub currency: Symbol,
    pub invoice_amount: i128,
    pub rate: i128,
    pub rate_decimals: u32,
    pub rate_timestamp: u64,
    pub usdc_amount: i128,
    /// How the locked rate was checked, with the price guard's findings.
    pub rate_check: RateCheck,
    pub quote_ttl: u64,
    pub quote_expires_at: u64,
    pub milestones: Vec<Milestone>,
    pub status: DealStatus,
    /// Trustless Work escrow contract holding the USDC.
    pub escrow: Option<Address>,
    pub created_at: u64,
    pub updated_at: u64,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Admin,
    Oracle,
    MaxPriceAge,
    PriceGuard,
    NextDealId,
    Currency(Symbol),
    Deal(u64),
}

// ---------------------------------------------------------------- events

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DealCreated {
    #[topic]
    pub deal_id: u64,
    pub seller: Address,
    pub buyer: Address,
    pub currency: Symbol,
    pub invoice_amount: i128,
    pub usdc_amount: i128,
    pub rate: i128,
    pub deviation_bps: Option<u32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DealRequoted {
    #[topic]
    pub deal_id: u64,
    pub rate: i128,
    pub usdc_amount: i128,
    pub deviation_bps: Option<u32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DealAccepted {
    #[topic]
    pub deal_id: u64,
    pub buyer: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowLinked {
    #[topic]
    pub deal_id: u64,
    pub escrow: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EvidenceSubmitted {
    #[topic]
    pub deal_id: u64,
    pub milestone: u32,
    pub hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DealCompleted {
    #[topic]
    pub deal_id: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DealCancelled {
    #[topic]
    pub deal_id: u64,
    pub by: Address,
}

// ---------------------------------------------------------------- contract

#[contract]
pub struct Trato;

#[contractimpl]
impl Trato {
    /// `oracle`: Reflector FX oracle (base USD). `max_price_age`: seconds after which
    /// an oracle price is considered stale. `currencies`: invoice currencies enabled at deploy.
    /// `price_guard`: optional price guard; it must read the same FX oracle.
    pub fn __constructor(
        env: Env,
        admin: Address,
        oracle: Address,
        max_price_age: u64,
        currencies: Vec<Symbol>,
        price_guard: Option<Address>,
    ) {
        let s = env.storage().instance();
        s.set(&DataKey::Admin, &admin);
        s.set(&DataKey::Oracle, &oracle);
        if let Some(g) = price_guard {
            Self::check_guard_oracle(&env, &g, &oracle);
            s.set(&DataKey::PriceGuard, &g);
        }
        s.set(&DataKey::MaxPriceAge, &max_price_age);
        s.set(&DataKey::NextDealId, &1u64);
        for c in currencies.iter() {
            env.storage().persistent().set(&DataKey::Currency(c), &true);
        }
    }

    // ------------------------------------------------------------ admin

    pub fn set_currency(env: Env, currency: Symbol, enabled: bool) {
        Self::admin(&env).require_auth();
        let key = DataKey::Currency(currency);
        if enabled {
            env.storage().persistent().set(&key, &true);
        } else {
            env.storage().persistent().remove(&key);
        }
    }

    pub fn set_oracle(env: Env, oracle: Address, max_price_age: u64) {
        Self::admin(&env).require_auth();
        if let Some(g) = env.storage().instance().get::<_, Address>(&DataKey::PriceGuard) {
            Self::check_guard_oracle(&env, &g, &oracle);
        }
        env.storage().instance().set(&DataKey::Oracle, &oracle);
        env.storage().instance().set(&DataKey::MaxPriceAge, &max_price_age);
    }

    /// Sets the price guard every locked rate must pass, or removes it with `None`.
    pub fn set_price_guard(env: Env, price_guard: Option<Address>) {
        Self::admin(&env).require_auth();
        let s = env.storage().instance();
        match price_guard {
            Some(g) => {
                let oracle: Address = s.get(&DataKey::Oracle).unwrap();
                Self::check_guard_oracle(&env, &g, &oracle);
                s.set(&DataKey::PriceGuard, &g);
            }
            None => s.remove(&DataKey::PriceGuard),
        }
    }

    pub fn set_admin(env: Env, new_admin: Address) {
        Self::admin(&env).require_auth();
        env.storage().instance().set(&DataKey::Admin, &new_admin);
    }

    // ------------------------------------------------------------ views

    pub fn is_supported(env: Env, currency: Symbol) -> bool {
        env.storage().persistent().has(&DataKey::Currency(currency))
    }

    pub fn oracle(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Oracle).unwrap()
    }

    pub fn price_guard(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::PriceGuard)
    }

    /// Price an invoice at the current oracle rate without creating a deal. This is a
    /// preview: it does not run the price guard, which `create_deal` and `requote` do.
    pub fn quote(env: Env, currency: Symbol, invoice_amount: i128) -> Quote {
        Self::fetch_quote(&env, &currency, invoice_amount)
    }

    pub fn get_deal(env: Env, deal_id: u64) -> Deal {
        Self::load(&env, deal_id)
    }

    /// Number of deals created so far (ids run from 1 to deal_count).
    pub fn deal_count(env: Env) -> u64 {
        let next: u64 = env.storage().instance().get(&DataKey::NextDealId).unwrap();
        next - 1
    }

    // ------------------------------------------------------------ deal flow

    /// Seller creates a deal; the USDC amounts are locked at the current oracle rate.
    /// `pyth_update`: a signed Pyth Pro update, required when the price guard cross-checks
    /// the currency against Pyth (TRY, BRL, MXN, ARS); otherwise pass `None`.
    #[allow(clippy::too_many_arguments)]
    pub fn create_deal(
        env: Env,
        seller: Address,
        buyer: Address,
        arbiter: Address,
        currency: Symbol,
        invoice_amount: i128,
        milestones: Vec<MilestoneInput>,
        reference: String,
        quote_ttl: u64,
        pyth_update: Option<Bytes>,
    ) -> u64 {
        seller.require_auth();

        if seller == buyer || arbiter == seller || arbiter == buyer {
            panic_with_error!(&env, Error::InvalidParties);
        }
        if !(MIN_QUOTE_TTL..=MAX_QUOTE_TTL).contains(&quote_ttl) {
            panic_with_error!(&env, Error::InvalidQuoteTtl);
        }
        Self::validate_milestones(&env, &milestones);

        let q = Self::fetch_quote(&env, &currency, invoice_amount);
        let rate_check = Self::run_guard(&env, &q, pyth_update);
        let now = env.ledger().timestamp();

        let id: u64 = env.storage().instance().get(&DataKey::NextDealId).unwrap();
        env.storage().instance().set(&DataKey::NextDealId, &(id + 1));

        let mut terms = Vec::new(&env);
        for m in milestones.iter() {
            terms.push_back(Milestone {
                title: m.title,
                bps: m.bps,
                invoice_amount: 0,
                usdc_amount: 0,
                evidence: None,
                evidence_at: 0,
            });
        }

        let mut deal = Deal {
            id,
            seller: seller.clone(),
            buyer: buyer.clone(),
            arbiter,
            reference,
            currency: currency.clone(),
            invoice_amount,
            rate: 0,
            rate_decimals: 0,
            rate_timestamp: 0,
            usdc_amount: 0,
            rate_check,
            quote_ttl,
            quote_expires_at: 0,
            milestones: terms,
            status: DealStatus::Proposed,
            escrow: None,
            created_at: now,
            updated_at: now,
        };
        Self::apply_quote(&env, &mut deal, &q);
        Self::save(&env, &deal);

        DealCreated {
            deal_id: id,
            seller,
            buyer,
            currency,
            invoice_amount,
            usdc_amount: deal.usdc_amount,
            rate: deal.rate,
            deviation_bps: deal.rate_check.deviation_bps(),
        }
        .publish(&env);
        id
    }

    /// Seller refreshes an expired quote at the current oracle rate. `pyth_update` as in
    /// `create_deal`.
    pub fn requote(env: Env, deal_id: u64, pyth_update: Option<Bytes>) -> Deal {
        let mut deal = Self::load(&env, deal_id);
        deal.seller.require_auth();
        Self::expect_status(&env, &deal, DealStatus::Proposed);
        if env.ledger().timestamp() <= deal.quote_expires_at {
            panic_with_error!(&env, Error::QuoteStillValid);
        }
        let q = Self::fetch_quote(&env, &deal.currency, deal.invoice_amount);
        deal.rate_check = Self::run_guard(&env, &q, pyth_update);
        Self::apply_quote(&env, &mut deal, &q);
        Self::save(&env, &deal);
        DealRequoted {
            deal_id,
            rate: deal.rate,
            usdc_amount: deal.usdc_amount,
            deviation_bps: deal.rate_check.deviation_bps(),
        }
        .publish(&env);
        deal
    }

    /// Buyer accepts the terms and the locked rate.
    pub fn accept_deal(env: Env, deal_id: u64) -> Deal {
        let mut deal = Self::load(&env, deal_id);
        deal.buyer.require_auth();
        Self::expect_status(&env, &deal, DealStatus::Proposed);
        if env.ledger().timestamp() > deal.quote_expires_at {
            panic_with_error!(&env, Error::QuoteExpired);
        }
        deal.status = DealStatus::Accepted;
        Self::save(&env, &deal);
        DealAccepted {
            deal_id,
            buyer: deal.buyer.clone(),
        }
        .publish(&env);
        deal
    }

    /// Links the Trustless Work escrow that holds the deal's USDC. Either party may link it.
    pub fn link_escrow(env: Env, deal_id: u64, caller: Address, escrow: Address) -> Deal {
        let mut deal = Self::load(&env, deal_id);
        Self::require_party(&env, &deal, &caller);
        Self::expect_status(&env, &deal, DealStatus::Accepted);
        deal.escrow = Some(escrow.clone());
        deal.status = DealStatus::Active;
        Self::save(&env, &deal);
        EscrowLinked { deal_id, escrow }.publish(&env);
        deal
    }

    /// Seller records the SHA-256 hash of a milestone document (bill of lading,
    /// delivery receipt...). Re-submitting replaces it; every version stays in the event log.
    pub fn submit_evidence(env: Env, deal_id: u64, milestone: u32, hash: BytesN<32>) -> Deal {
        let mut deal = Self::load(&env, deal_id);
        deal.seller.require_auth();
        Self::expect_status(&env, &deal, DealStatus::Active);
        let mut m = deal
            .milestones
            .get(milestone)
            .unwrap_or_else(|| panic_with_error!(&env, Error::MilestoneNotFound));
        m.evidence = Some(hash.clone());
        m.evidence_at = env.ledger().timestamp();
        deal.milestones.set(milestone, m);
        Self::save(&env, &deal);
        EvidenceSubmitted {
            deal_id,
            milestone,
            hash,
        }
        .publish(&env);
        deal
    }

    /// Buyer closes the deal once all milestones are settled in the escrow.
    pub fn complete_deal(env: Env, deal_id: u64) -> Deal {
        let mut deal = Self::load(&env, deal_id);
        deal.buyer.require_auth();
        Self::expect_status(&env, &deal, DealStatus::Active);
        deal.status = DealStatus::Completed;
        Self::save(&env, &deal);
        DealCompleted { deal_id }.publish(&env);
        deal
    }

    /// Either party cancels a deal before the escrow is linked.
    pub fn cancel_deal(env: Env, deal_id: u64, caller: Address) -> Deal {
        let mut deal = Self::load(&env, deal_id);
        Self::require_party(&env, &deal, &caller);
        if deal.status != DealStatus::Proposed && deal.status != DealStatus::Accepted {
            panic_with_error!(&env, Error::InvalidStatus);
        }
        deal.status = DealStatus::Cancelled;
        Self::save(&env, &deal);
        DealCancelled {
            deal_id,
            by: caller,
        }
        .publish(&env);
        deal
    }
}

// ---------------------------------------------------------------- internals

impl Trato {
    fn admin(env: &Env) -> Address {
        env.storage().instance().get(&DataKey::Admin).unwrap()
    }

    fn load(env: &Env, deal_id: u64) -> Deal {
        let key = DataKey::Deal(deal_id);
        let deal: Deal = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(env, Error::DealNotFound));
        env.storage()
            .persistent()
            .extend_ttl(&key, DEAL_TTL_THRESHOLD, DEAL_TTL_EXTEND);
        deal
    }

    fn save(env: &Env, deal: &Deal) {
        let mut deal = deal.clone();
        deal.updated_at = env.ledger().timestamp();
        let key = DataKey::Deal(deal.id);
        env.storage().persistent().set(&key, &deal);
        env.storage()
            .persistent()
            .extend_ttl(&key, DEAL_TTL_THRESHOLD, DEAL_TTL_EXTEND);
        env.storage()
            .instance()
            .extend_ttl(DEAL_TTL_THRESHOLD, DEAL_TTL_EXTEND);
    }

    fn expect_status(env: &Env, deal: &Deal, status: DealStatus) {
        if deal.status != status {
            panic_with_error!(env, Error::InvalidStatus);
        }
    }

    fn require_party(env: &Env, deal: &Deal, caller: &Address) {
        if *caller != deal.seller && *caller != deal.buyer {
            panic_with_error!(env, Error::NotAParty);
        }
        caller.require_auth();
    }

    fn validate_milestones(env: &Env, milestones: &Vec<MilestoneInput>) {
        let n = milestones.len();
        if n == 0 || n > MAX_MILESTONES {
            panic_with_error!(env, Error::InvalidMilestones);
        }
        let mut total: u32 = 0;
        for m in milestones.iter() {
            if m.bps == 0 || m.title.is_empty() {
                panic_with_error!(env, Error::InvalidMilestones);
            }
            total = total
                .checked_add(m.bps)
                .unwrap_or_else(|| panic_with_error!(env, Error::InvalidMilestones));
        }
        if total != BPS_TOTAL {
            panic_with_error!(env, Error::InvalidMilestones);
        }
    }

    /// Reads the oracle and converts `invoice_amount` (2 decimals) to USDC (7 decimals).
    fn fetch_quote(env: &Env, currency: &Symbol, invoice_amount: i128) -> Quote {
        if !env
            .storage()
            .persistent()
            .has(&DataKey::Currency(currency.clone()))
        {
            panic_with_error!(env, Error::CurrencyNotSupported);
        }
        if invoice_amount <= 0 {
            panic_with_error!(env, Error::InvalidAmount);
        }

        let oracle: Address = env.storage().instance().get(&DataKey::Oracle).unwrap();
        let max_age: u64 = env.storage().instance().get(&DataKey::MaxPriceAge).unwrap();
        let client = ReflectorClient::new(env, &oracle);

        let price = client
            .lastprice(&Asset::Other(currency.clone()))
            .unwrap_or_else(|| panic_with_error!(env, Error::PriceUnavailable));
        if price.price <= 0 {
            panic_with_error!(env, Error::PriceUnavailable);
        }
        let now = env.ledger().timestamp();
        if now.saturating_sub(price.timestamp) > max_age {
            panic_with_error!(env, Error::PriceStale);
        }
        let decimals = client.decimals();
        let usdc_amount = to_usdc(env, invoice_amount, price.price, decimals);
        if usdc_amount <= 0 {
            panic_with_error!(env, Error::InvalidAmount);
        }

        Quote {
            currency: currency.clone(),
            invoice_amount,
            rate: price.price,
            rate_decimals: decimals,
            rate_timestamp: price.timestamp,
            usdc_amount,
        }
    }

    /// Runs the price guard on a freshly read quote, if one is configured. The guard reads
    /// the same oracle in the same transaction, so it must see exactly the same price.
    fn run_guard(env: &Env, q: &Quote, pyth_update: Option<Bytes>) -> RateCheck {
        let Some(addr) = env.storage().instance().get::<_, Address>(&DataKey::PriceGuard) else {
            return RateCheck::Unchecked;
        };
        let g = match PriceGuardClient::new(env, &addr).try_check(&q.currency, &pyth_update) {
            Ok(Ok(g)) => g,
            Err(Ok(e)) => panic_with_error!(env, guard_error(e)),
            _ => panic_with_error!(env, Error::PriceGuardUnavailable),
        };
        if g.price != q.rate || g.timestamp != q.rate_timestamp {
            panic_with_error!(env, Error::PriceGuardUnavailable);
        }
        RateCheck::Guarded(GuardCheck {
            pyth_price: g.pyth_price,
            deviation_bps: g.deviation_bps,
            market_open: g.market_open,
            peg_offset_bps: g.peg.max_offset_bps,
            peg_sources: g.peg.fresh_sources,
        })
    }

    fn check_guard_oracle(env: &Env, guard: &Address, oracle: &Address) {
        match PriceGuardClient::new(env, guard).try_sources() {
            Ok(Ok(s)) if s.fx_oracle == *oracle => {}
            _ => panic_with_error!(env, Error::PriceGuardUnavailable),
        }
    }

    /// Writes the quote into the deal and splits amounts across milestones.
    /// The last milestone takes the rounding remainder so the parts always add up.
    fn apply_quote(env: &Env, deal: &mut Deal, q: &Quote) {
        deal.rate = q.rate;
        deal.rate_decimals = q.rate_decimals;
        deal.rate_timestamp = q.rate_timestamp;
        deal.usdc_amount = q.usdc_amount;
        deal.quote_expires_at = env.ledger().timestamp() + deal.quote_ttl;

        let n = deal.milestones.len();
        let mut invoice_left = deal.invoice_amount;
        let mut usdc_left = deal.usdc_amount;
        for i in 0..n {
            let mut m = deal.milestones.get(i).unwrap();
            if i + 1 == n {
                m.invoice_amount = invoice_left;
                m.usdc_amount = usdc_left;
            } else {
                m.invoice_amount = share(env, deal.invoice_amount, m.bps);
                m.usdc_amount = share(env, deal.usdc_amount, m.bps);
                invoice_left -= m.invoice_amount;
                usdc_left -= m.usdc_amount;
            }
            if m.usdc_amount <= 0 {
                panic_with_error!(env, Error::InvalidAmount);
            }
            deal.milestones.set(i, m);
        }
    }
}

fn guard_error(e: GuardError) -> Error {
    match e {
        GuardError::NotGuarded => Error::CurrencyNotGuarded,
        GuardError::FxUnavailable => Error::PriceUnavailable,
        GuardError::FxStale => Error::PriceStale,
        GuardError::PythUpdateRequired => Error::PythUpdateRequired,
        GuardError::PythInvalid | GuardError::PythFeedMissing => Error::PythUpdateInvalid,
        GuardError::PythStale => Error::PythUpdateStale,
        GuardError::PriceDeviation => Error::PriceDeviation,
        GuardError::UsdcDepegged => Error::UsdcDepegged,
        GuardError::PegUnverified => Error::PegUnverified,
        GuardError::InvalidConfig => Error::PriceGuardUnavailable,
    }
}

fn share(env: &Env, amount: i128, bps: u32) -> i128 {
    amount
        .checked_mul(bps as i128)
        .unwrap_or_else(|| panic_with_error!(env, Error::Overflow))
        / BPS_TOTAL as i128
}

/// usdc = invoice_minor * rate * 10^USDC_DECIMALS / (10^rate_decimals * 10^INVOICE_DECIMALS)
fn to_usdc(env: &Env, invoice_minor: i128, rate: i128, rate_decimals: u32) -> i128 {
    let num = invoice_minor
        .checked_mul(rate)
        .and_then(|v| v.checked_mul(10i128.pow(USDC_DECIMALS)))
        .unwrap_or_else(|| panic_with_error!(env, Error::Overflow));
    let den = 10i128
        .checked_pow(rate_decimals + INVOICE_DECIMALS)
        .unwrap_or_else(|| panic_with_error!(env, Error::Overflow));
    num / den
}

#[cfg(test)]
mod test;
