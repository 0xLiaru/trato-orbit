//! Stand-ins for Pyth's verifier, Chainlink and RedStone, for tests of this contract and
//! of contracts that call it (enable the `testutils` feature).

use crate::{ChainlinkRound, RedStonePrice, DECIMALS};
use soroban_sdk::{contract, contracterror, contractimpl, symbol_short, Bytes, BytesN, Env, String, I256, U256};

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

/// Builds a Pyth Pro payload (the bytes the verifier returns) with one feed carrying a
/// price, an exponent and a market session (0 = regular, 4 = closed).
pub fn pyth_payload(env: &Env, signed_at: u64, feed_id: u32, mantissa: i64, exponent: i16, session: u16) -> Bytes {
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
