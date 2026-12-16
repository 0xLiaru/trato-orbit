//! # Trato price guard
//!
//! Before Trato locks a deal's rate, this contract checks two things that a single oracle
//! cannot show on its own:
//!
//! 1. **The FX rate agrees with a second, independent source.** The rate Trato locks comes
//!    from Reflector (through the FX proxy). For currencies Pyth Pro quotes (USD/TRY,
//!    USD/BRL, USD/MXN, USD/ARS), the caller also passes a signed Pyth Pro update. The
//!    guard verifies its signature through Pyth's on-chain verifier, rejects it if it is
//!    old (so an old signed update cannot be replayed), converts it to Reflector's format
//!    and rejects the lock when the two disagree by more than the currency's limit.
//! 2. **USDC is still worth a dollar.** Deals settle in USDC, so a rate locked while USDC
//!    trades off its peg would quietly move value between the parties. The guard reads
//!    USDC/USD from Chainlink and RedStone and refuses to lock when any fresh reading is
//!    outside the peg band, or when too few sources have fresh data to tell.
//!
//! Every price is returned in Reflector's FX format: USD per one unit of the currency,
//! scaled by `10^14`.

#![no_std]

use pyth_lazer_stellar_sdk::{MarketSession, PythLazerClient};
use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    panic_with_error, symbol_short, Address, Bytes, BytesN, Env, String, Symbol, Vec, I256, U256,
};

/// Precision of every price this contract reads or returns (Reflector's FX precision).
pub const DECIMALS: u32 = 14;
/// `1.0` at [`DECIMALS`] precision: one USD, the USDC peg.
pub const ONE: i128 = 100_000_000_000_000;
/// Basis points in 100%.
pub const BPS: u32 = 10_000;
/// A source's timestamp may run at most this far ahead of the ledger clock.
pub const MAX_CLOCK_SKEW: u64 = 120;
/// RedStone's USDC price precision.
const REDSTONE_DECIMALS: u32 = 8;

const INSTANCE_TTL_THRESHOLD: u32 = 30 * 17_280;
const INSTANCE_TTL_EXTEND: u32 = 120 * 17_280;

// ---------------------------------------------------------------- types

/// SEP-40 asset identifier; fiat currencies are `Other(Symbol)`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

/// SEP-40 price record.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

/// A Chainlink Data Streams round, as the Chainlink proxy on Stellar returns it.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChainlinkRound {
    pub answer: I256,
    pub round_id: u64,
    pub timestamp: u64,
}

/// A RedStone price record (timestamps in milliseconds).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RedStonePrice {
    pub package_timestamp: u64,
    pub price: U256,
    pub write_timestamp: u64,
}

/// Where the guard reads its prices.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Sources {
    /// SEP-40 FX oracle Trato locks its rates from (the FX proxy on testnet, Reflector on mainnet).
    pub fx_oracle: Address,
    /// Pyth Pro (Lazer) verifier contract.
    pub pyth_verifier: Address,
    /// Chainlink proxy contract and the USDC/USD stream id.
    pub chainlink: Address,
    pub chainlink_feed: BytesN<32>,
    /// RedStone adapter contract and the USDC feed id.
    pub redstone: Address,
    pub redstone_feed: String,
}

/// Freshness and tolerance limits shared by every currency.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Params {
    /// Oldest FX oracle price accepted, in seconds.
    pub max_fx_age: u64,
    /// Oldest signed Pyth update accepted, in seconds. Keep this short: it is what stops an
    /// old, validly signed update from being replayed.
    pub max_pyth_age: u64,
    /// Furthest any fresh USDC reading may sit from $1, in basis points.
    pub peg_band_bps: u32,
    /// Oldest USDC reading counted as fresh, in seconds.
    pub max_peg_age: u64,
    /// Fresh USDC readings needed before a rate may be locked (1 or 2).
    pub min_peg_sources: u32,
}

/// How one currency is checked.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CurrencyGuard {
    /// Pyth Pro feed id. `None` for currencies Pyth does not quote; their rate is then
    /// checked for freshness only.
    pub pyth_feed: Option<u32>,
    /// True when the Pyth feed is quoted as USD/XXX (units of the currency per dollar),
    /// which is how Pyth quotes FX; the guard inverts it to Reflector's XXX/USD.
    pub pyth_inverted: bool,
    /// Largest accepted gap between the FX oracle and Pyth, in basis points.
    pub max_deviation_bps: u32,
}

/// One USDC/USD reading.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PegReading {
    pub source: Symbol,
    pub price: i128,
    pub timestamp: u64,
    /// Distance from $1 in basis points.
    pub offset_bps: u32,
    pub fresh: bool,
}

