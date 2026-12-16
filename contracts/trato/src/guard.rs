//! Client for Trato's price guard (`contracts/price-guard`). The types mirror that
//! contract's interface field for field, so its results decode here without linking it in.

use soroban_sdk::{contractclient, contracterror, contracttype, Address, Bytes, BytesN, Env, String, Symbol, Vec};

/// The guard's error codes. Trato maps each to its own error so the app sees one code space.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum GuardError {
    NotGuarded = 1,
    FxUnavailable = 2,
    FxStale = 3,
    PythUpdateRequired = 4,
    PythInvalid = 5,
    PythStale = 6,
    PythFeedMissing = 7,
    PriceDeviation = 8,
    UsdcDepegged = 9,
    PegUnverified = 10,
    InvalidConfig = 11,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Sources {
    pub fx_oracle: Address,
    pub pyth_verifier: Address,
    pub chainlink: Address,
    pub chainlink_feed: BytesN<32>,
    pub redstone: Address,
    pub redstone_feed: String,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PegReading {
    pub source: Symbol,
    pub price: i128,
    pub timestamp: u64,
    pub offset_bps: u32,
    pub fresh: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PegStatus {
    pub readings: Vec<PegReading>,
    pub fresh_sources: u32,
    pub max_offset_bps: u32,
    pub ok: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardedRate {
    pub currency: Symbol,
    pub price: i128,
    pub timestamp: u64,
    pub pyth_price: Option<i128>,
    pub pyth_timestamp: Option<u64>,
    pub deviation_bps: Option<u32>,
    pub market_open: Option<bool>,
    pub peg: PegStatus,
}

#[allow(dead_code)]
#[contractclient(name = "PriceGuardClient")]
pub trait PriceGuard {
    fn check(env: Env, currency: Symbol, pyth_update: Option<Bytes>) -> Result<GuardedRate, GuardError>;
    fn sources(env: Env) -> Sources;
}
