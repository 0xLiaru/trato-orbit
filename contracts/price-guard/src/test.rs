#![cfg(test)]

use super::*;
use soroban_sdk::{
    contract, contracterror, contractimpl, symbol_short,
    testutils::{Address as _, Events as _, Ledger},
    Address, Bytes, BytesN, Env, String, Symbol, I256, U256,
};

const NOW: u64 = 1_797_458_000;
const USD_TRY: u32 = 1_012;
const USD_TRY_MANTISSA: i64 = 512_826; // 51.2826 TRY per USD
const USD_TRY_EXP: i16 = -4;

// ---------------------------------------------------------------- mocks

#[contract]
pub struct MockFx;

#[contractimpl]
impl MockFx {
    pub fn set(env: Env, symbol: Symbol, price: Option<PriceData>) {
        match price {
            Some(p) => env.storage().instance().set(&symbol, &p),
            None => env.storage().instance().remove(&symbol),
        }
    }

    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        match asset {
            Asset::Other(s) => env.storage().instance().get(&s),
            Asset::Stellar(_) => None,
        }
    }
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum MockVerifyError {
    SignerNotTrusted = 6,
}

/// Stands in for Pyth's verifier: returns the payload unchanged, or rejects it when the
/// first byte is 0xFF (as if the signature did not check out).
#[contract]
pub struct MockVerifier;

#[contractimpl]
impl MockVerifier {
    pub fn verify_update(_env: Env, data: Bytes) -> Result<Bytes, MockVerifyError> {
        if data.get(0) == Some(0xFF) {
            return Err(MockVerifyError::SignerNotTrusted);
        }
        Ok(data)
    }
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum MockReadError {
    NoDataPresent = 50,
}

#[contract]
pub struct MockChainlink;

#[contractimpl]
impl MockChainlink {
    /// Stores a USDC price at 14 decimals, or clears it.
    pub fn set(env: Env, price: Option<i128>, timestamp: u64) {
        match price {
            Some(p) => env.storage().instance().set(&symbol_short!("p"), &(p, timestamp)),
            None => env.storage().instance().remove(&symbol_short!("p")),
        }
    }

    pub fn latest_round(env: Env, _data_id: BytesN<32>, decimals: u32) -> Result<ChainlinkRound, MockReadError> {
        assert_eq!(decimals, DECIMALS);
        let (p, ts): (i128, u64) = env.storage().instance().get(&symbol_short!("p")).ok_or(MockReadError::NoDataPresent)?;
        Ok(ChainlinkRound {
            answer: I256::from_i128(&env, p),
            round_id: 92,
            timestamp: ts,
        })
    }
}

#[contract]
pub struct MockRedStone;

#[contractimpl]
impl MockRedStone {
    /// Stores a USDC price at 8 decimals with a timestamp in seconds, or clears it.
    pub fn set(env: Env, price: Option<u128>, timestamp: u64) {
        match price {
            Some(p) => env.storage().instance().set(&symbol_short!("p"), &(p, timestamp)),
            None => env.storage().instance().remove(&symbol_short!("p")),
        }
    }

    pub fn read_price_data_for_feed(env: Env, feed_id: String) -> Result<RedStonePrice, MockReadError> {
        assert_eq!(feed_id, String::from_str(&env, "USDC"));
        let (p, ts): (u128, u64) = env.storage().instance().get(&symbol_short!("p")).ok_or(MockReadError::NoDataPresent)?;
        Ok(RedStonePrice {
            package_timestamp: ts * 1000,
            price: U256::from_u128(&env, p),
            write_timestamp: ts * 1000 + 9_000,
        })
    }
}

// ---------------------------------------------------------------- setup

struct Setup<'a> {
    env: Env,
    guard: PriceGuardClient<'a>,
    fx: MockFxClient<'a>,
    chainlink: MockChainlinkClient<'a>,
    redstone: MockRedStoneClient<'a>,
    admin: Address,
}

fn params() -> Params {
    Params {
        max_fx_age: 1_800,
        max_pyth_age: 60,
        peg_band_bps: 100,
        max_peg_age: 86_400,
        min_peg_sources: 1,
    }
}

fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.ledger().set_timestamp(NOW);

    let fx = MockFxClient::new(&env, &env.register(MockFx, ()));
    let verifier = env.register(MockVerifier, ());
    let chainlink = MockChainlinkClient::new(&env, &env.register(MockChainlink, ()));
    let redstone = MockRedStoneClient::new(&env, &env.register(MockRedStone, ()));
    let admin = Address::generate(&env);

    let sources = Sources {
        fx_oracle: fx.address.clone(),
        pyth_verifier: verifier,
        chainlink: chainlink.address.clone(),
        chainlink_feed: BytesN::from_array(&env, &[1; 32]),
        redstone: redstone.address.clone(),
        redstone_feed: String::from_str(&env, "USDC"),
    };
    let guard = PriceGuardClient::new(&env, &env.register(PriceGuard, (&admin, sources, params())));

    env.mock_all_auths();
    guard.set_guard(
        &symbol_short!("TRY"),
        &Some(CurrencyGuard {
            pyth_feed: Some(USD_TRY),
            pyth_inverted: true,
            max_deviation_bps: 150,
        }),
    );
    guard.set_guard(
        &symbol_short!("CLP"),
        &Some(CurrencyGuard {
            pyth_feed: None,
            pyth_inverted: false,
            max_deviation_bps: 150,
        }),
    );

    // Healthy markets: Reflector agrees with Pyth, USDC at $0.9998 on both sources.
    fx.set(&symbol_short!("TRY"), &Some(PriceData { price: pyth_try(), timestamp: NOW - 300 }));
    fx.set(&symbol_short!("CLP"), &Some(PriceData { price: 106_000_000_000, timestamp: NOW - 300 }));
    chainlink.set(&Some(99_980_339_000_000), &(NOW - 7_000));
    redstone.set(&Some(99_984_383), &(NOW - 13_000));

    Setup {
        env,
        guard,
        fx,
        chainlink,
        redstone,
        admin,
    }
}

/// USD per TRY at 14 decimals, as the guard derives it from the Pyth USD/TRY price.
fn pyth_try() -> i128 {
    to_fx_decimals(USD_TRY_MANTISSA as i128, USD_TRY_EXP as i32, true).unwrap()
}

/// Builds a Pyth Pro payload (the bytes the verifier returns) with one feed.
fn payload(env: &Env, signed_at: u64, feed_id: u32, mantissa: i64, exponent: i16, session: u16) -> Bytes {
    let mut b = Bytes::new(env);
    b.extend_from_slice(&2_479_346_549u32.to_le_bytes()); // magic
    b.extend_from_slice(&(signed_at * 1_000_000).to_le_bytes()); // microseconds
    b.push_back(1); // channel: real time
    b.push_back(1); // one feed
    b.extend_from_slice(&feed_id.to_le_bytes());
    b.push_back(3); // three properties
    b.push_back(0); // price
    b.extend_from_slice(&(mantissa as u64).to_le_bytes());
    b.push_back(4); // exponent
    b.extend_from_slice(&(exponent as u16).to_le_bytes());
    b.push_back(9); // market session
    b.extend_from_slice(&session.to_le_bytes());
    b
}

fn good_update(env: &Env) -> Option<Bytes> {
    Some(payload(env, NOW - 5, USD_TRY, USD_TRY_MANTISSA, USD_TRY_EXP, 0))
}

fn err<T>(e: Error) -> Result<T, Result<soroban_sdk::Error, soroban_sdk::InvokeError>> {
    Err(Ok(soroban_sdk::Error::from_contract_error(e as u32)))
}

// ---------------------------------------------------------------- conversions

#[test]
fn converts_pyth_prices_to_reflector_format() {
    // USD/TRY 51.2826 -> 0.01949979... USD per TRY
    assert_eq!(to_fx_decimals(512_826, -4, true), Some(1_949_979_135_223));
    // EUR/USD 1.0850 -> 1.085 USD per EUR
    assert_eq!(to_fx_decimals(108_500_000, -8, false), Some(108_500_000_000_000));
    // Exponent beyond 14 decimals on a direct quote truncates instead of overflowing.
    assert_eq!(to_fx_decimals(123_456_789, -18, false), Some(12_345));
    assert_eq!(to_fx_decimals(0, -4, true), None);
    assert_eq!(to_fx_decimals(1, -40, true), None);
}

#[test]
fn deviation_rounds_up() {
    assert_eq!(deviation_bps_of(10_000, 10_000), 0);
    assert_eq!(deviation_bps_of(10_000, 10_150), 150);
    assert_eq!(deviation_bps_of(10_000, 9_849), 151);
    assert_eq!(deviation_bps_of(1_000_000, 1_000_001), 1);
}