/// USDC peg check across every configured source.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PegStatus {
    /// Sources that answered; a source that failed or had no data is left out.
    pub readings: Vec<PegReading>,
    pub fresh_sources: u32,
    /// Largest distance from $1 among fresh readings, in basis points.
    pub max_offset_bps: u32,
    pub ok: bool,
}

/// A rate that passed every check, ready to lock.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardedRate {
    pub currency: Symbol,
    /// The FX oracle's rate: the one to lock.
    pub price: i128,
    pub timestamp: u64,
    /// Pyth's rate in the same format, when the currency is cross-checked.
    pub pyth_price: Option<i128>,
    /// Signing time of the Pyth update, in seconds.
    pub pyth_timestamp: Option<u64>,
    pub deviation_bps: Option<u32>,
    /// False when Pyth reports the FX market closed (weekends); prices are then the last
    /// traded ones on both sides.
    pub market_open: Option<bool>,
    pub peg: PegStatus,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The currency has no guard configured.
    NotGuarded = 1,
    /// The FX oracle has no price for the currency.
    FxUnavailable = 2,
    /// The FX oracle's price is too old.
    FxStale = 3,
    /// The currency is cross-checked against Pyth, but no Pyth update was passed.
    PythUpdateRequired = 4,
    /// Pyth's verifier rejected the update (bad signature, untrusted signer, malformed).
    PythInvalid = 5,
    /// The Pyth update was signed too long ago, or in the future.
    PythStale = 6,
    /// The Pyth update does not carry a usable price for the currency's feed.
    PythFeedMissing = 7,
    /// The FX oracle and Pyth disagree by more than the currency's limit.
    PriceDeviation = 8,
    /// A fresh USDC reading is outside the peg band.
    UsdcDepegged = 9,
    /// Too few USDC sources have fresh data to confirm the peg.
    PegUnverified = 10,
    /// A parameter is out of range.
    InvalidConfig = 11,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Admin,
    Sources,
    Params,
    Symbols,
    Guard(Symbol),
}

/// Published every time a rate passes the guard inside a transaction.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RateGuarded {
    #[topic]
    pub currency: Symbol,
    pub price: i128,
    pub pyth_price: Option<i128>,
    pub deviation_bps: Option<u32>,
    pub peg_offset_bps: u32,
}

// ---------------------------------------------------------------- clients

#[allow(dead_code)]
#[contractclient(name = "FxOracleClient")]
pub trait FxOracle {
    fn lastprice(env: Env, asset: Asset) -> Option<PriceData>;
}

#[allow(dead_code)]
#[contractclient(name = "ChainlinkClient")]
pub trait Chainlink {
    fn latest_round(env: Env, data_id: BytesN<32>, decimals: u32) -> Result<ChainlinkRound, soroban_sdk::Error>;
}

#[allow(dead_code)]
#[contractclient(name = "RedStoneClient")]
pub trait RedStone {
    fn read_price_data_for_feed(env: Env, feed_id: String) -> Result<RedStonePrice, soroban_sdk::Error>;
}

// ---------------------------------------------------------------- contract

#[contract]
pub struct PriceGuard;

#[contractimpl]
impl PriceGuard {
    pub fn __constructor(env: Env, admin: Address, sources: Sources, params: Params) {
        Self::validate_params(&env, &params);
        let s = env.storage().instance();
        s.set(&DataKey::Admin, &admin);
        s.set(&DataKey::Sources, &sources);
        s.set(&DataKey::Params, &params);
        s.set(&DataKey::Symbols, &Vec::<Symbol>::new(&env));
    }

    // ------------------------------------------------------------ admin

    /// Sets how `currency` is checked, or stops guarding it when `guard` is `None`.
    pub fn set_guard(env: Env, currency: Symbol, guard: Option<CurrencyGuard>) {
        Self::stored_admin(&env).require_auth();
        let s = env.storage().instance();
        let mut symbols: Vec<Symbol> = s.get(&DataKey::Symbols).unwrap();
        let pos = symbols.first_index_of(&currency);
        match guard {
            Some(g) => {
                if g.max_deviation_bps == 0 || g.max_deviation_bps > BPS {
                    panic_with_error!(&env, Error::InvalidConfig);
                }
                s.set(&DataKey::Guard(currency.clone()), &g);
                if pos.is_none() {
                    symbols.push_back(currency);
                }
            }
            None => {
                s.remove(&DataKey::Guard(currency));
                if let Some(i) = pos {
                    symbols.remove(i);
                }
            }
        }
        s.set(&DataKey::Symbols, &symbols);
    }

    pub fn set_params(env: Env, params: Params) {
        Self::stored_admin(&env).require_auth();
        Self::validate_params(&env, &params);
        env.storage().instance().set(&DataKey::Params, &params);
    }

    pub fn set_sources(env: Env, sources: Sources) {
        Self::stored_admin(&env).require_auth();
        env.storage().instance().set(&DataKey::Sources, &sources);
    }

