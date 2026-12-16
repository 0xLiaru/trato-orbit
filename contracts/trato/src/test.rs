#![cfg(test)]
extern crate std;

use super::*;
use crate::oracle::{Asset, PriceData};
use soroban_sdk::{
    contract, contractimpl, symbol_short,
    testutils::{Address as _, Ledger},
    vec, Address, BytesN, Env, String, Symbol,
};

// ---------------------------------------------------------------- mock Reflector FX oracle

#[contract]
pub struct MockOracle;

#[contractimpl]
impl MockOracle {
    pub fn set_price(env: Env, code: Symbol, price: i128, timestamp: u64) {
        env.storage()
            .instance()
            .set(&code, &PriceData { price, timestamp });
    }

    pub fn decimals(_env: Env) -> u32 {
        14
    }

    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        match asset {
            Asset::Other(code) => env.storage().instance().get(&code),
            Asset::Stellar(_) => None,
        }
    }
}

// ---------------------------------------------------------------- fixtures

const NOW: u64 = 1_796_742_600;
// Real Reflector testnet values seen on 2026-12-08: 1 BRL = 0.17581475128644 USD.
const BRL_RATE: i128 = 17_581_475_128_644;
const ARS_RATE: i128 = 61_691_882_775; // 1 ARS = 0.00061691882775 USD

struct Setup<'a> {
    env: Env,
    client: TratoClient<'a>,
    oracle: MockOracleClient<'a>,
    admin: Address,
    seller: Address,
    buyer: Address,
    arbiter: Address,
}

fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(NOW);

    let oracle_id = env.register(MockOracle, ());
    let oracle = MockOracleClient::new(&env, &oracle_id);
    oracle.set_price(&symbol_short!("BRL"), &BRL_RATE, &NOW);
    oracle.set_price(&symbol_short!("ARS"), &ARS_RATE, &NOW);

    let admin = Address::generate(&env);
    let currencies = vec![&env, symbol_short!("BRL"), symbol_short!("ARS")];
    let id = env.register(Trato, (admin.clone(), oracle_id, 900u64, currencies, None::<Address>));
    let client = TratoClient::new(&env, &id);

    Setup {
        seller: Address::generate(&env),
        buyer: Address::generate(&env),
        arbiter: Address::generate(&env),
        env,
        client,
        oracle,
        admin,
    }
}

fn two_milestones(env: &Env) -> Vec<MilestoneInput> {
    vec![
        env,
        MilestoneInput {
            title: String::from_str(env, "Shipment"),
            bps: 3_000,
        },
        MilestoneInput {
            title: String::from_str(env, "Delivery"),
            bps: 7_000,
        },
    ]
}

fn create(s: &Setup, currency: Symbol, amount: i128) -> u64 {
    s.client.create_deal(
        &s.seller,
        &s.buyer,
        &s.arbiter,
        &currency,
        &amount,
        &two_milestones(&s.env),
        &String::from_str(&s.env, "INV-001 / 2 containers of olive oil"),
        &3_600,
        &None,
    )
}

fn err<T, E: core::fmt::Debug>(
    r: Result<Result<T, E>, Result<soroban_sdk::Error, soroban_sdk::InvokeError>>,
) -> soroban_sdk::Error {
    match r {
        Err(Ok(e)) => e,
        _ => panic!("expected a contract error"),
    }
}

fn contract_err(e: Error) -> soroban_sdk::Error {
    soroban_sdk::Error::from_contract_error(e as u32)
}

// ---------------------------------------------------------------- quote math

#[test]
fn quote_converts_local_currency_to_usdc() {
    let s = setup();
    // 100,000.00 BRL * 0.17581475128644 = 17,581.475128644 USD -> 7 decimals, floored
    let q = s.client.quote(&symbol_short!("BRL"), &10_000_000);
    assert_eq!(q.usdc_amount, 175_814_751_286);
    assert_eq!(q.rate, BRL_RATE);
    assert_eq!(q.rate_decimals, 14);
    assert_eq!(q.rate_timestamp, NOW);

    // 2,500,000.00 ARS * 0.00061691882775 = 1,542.297069375 USD
    let q = s.client.quote(&symbol_short!("ARS"), &250_000_000);
    assert_eq!(q.usdc_amount, 15_422_970_693);
}