// ---------------------------------------------------------------- cross-check

#[test]
fn passes_when_reflector_and_pyth_agree() {
    let s = setup();
    // Reflector 0.4% above Pyth.
    let reflector = pyth_try() * 1004 / 1000;
    s.fx.set(&symbol_short!("TRY"), &Some(PriceData { price: reflector, timestamp: NOW - 300 }));

    let r = s.guard.check(&symbol_short!("TRY"), &good_update(&s.env));
    assert_eq!(r.price, reflector);
    assert_eq!(r.timestamp, NOW - 300);
    assert_eq!(r.pyth_price, Some(pyth_try()));
    assert_eq!(r.pyth_timestamp, Some(NOW - 5));
    assert_eq!(r.deviation_bps, Some(40));
    assert_eq!(r.market_open, Some(true));
    assert!(r.peg.ok);
    assert_eq!(r.peg.fresh_sources, 2);
    assert_eq!(r.peg.max_offset_bps, 2); // 0.99980339 -> 1.97 bps, rounded up
    assert_eq!(s.env.events().all().filter_by_contract(&s.guard.address).events().len(), 1);
}

#[test]
fn rejects_when_reflector_and_pyth_disagree() {
    let s = setup();
    let reflector = pyth_try() * 1016 / 1000; // 1.6% off, limit is 1.5%
    s.fx.set(&symbol_short!("TRY"), &Some(PriceData { price: reflector, timestamp: NOW - 300 }));
    assert_eq!(s.guard.try_check(&symbol_short!("TRY"), &good_update(&s.env)), err(Error::PriceDeviation));
}

#[test]
fn requires_a_pyth_update_for_cross_checked_currencies() {
    let s = setup();
    assert_eq!(s.guard.try_check(&symbol_short!("TRY"), &None), err(Error::PythUpdateRequired));
}

#[test]
fn rejects_an_update_the_verifier_does_not_accept() {
    let s = setup();
    let mut forged = payload(&s.env, NOW - 5, USD_TRY, USD_TRY_MANTISSA, USD_TRY_EXP, 0);
    forged.set(0, 0xFF);
    assert_eq!(s.guard.try_check(&symbol_short!("TRY"), &Some(forged)), err(Error::PythInvalid));
}

#[test]
fn rejects_old_or_future_updates() {
    let s = setup();
    // A validly signed update from two minutes ago cannot be replayed.
    let old = payload(&s.env, NOW - 61, USD_TRY, USD_TRY_MANTISSA, USD_TRY_EXP, 0);
    assert_eq!(s.guard.try_check(&symbol_short!("TRY"), &Some(old)), err(Error::PythStale));
    let future = payload(&s.env, NOW + MAX_CLOCK_SKEW + 1, USD_TRY, USD_TRY_MANTISSA, USD_TRY_EXP, 0);
    assert_eq!(s.guard.try_check(&symbol_short!("TRY"), &Some(future)), err(Error::PythStale));
    // Right at the limit is fine.
    let edge = payload(&s.env, NOW - 60, USD_TRY, USD_TRY_MANTISSA, USD_TRY_EXP, 0);
    assert!(s.guard.try_check(&symbol_short!("TRY"), &Some(edge)).is_ok());
}

#[test]
fn rejects_an_update_for_another_feed() {
    let s = setup();
    // A genuine USD/BRL update cannot be passed off as USD/TRY.
    let brl = payload(&s.env, NOW - 5, 1_013, 52_150, -4, 0);
    assert_eq!(s.guard.try_check(&symbol_short!("TRY"), &Some(brl)), err(Error::PythFeedMissing));
    let no_price = payload(&s.env, NOW - 5, USD_TRY, 0, USD_TRY_EXP, 0);
    assert_eq!(s.guard.try_check(&symbol_short!("TRY"), &Some(no_price)), err(Error::PythFeedMissing));
}

#[test]
fn reports_a_closed_fx_market() {
    let s = setup();
    let weekend = payload(&s.env, NOW - 5, USD_TRY, USD_TRY_MANTISSA, USD_TRY_EXP, 4);
    let r = s.guard.check(&symbol_short!("TRY"), &Some(weekend));
    assert_eq!(r.market_open, Some(false));
    assert_eq!(r.deviation_bps, Some(0));
}