    pub fn set_admin(env: Env, admin: Address) {
        Self::stored_admin(&env).require_auth();
        env.storage().instance().set(&DataKey::Admin, &admin);
    }

    // ------------------------------------------------------------ checks

    /// Returns the rate to lock for `currency`, or fails with the first check that did not
    /// pass. `pyth_update` is a signed Pyth Pro update in Stellar format (LE-ECDSA); it is
    /// required for cross-checked currencies and ignored for the others.
    pub fn check(env: Env, currency: Symbol, pyth_update: Option<Bytes>) -> GuardedRate {
        let s = env.storage().instance();
        let guard: CurrencyGuard = s
            .get(&DataKey::Guard(currency.clone()))
            .unwrap_or_else(|| panic_with_error!(&env, Error::NotGuarded));
        let sources: Sources = s.get(&DataKey::Sources).unwrap();
        let params: Params = s.get(&DataKey::Params).unwrap();
        let now = env.ledger().timestamp();

        // 1. The rate to lock.
        let fx = match FxOracleClient::new(&env, &sources.fx_oracle).try_lastprice(&Asset::Other(currency.clone())) {
            Ok(Ok(Some(p))) if p.price > 0 => p,
            _ => panic_with_error!(&env, Error::FxUnavailable),
        };
        if !is_fresh(now, fx.timestamp, params.max_fx_age) {
            panic_with_error!(&env, Error::FxStale);
        }

        // 2. Cross-check against Pyth.
        let mut pyth_price = None;
        let mut pyth_timestamp = None;
        let mut deviation_bps = None;
        let mut market_open = None;
        if let Some(feed_id) = guard.pyth_feed {
            let update = pyth_update.unwrap_or_else(|| panic_with_error!(&env, Error::PythUpdateRequired));
            let (price, ts, open) = Self::read_pyth(&env, &sources, &params, feed_id, guard.pyth_inverted, &update);
            let deviation = deviation_bps_of(fx.price, price);
            if deviation > guard.max_deviation_bps {
                panic_with_error!(&env, Error::PriceDeviation);
            }
            pyth_price = Some(price);
            pyth_timestamp = Some(ts);
            deviation_bps = Some(deviation);
            market_open = Some(open);
        }

        // 3. USDC peg.
        let peg = Self::read_peg(&env, &sources, &params);
        if peg.fresh_sources < params.min_peg_sources {
            panic_with_error!(&env, Error::PegUnverified);
        }
        if peg.max_offset_bps > params.peg_band_bps {
            panic_with_error!(&env, Error::UsdcDepegged);
        }

        RateGuarded {
            currency: currency.clone(),
            price: fx.price,
            pyth_price,
            deviation_bps,
            peg_offset_bps: peg.max_offset_bps,
        }
        .publish(&env);
        s.extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND);

        GuardedRate {
            currency,
            price: fx.price,
            timestamp: fx.timestamp,
            pyth_price,
            pyth_timestamp,
            deviation_bps,
            market_open,
            peg,
        }
    }

    /// The USDC peg as it stands now. Never fails: `ok` says whether a lock would pass.
    pub fn peg(env: Env) -> PegStatus {
        let s = env.storage().instance();
        let sources: Sources = s.get(&DataKey::Sources).unwrap();
        let params: Params = s.get(&DataKey::Params).unwrap();
        Self::read_peg(&env, &sources, &params)
    }

    // ------------------------------------------------------------ views

    pub fn guard(env: Env, currency: Symbol) -> Option<CurrencyGuard> {
        env.storage().instance().get(&DataKey::Guard(currency))
    }

    pub fn currencies(env: Env) -> Vec<Symbol> {
        env.storage().instance().get(&DataKey::Symbols).unwrap()
    }

    pub fn sources(env: Env) -> Sources {
        env.storage().instance().get(&DataKey::Sources).unwrap()
    }

    pub fn params(env: Env) -> Params {
        env.storage().instance().get(&DataKey::Params).unwrap()
    }

    pub fn admin(env: Env) -> Address {
        Self::stored_admin(&env)
    }
}

impl PriceGuard {
    fn stored_admin(env: &Env) -> Address {
        env.storage().instance().get(&DataKey::Admin).unwrap()
    }

    fn validate_params(env: &Env, p: &Params) {
        let ok = p.max_fx_age > 0
            && p.max_pyth_age > 0
            && p.max_peg_age > 0
            && p.peg_band_bps > 0
            && p.peg_band_bps <= BPS
            && (1..=2).contains(&p.min_peg_sources);
        if !ok {
            panic_with_error!(env, Error::InvalidConfig);
        }
    }