#[test]
fn quote_rejects_unsupported_currency() {
    let s = setup();
    let e = err(s.client.try_quote(&symbol_short!("TRY"), &100));
    assert_eq!(e, contract_err(Error::CurrencyNotSupported));
}

#[test]
fn quote_rejects_missing_price() {
    let s = setup();
    s.client.set_currency(&symbol_short!("MXN"), &true);
    let e = err(s.client.try_quote(&symbol_short!("MXN"), &100));
    assert_eq!(e, contract_err(Error::PriceUnavailable));
}

#[test]
fn quote_rejects_stale_price() {
    let s = setup();
    s.env.ledger().set_timestamp(NOW + 901);
    let e = err(s.client.try_quote(&symbol_short!("BRL"), &10_000));
    assert_eq!(e, contract_err(Error::PriceStale));
}

#[test]
fn quote_rejects_non_positive_amount() {
    let s = setup();
    let e = err(s.client.try_quote(&symbol_short!("BRL"), &0));
    assert_eq!(e, contract_err(Error::InvalidAmount));
}

// ---------------------------------------------------------------- create

#[test]
fn create_deal_locks_rate_and_splits_milestones() {
    let s = setup();
    let id = create(&s, symbol_short!("BRL"), 10_000_001); // odd amount to force rounding
    assert_eq!(id, 1);
    assert_eq!(s.client.deal_count(), 1);

    let d = s.client.get_deal(&id);
    assert_eq!(d.status, DealStatus::Proposed);
    assert_eq!(d.rate, BRL_RATE);
    assert_eq!(d.quote_expires_at, NOW + 3_600);
    assert_eq!(d.milestones.len(), 2);

    let m0 = d.milestones.get(0).unwrap();
    let m1 = d.milestones.get(1).unwrap();
    assert_eq!(m0.invoice_amount + m1.invoice_amount, d.invoice_amount);
    assert_eq!(m0.usdc_amount + m1.usdc_amount, d.usdc_amount);
    assert_eq!(m0.invoice_amount, 3_000_000); // 30% of 10,000,001 floored
    assert_eq!(m1.invoice_amount, 7_000_001);
}

#[test]
fn rate_stays_locked_when_oracle_moves() {
    let s = setup();
    let id = create(&s, symbol_short!("BRL"), 10_000_000);
    let before = s.client.get_deal(&id).usdc_amount;

    s.oracle
        .set_price(&symbol_short!("BRL"), &(BRL_RATE / 2), &(NOW + 300));
    s.env.ledger().set_timestamp(NOW + 300);
    s.client.accept_deal(&id);

    assert_eq!(s.client.get_deal(&id).usdc_amount, before);
}

#[test]
fn create_deal_validates_milestones() {
    let s = setup();
    let bad = vec![
        &s.env,
        MilestoneInput {
            title: String::from_str(&s.env, "Only half"),
            bps: 5_000,
        },
    ];
    let e = err(s.client.try_create_deal(
        &s.seller,
        &s.buyer,
        &s.arbiter,
        &symbol_short!("BRL"),
        &10_000,
        &bad,
        &String::from_str(&s.env, "x"),
        &3_600,
        &None,
    ));
    assert_eq!(e, contract_err(Error::InvalidMilestones));

    let empty: Vec<MilestoneInput> = Vec::new(&s.env);
    let e = err(s.client.try_create_deal(
        &s.seller,
        &s.buyer,
        &s.arbiter,
        &symbol_short!("BRL"),
        &10_000,
        &empty,
        &String::from_str(&s.env, "x"),
        &3_600,
        &None,
    ));
    assert_eq!(e, contract_err(Error::InvalidMilestones));
}

#[test]
fn create_deal_validates_parties_and_ttl() {
    let s = setup();
    let e = err(s.client.try_create_deal(
        &s.seller,
        &s.seller,
        &s.arbiter,
        &symbol_short!("BRL"),
        &10_000,
        &two_milestones(&s.env),
        &String::from_str(&s.env, "x"),
        &3_600,
        &None,
    ));
    assert_eq!(e, contract_err(Error::InvalidParties));

    let e = err(s.client.try_create_deal(
        &s.seller,
        &s.buyer,
        &s.arbiter,
        &symbol_short!("BRL"),
        &10_000,
        &two_milestones(&s.env),
        &String::from_str(&s.env, "x"),
        &10,
        &None,
    ));
    assert_eq!(e, contract_err(Error::InvalidQuoteTtl));
}