#[test]
fn checks_currencies_without_pyth_for_freshness_and_peg_only() {
    let s = setup();
    // CLP has no Pyth feed; an update, if passed, is ignored.
    let r = s.guard.check(&symbol_short!("CLP"), &good_update(&s.env));
    assert_eq!(r.price, 106_000_000_000);
    assert_eq!(r.pyth_price, None);
    assert_eq!(r.deviation_bps, None);
    assert_eq!(r.market_open, None);
    assert!(r.peg.ok);
}

// ---------------------------------------------------------------- FX oracle

#[test]
fn rejects_unguarded_missing_and_stale_rates() {
    let s = setup();
    assert_eq!(s.guard.try_check(&symbol_short!("MXN"), &None), err(Error::NotGuarded));

    s.fx.set(&symbol_short!("CLP"), &None);
    assert_eq!(s.guard.try_check(&symbol_short!("CLP"), &None), err(Error::FxUnavailable));

    s.fx.set(&symbol_short!("CLP"), &Some(PriceData { price: 106_000_000_000, timestamp: NOW - 1_801 }));
    assert_eq!(s.guard.try_check(&symbol_short!("CLP"), &None), err(Error::FxStale));
}

// ---------------------------------------------------------------- USDC peg

#[test]
fn rejects_when_a_fresh_source_shows_a_depeg() {
    let s = setup();
    s.redstone.set(&Some(98_700_000), &(NOW - 60)); // $0.987
    assert_eq!(s.guard.try_check(&symbol_short!("CLP"), &None), err(Error::UsdcDepegged));

    let peg = s.guard.peg();
    assert!(!peg.ok);
    assert_eq!(peg.max_offset_bps, 130);
    assert_eq!(peg.readings.len(), 2);
}

#[test]
fn ignores_stale_and_failing_peg_sources() {
    let s = setup();
    // A stale off-peg reading does not block; one fresh source is enough by default.
    s.redstone.set(&Some(90_000_000), &(NOW - 86_401));
    s.chainlink.set(&None, &0);
    let peg = s.guard.peg();
    assert_eq!(peg.readings.len(), 1);
    assert_eq!(peg.fresh_sources, 0);
    assert_eq!(s.guard.try_check(&symbol_short!("CLP"), &None), err(Error::PegUnverified));

    s.redstone.set(&Some(100_010_000), &(NOW - 60));
    let r = s.guard.check(&symbol_short!("CLP"), &None);
    assert_eq!(r.peg.fresh_sources, 1);
    assert_eq!(r.peg.max_offset_bps, 1);
}

#[test]
fn can_require_both_peg_sources() {
    let s = setup();
    s.guard.set_params(&Params {
        min_peg_sources: 2,
        ..params()
    });
    assert!(s.guard.try_check(&symbol_short!("CLP"), &None).is_ok());
    s.chainlink.set(&Some(ONE), &(NOW - 86_401));
    assert_eq!(s.guard.try_check(&symbol_short!("CLP"), &None), err(Error::PegUnverified));
}

// ---------------------------------------------------------------- admin

#[test]
fn admin_manages_guards() {
    let s = setup();
    assert_eq!(s.guard.admin(), s.admin);
    assert_eq!(s.guard.currencies().len(), 2);

    s.guard.set_guard(&symbol_short!("CLP"), &None);
    assert_eq!(s.guard.currencies().len(), 1);
    assert_eq!(s.guard.guard(&symbol_short!("CLP")), None);
    assert_eq!(s.guard.try_check(&symbol_short!("CLP"), &None), err(Error::NotGuarded));

    let bad = CurrencyGuard {
        pyth_feed: None,
        pyth_inverted: false,
        max_deviation_bps: 0,
    };
    assert_eq!(s.guard.try_set_guard(&symbol_short!("PEN"), &Some(bad)), err(Error::InvalidConfig));
    assert_eq!(
        s.guard.try_set_params(&Params {
            min_peg_sources: 3,
            ..params()
        }),
        err(Error::InvalidConfig)
    );
}

#[test]
fn only_the_admin_can_configure() {
    let s = setup();
    s.env.set_auths(&[]);
    assert!(s.guard.try_set_guard(&symbol_short!("PEN"), &None).is_err());
    assert!(s.guard.try_set_params(&params()).is_err());
    assert!(s.guard.try_set_admin(&Address::generate(&s.env)).is_err());

    // With the admin's signature the same call goes through.
    s.env.mock_all_auths();
    s.guard.set_guard(&symbol_short!("PEN"), &None);
    assert_eq!(s.env.auths()[0].0, s.admin);
}