    /// Verifies a Pyth update and returns the feed's price in Reflector format, the update's
    /// signing time in seconds, and whether the market is open.
    fn read_pyth(env: &Env, sources: &Sources, params: &Params, feed_id: u32, inverted: bool, update: &Bytes) -> (i128, u64, bool) {
        let verified = PythLazerClient::new(env, &sources.pyth_verifier)
            .verify_update(update)
            .unwrap_or_else(|_| panic_with_error!(env, Error::PythInvalid));
        let ts = verified.timestamp / 1_000_000;
        if !is_fresh(env.ledger().timestamp(), ts, params.max_pyth_age) {
            panic_with_error!(env, Error::PythStale);
        }
        let feed = verified
            .feeds
            .iter()
            .find(|f| f.feed_id == feed_id)
            .unwrap_or_else(|| panic_with_error!(env, Error::PythFeedMissing));
        let price = match (feed.price, feed.exponent) {
            (Some(p), Some(e)) if p > 0 => to_fx_decimals(p as i128, e as i32, inverted),
            _ => None,
        }
        .unwrap_or_else(|| panic_with_error!(env, Error::PythFeedMissing));
        let open = !matches!(feed.market_session, Some(MarketSession::Closed));
        (price, ts, open)
    }

    fn read_peg(env: &Env, sources: &Sources, params: &Params) -> PegStatus {
        let now = env.ledger().timestamp();
        let mut readings = Vec::new(env);

        if let Ok(Ok(round)) = ChainlinkClient::new(env, &sources.chainlink).try_latest_round(&sources.chainlink_feed, &DECIMALS) {
            if let Some(price) = round.answer.to_i128() {
                readings.push_back(peg_reading(symbol_short!("chainlink"), price, round.timestamp, now, params));
            }
        }
        if let Ok(Ok(data)) = RedStoneClient::new(env, &sources.redstone).try_read_price_data_for_feed(&sources.redstone_feed) {
            let scaled = data
                .price
                .to_u128()
                .and_then(|p| i128::try_from(p).ok())
                .and_then(|p| p.checked_mul(10i128.pow(DECIMALS - REDSTONE_DECIMALS)));
            if let Some(price) = scaled {
                readings.push_back(peg_reading(symbol_short!("redstone"), price, data.package_timestamp / 1000, now, params));
            }
        }

        let mut fresh_sources = 0u32;
        let mut max_offset_bps = 0u32;
        for r in readings.iter() {
            if r.fresh {
                fresh_sources += 1;
                max_offset_bps = max_offset_bps.max(r.offset_bps);
            }
        }
        let ok = fresh_sources >= params.min_peg_sources && max_offset_bps <= params.peg_band_bps;
        PegStatus {
            readings,
            fresh_sources,
            max_offset_bps,
            ok,
        }
    }
}

// ---------------------------------------------------------------- math

/// True when `ts` is at most `max_age` seconds old and not beyond the allowed clock skew.
fn is_fresh(now: u64, ts: u64, max_age: u64) -> bool {
    ts <= now.saturating_add(MAX_CLOCK_SKEW) && now.saturating_sub(ts) <= max_age
}

fn peg_reading(source: Symbol, price: i128, timestamp: u64, now: u64, params: &Params) -> PegReading {
    let offset_bps = if price > 0 { deviation_bps_of(ONE, price) } else { BPS };
    PegReading {
        source,
        price,
        timestamp,
        offset_bps,
        fresh: price > 0 && is_fresh(now, timestamp, params.max_peg_age),
    }
}

/// `|a - b| / a` in basis points, rounded up and capped at `u32::MAX`. `a` must be positive.
pub fn deviation_bps_of(a: i128, b: i128) -> u32 {
    let diff = (a - b).unsigned_abs();
    let a = a.unsigned_abs();
    let bps = diff
        .checked_mul(BPS as u128)
        .map(|n| n.div_ceil(a))
        .unwrap_or(u128::MAX);
    u32::try_from(bps).unwrap_or(u32::MAX)
}

/// Converts a Pyth price `mantissa * 10^exponent` to USD per unit of currency at
/// [`DECIMALS`] precision. With `inverted`, the Pyth price is units of currency per USD.
pub fn to_fx_decimals(mantissa: i128, exponent: i32, inverted: bool) -> Option<i128> {
    if mantissa <= 0 || !(-18..=18).contains(&exponent) {
        return None;
    }
    let shift = DECIMALS as i32 + if inverted { -exponent } else { exponent };
    let value = if inverted {
        // 10^(DECIMALS - exponent) / mantissa
        10i128.checked_pow(u32::try_from(shift).ok()?)? / mantissa
    } else if shift >= 0 {
        mantissa.checked_mul(10i128.checked_pow(shift as u32)?)?
    } else {
        mantissa / 10i128.checked_pow((-shift) as u32)?
    };
    (value > 0).then_some(value)
}

#[cfg(test)]
mod test;

#[cfg(any(test, feature = "testutils"))]
pub mod testutils;