// ---------------------------------------------------------------- lifecycle

#[test]
fn full_deal_lifecycle() {
    let s = setup();
    let id = create(&s, symbol_short!("ARS"), 250_000_000);

    s.client.accept_deal(&id);
    assert_eq!(s.client.get_deal(&id).status, DealStatus::Accepted);

    let escrow = Address::generate(&s.env);
    s.client.link_escrow(&id, &s.buyer, &escrow);
    let d = s.client.get_deal(&id);
    assert_eq!(d.status, DealStatus::Active);
    assert_eq!(d.escrow, Some(escrow));

    let hash = BytesN::from_array(&s.env, &[7u8; 32]);
    s.client.submit_evidence(&id, &0, &hash);
    let m0 = s.client.get_deal(&id).milestones.get(0).unwrap();
    assert_eq!(m0.evidence, Some(hash));
    assert_eq!(m0.evidence_at, NOW);

    s.client.complete_deal(&id);
    assert_eq!(s.client.get_deal(&id).status, DealStatus::Completed);
}

#[test]
fn accept_fails_after_quote_expiry_and_requote_refreshes() {
    let s = setup();
    let id = create(&s, symbol_short!("BRL"), 10_000_000);

    // requote is refused while the quote is still valid
    let e = err(s.client.try_requote(&id, &None));
    assert_eq!(e, contract_err(Error::QuoteStillValid));

    let later = NOW + 3_601;
    s.env.ledger().set_timestamp(later);
    let e = err(s.client.try_accept_deal(&id));
    assert_eq!(e, contract_err(Error::QuoteExpired));

    let new_rate = BRL_RATE + BRL_RATE / 10;
    s.oracle.set_price(&symbol_short!("BRL"), &new_rate, &later);
    let d = s.client.requote(&id, &None);
    assert_eq!(d.rate, new_rate);
    assert_eq!(d.quote_expires_at, later + 3_600);

    s.client.accept_deal(&id);
    assert_eq!(s.client.get_deal(&id).status, DealStatus::Accepted);
}

#[test]
fn status_guards() {
    let s = setup();
    let id = create(&s, symbol_short!("BRL"), 10_000_000);
    let escrow = Address::generate(&s.env);

    // cannot link escrow or add evidence before acceptance
    let e = err(s.client.try_link_escrow(&id, &s.seller, &escrow));
    assert_eq!(e, contract_err(Error::InvalidStatus));
    let e = err(s.client.try_submit_evidence(
        &id,
        &0,
        &BytesN::from_array(&s.env, &[1u8; 32]),
    ));
    assert_eq!(e, contract_err(Error::InvalidStatus));

    // outsiders cannot link or cancel
    s.client.accept_deal(&id);
    let outsider = Address::generate(&s.env);
    let e = err(s.client.try_link_escrow(&id, &outsider, &escrow));
    assert_eq!(e, contract_err(Error::NotAParty));
    let e = err(s.client.try_cancel_deal(&id, &outsider));
    assert_eq!(e, contract_err(Error::NotAParty));

    // cannot cancel once the escrow is linked
    s.client.link_escrow(&id, &s.seller, &escrow);
    let e = err(s.client.try_cancel_deal(&id, &s.buyer));
    assert_eq!(e, contract_err(Error::InvalidStatus));

    // unknown milestone
    let e = err(s.client.try_submit_evidence(
        &id,
        &5,
        &BytesN::from_array(&s.env, &[1u8; 32]),
    ));
    assert_eq!(e, contract_err(Error::MilestoneNotFound));
}

#[test]
fn cancel_before_escrow() {
    let s = setup();
    let id = create(&s, symbol_short!("BRL"), 10_000_000);
    s.client.cancel_deal(&id, &s.buyer);
    assert_eq!(s.client.get_deal(&id).status, DealStatus::Cancelled);
    let e = err(s.client.try_accept_deal(&id));
    assert_eq!(e, contract_err(Error::InvalidStatus));
}

#[test]
fn unknown_deal() {
    let s = setup();
    let e = err(s.client.try_get_deal(&42));
    assert_eq!(e, contract_err(Error::DealNotFound));
}

// ---------------------------------------------------------------- auth

#[test]
fn create_requires_seller_auth_and_accept_requires_buyer_auth() {
    let s = setup();
    let id = create(&s, symbol_short!("BRL"), 10_000_000);
    assert_eq!(s.env.auths()[0].0, s.seller);

    s.client.accept_deal(&id);
    assert_eq!(s.env.auths()[0].0, s.buyer);
}

#[test]
fn admin_manages_currencies() {
    let s = setup();
    assert!(s.client.is_supported(&symbol_short!("BRL")));
    s.client.set_currency(&symbol_short!("BRL"), &false);
    assert_eq!(s.env.auths()[0].0, s.admin);
    assert!(!s.client.is_supported(&symbol_short!("BRL")));
}

// ---------------------------------------------------------------- price guard

mod guarded {
    use super::*;
    use price_guard::testutils::{pyth_payload, MockChainlink, MockChainlinkClient, MockRedStone, MockRedStoneClient, MockVerifier};

    const USD_BRL: u32 = 1_506;
    // 5.68781 BRL per USD, the inverse of BRL_RATE to 5 decimals (Pyth's FX precision).
    const USD_BRL_MANTISSA: i64 = 568_781;

    struct Guarded<'a> {
        s: Setup<'a>,
        guard: price_guard::PriceGuardClient<'a>,
        redstone: MockRedStoneClient<'a>,
    }

    fn setup_guarded<'a>() -> Guarded<'a> {
        let s = setup();
        let env = &s.env;
        let chainlink = MockChainlinkClient::new(env, &env.register(MockChainlink, ()));
        let redstone = MockRedStoneClient::new(env, &env.register(MockRedStone, ()));
        chainlink.set(&Some(99_980_339_000_000), &(NOW - 3_600));
        redstone.set(&Some(99_984_383), &(NOW - 3_600));

        let sources = price_guard::Sources {
            fx_oracle: s.client.oracle(),
            pyth_verifier: env.register(MockVerifier, ()),
            chainlink: chainlink.address.clone(),
            chainlink_feed: BytesN::from_array(env, &[1; 32]),
            redstone: redstone.address.clone(),
            redstone_feed: String::from_str(env, "USDC"),
        };
        let params = price_guard::Params {
            max_fx_age: 1_800,
            max_pyth_age: 60,
            peg_band_bps: 100,
            max_peg_age: 86_400,
            min_peg_sources: 1,
        };
        let guard_id = env.register(price_guard::PriceGuard, (s.admin.clone(), sources, params));
        let guard = price_guard::PriceGuardClient::new(env, &guard_id);
        guard.set_guard(
            &symbol_short!("BRL"),
            &Some(price_guard::CurrencyGuard {
                pyth_feed: Some(USD_BRL),
                pyth_inverted: true,
                max_deviation_bps: 150,
            }),
        );
        guard.set_guard(
            &symbol_short!("ARS"),
            &Some(price_guard::CurrencyGuard {
                pyth_feed: None,
                pyth_inverted: false,
                max_deviation_bps: 150,
            }),
        );
        s.client.set_price_guard(&Some(guard_id));
        Guarded { s, guard, redstone }
    }

    fn brl_update(env: &Env, mantissa: i64, signed_at: u64) -> Option<Bytes> {
        Some(pyth_payload(env, signed_at, USD_BRL, mantissa, -5, 0))
    }

    fn try_create(
        s: &Setup,
        currency: Symbol,
        update: Option<Bytes>,
    ) -> Result<Result<u64, soroban_sdk::Error>, Result<soroban_sdk::Error, soroban_sdk::InvokeError>> {
        s.client.try_create_deal(
            &s.seller,
            &s.buyer,
            &s.arbiter,
            &currency,
            &100_000_000, // 1,000,000.00 BRL
            &two_milestones(&s.env),
            &String::from_str(&s.env, "INV-002"),
            &3_600,
            &update,
        )
    }

    #[test]
    fn locks_a_cross_checked_rate_and_stores_the_findings() {
        let g = setup_guarded();
        let s = &g.s;
        let id = try_create(s, symbol_short!("BRL"), brl_update(&s.env, USD_BRL_MANTISSA, NOW - 5)).unwrap().unwrap();
        let d = s.client.get_deal(&id);
        assert_eq!(d.rate, BRL_RATE);
        let RateCheck::Guarded(c) = d.rate_check else { panic!("expected a guarded rate") };
        assert_eq!(c.pyth_price, Some(17_581_459_296_284));
        assert_eq!(c.deviation_bps, Some(1));
        assert_eq!(c.market_open, Some(true));
        assert_eq!(c.peg_offset_bps, 2);
        assert_eq!(c.peg_sources, 2);
    }

    #[test]
    fn single_source_currencies_are_marked_as_such() {
        let g = setup_guarded();
        let s = &g.s;
        let id = try_create(s, symbol_short!("ARS"), None).unwrap().unwrap();
        let RateCheck::Guarded(c) = s.client.get_deal(&id).rate_check else { panic!() };
        assert_eq!(c.pyth_price, None);
        assert_eq!(c.deviation_bps, None);
    }

    #[test]
    fn guard_failures_surface_as_trato_errors() {
        let g = setup_guarded();
        let s = &g.s;
        let brl = symbol_short!("BRL");
        assert_eq!(err(try_create(s, brl.clone(), None)), contract_err(Error::PythUpdateRequired));
        // Pyth 3.7% away from Reflector.
        assert_eq!(err(try_create(s, brl.clone(), brl_update(&s.env, 590_000, NOW - 5))), contract_err(Error::PriceDeviation));
        assert_eq!(err(try_create(s, brl.clone(), brl_update(&s.env, USD_BRL_MANTISSA, NOW - 120))), contract_err(Error::PythUpdateStale));
        let mut forged = pyth_payload(&s.env, NOW - 5, USD_BRL, USD_BRL_MANTISSA, -5, 0);
        forged.set(0, 0xFF);
        assert_eq!(err(try_create(s, brl.clone(), Some(forged))), contract_err(Error::PythUpdateInvalid));

        g.redstone.set(&Some(97_000_000), &(NOW - 60)); // USDC at $0.97
        assert_eq!(err(try_create(s, brl, brl_update(&s.env, USD_BRL_MANTISSA, NOW - 5))), contract_err(Error::UsdcDepegged));
        assert_eq!(s.client.deal_count(), 0);
    }

    #[test]
    fn currencies_without_a_guard_rule_cannot_be_locked() {
        let g = setup_guarded();
        g.guard.set_guard(&symbol_short!("ARS"), &None);
        assert_eq!(err(try_create(&g.s, symbol_short!("ARS"), None)), contract_err(Error::CurrencyNotGuarded));
    }

    #[test]
    fn requote_runs_the_guard_again() {
        let g = setup_guarded();
        let s = &g.s;
        let id = try_create(s, symbol_short!("BRL"), brl_update(&s.env, USD_BRL_MANTISSA, NOW - 5)).unwrap().unwrap();

        let later = NOW + 3_601;
        s.env.ledger().set_timestamp(later);
        s.oracle.set_price(&symbol_short!("BRL"), &17_600_000_000_000, &later);
        assert_eq!(err(s.client.try_requote(&id, &None)), contract_err(Error::PythUpdateRequired));

        let d = s.client.requote(&id, &brl_update(&s.env, 568_180, later - 2));
        assert_eq!(d.rate, 17_600_000_000_000);
        assert_eq!(d.rate_check.deviation_bps(), Some(1));
    }

    #[test]
    fn guard_must_read_the_same_oracle() {
        let g = setup_guarded();
        let s = &g.s;
        let other_oracle = s.env.register(MockOracle, ());
        assert_eq!(err(s.client.try_set_oracle(&other_oracle, &900)), contract_err(Error::PriceGuardUnavailable));

        // Removing the guard brings back unchecked locks.
        s.client.set_price_guard(&None);
        assert_eq!(s.client.price_guard(), None);
        let id = try_create(s, symbol_short!("BRL"), None).unwrap().unwrap();
        assert_eq!(s.client.get_deal(&id).rate_check, RateCheck::Unchecked);

        // A guard wired to another oracle is refused.
        s.client.set_oracle(&other_oracle, &900);
        assert_eq!(err(s.client.try_set_price_guard(&Some(g.guard.address.clone()))), contract_err(Error::PriceGuardUnavailable));
    }
}
