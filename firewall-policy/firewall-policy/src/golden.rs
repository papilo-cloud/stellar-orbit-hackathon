//! Exports the REAL XDR encodings the dashboard has to produce and consume, so
//! the JS tests check against bytes the contract actually uses instead of my
//! reading of the docs:
//!   * the arguments for a dry-run `enforce` probe and for the admin calls,
//!   * the `get_data` return value,
//!   * the `firewall_decision` event (topics + data).
//!
//! Regenerate with:
//!   GOLDEN_OUT=../agent-firewall-dashboard/src/lib/__golden__/policy-golden.json:../demo-agent/test/__golden__/policy-golden.json \
//!     cargo test export_golden_vectors   # ':'-separated list of output paths
//! Without GOLDEN_OUT it only checks that the vectors can be produced.

extern crate std;

use crate::{firewall, FirewallParams, FirewallPolicy, FirewallPolicyClient};
use soroban_sdk::{
    auth::{Context, ContractContext},
    symbol_short,
    testutils::Events,
    xdr::{Limits, ScVal, WriteXdr},
    Address, Env, IntoVal, TryFromVal, Val, Vec,
};
use std::{string::String, vec::Vec as StdVec};
use stellar_accounts::smart_account::{ContextRule, ContextRuleType, Signer};

// Fixed, valid strkeys — the same ones the JS tests use.
pub const ACCOUNT: &str = "CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526";
pub const TOKEN: &str = "CABAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAFNSZ";
pub const MERCHANT: &str = "GDWUSKGGFDI4FRXK5EBTRECZSVQSSWJHHJOGH6JWG3AUMFFMQ435DIAG";
pub const SIGNER: &str = "GDFJHLAXAUMHA4OWPOB4P7YO72AQR2HMIUYFOXLXE2DZGM633K7HZDQP";
pub const ATTACKER: &str = "GBXHUHG5FGYLPD6RHL2MKWMP572O6KUXCZXDZJXS4T57ZTMAKBN7DWXN";
// The testnet Ed25519 verifier listed in the kit's demo/.env.example. Used as a
// fixed address here; the Rust fixture test registers a real verifier at it.
pub const VERIFIER: &str = "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4";
pub const POLICY: &str = "CADAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMSST";

/// Shared with the JS agent's fixture generator (demo-agent/scripts/make-fixture.mjs).
pub const FIXTURE_NONCE: i64 = 12_345;
pub const FIXTURE_AMOUNT: i128 = 250;
pub const FIXTURE_AGENT_SEED: [u8; 32] = [7u8; 32];

fn b64(e: &Env, v: impl IntoVal<Env, Val>) -> String {
    let val: Val = v.into_val(e);
    ScVal::try_from_val(e, &val)
        .unwrap()
        .to_xdr_base64(Limits::none())
        .unwrap()
}

fn addr(e: &Env, s: &str) -> Address {
    Address::from_str(e, s)
}

fn rule(e: &Env) -> ContextRule {
    ContextRule {
        id: 1,
        context_type: ContextRuleType::CallContract(addr(e, TOKEN)),
        name: soroban_sdk::String::from_str(e, "agent"),
        signers: Vec::new(e),
        signer_ids: Vec::new(e),
        policies: Vec::new(e),
        policy_ids: Vec::new(e),
        valid_until: None,
    }
}

fn transfer_ctx(e: &Env, to: &str, amount: i128) -> Context {
    let mut args = Vec::new(e);
    args.push_back(addr(e, ACCOUNT).into_val(e));
    args.push_back(addr(e, to).into_val(e));
    args.push_back(amount.into_val(e));
    Context::Contract(ContractContext {
        contract: addr(e, TOKEN),
        fn_name: symbol_short!("transfer"),
        args,
    })
}

fn signers(e: &Env) -> Vec<Signer> {
    let mut s = Vec::new(e);
    s.push_back(Signer::Delegated(addr(e, SIGNER)));
    s
}

#[test]
fn export_golden_vectors() {
    let e = Env::default();
    e.mock_all_auths();
    e.cost_estimate().budget().reset_unlimited();

    // --- every error code the contract can return ---------------------------
    // Found by probing, so a newly added variant is exported automatically.
    let error_codes: StdVec<u32> = (4000u32..4300)
        .filter(|c| {
            crate::FirewallError::try_from(soroban_sdk::Error::from_contract_error(*c)).is_ok()
        })
        .collect();
    assert!(error_codes.len() >= 11, "expected the 11 known codes, got {:?}", error_codes);

    // --- argument encodings -------------------------------------------------
    let ctx_250 = b64(&e, transfer_ctx(&e, MERCHANT, 250));
    let signers_b64 = b64(&e, signers(&e));
    let rule_b64 = b64(&e, rule(&e));
    let account_b64 = b64(&e, addr(&e, ACCOUNT));
    let mut allow = Vec::new(&e);
    allow.push_back(addr(&e, MERCHANT));
    allow.push_back(addr(&e, ATTACKER));
    let allow_b64 = b64(&e, allow);

    // --- the unsigned auth entry the agent is asked to sign ------------------
    let unsigned_entry = {
        use crate::integration::{contract_fn, entry, to_scval};
        let root = contract_fn(
            &addr(&e, TOKEN),
            "transfer",
            std::vec![
                to_scval(&e, addr(&e, ACCOUNT)),
                to_scval(&e, addr(&e, MERCHANT)),
                to_scval(&e, FIXTURE_AMOUNT),
            ],
        );
        entry(&addr(&e, ACCOUNT), FIXTURE_NONCE, ScVal::Void, root)
            .to_xdr_base64(Limits::none())
            .unwrap()
    };

    // --- a real allowed payment: event + state ------------------------------
    let policy = e.register(FirewallPolicy, ());
    let mut allow_list = Vec::new(&e);
    allow_list.push_back(addr(&e, MERCHANT));
    let params = FirewallParams {
        allow_list,
        spending_limit: 1_000,
        spend_window_ledgers: 100,
        max_calls_per_window: 3,
        rate_window_ledgers: 20,
    };
    let params_b64 = b64(&e, params.clone());
    let r = rule(&e);
    let acct = addr(&e, ACCOUNT);
    e.as_contract(&policy, || firewall::install(&e, &params, &r, &acct));
    let ctx = transfer_ctx(&e, MERCHANT, 250);
    let s = signers(&e);
    e.as_contract(&policy, || firewall::enforce(&e, &ctx, &s, &r, &acct));

    // Events belong to the most recent top-level invocation, so read them
    // BEFORE making any further call (get_data below would reset them).
    // let all = e.events().all();
    // let evs = all.events();
    // assert_eq!(evs.len(), 1);
    // let ContractEventBody::V0(body) = &evs[0].body;
    // let topics: StdVec<String> = body
    //     .topics
    //     .iter()
    //     .map(|t| t.to_xdr_base64(Limits::none()).unwrap())
    //     .collect();
    // let event_data = body.data.to_xdr_base64(Limits::none()).unwrap();
        // The policy emits no events (x402 facilitators reject non-transfer ones).
    // Read BEFORE the get_data call below, which would reset the event buffer.
    assert_eq!(e.events().all().events().len(), 0);

    let data_b64 = b64(&e, FirewallPolicyClient::new(&e, &policy).get_data(&1, &acct));

    assert!(!ctx_250.is_empty() && !data_b64.is_empty());

    if let Ok(path) = std::env::var("GOLDEN_OUT") {
        // let quoted = |v: &StdVec<String>| {
        //     let items: StdVec<String> = v.iter().map(|x| std::format!("\"{}\"", x)).collect();
        //     std::format!("[{}]", items.join(", "))
        // };
        let json = std::format!(
            "{{\n  \"addresses\": {{\"account\":\"{}\",\"token\":\"{}\",\"merchant\":\"{}\",\"signer\":\"{}\",\"attacker\":\"{}\",\"policy\":\"{}\",\"verifier\":\"{}\"}},\n  \"transfer250Context\": \"{}\",\n  \"signers\": \"{}\",\n  \"rule\": \"{}\",\n  \"account\": \"{}\",\n  \"allowListMerchantAttacker\": \"{}\",\n  \"getDataAfter250Payment\": \"{}\",\n  \"firewallParams\": \"{}\",\n  \"maxHistoryEntries\": {},\n  \"errorCodes\": [{}],\n  \"unsignedTransferEntry\": \"{}\",\n  \"fixture\": {{\"nonce\": {}, \"amount\": \"{}\", \"agentSeedHex\": \"{}\", \"expiration\": {}}}\n}}\n",
            ACCOUNT, TOKEN, MERCHANT, SIGNER, ATTACKER, POLICY, VERIFIER,
            ctx_250, signers_b64, rule_b64, account_b64, allow_b64, data_b64, params_b64, crate::storage::MAX_HISTORY_ENTRIES,
            error_codes.iter().map(|c| std::format!("{}", c)).collect::<StdVec<_>>().join(", "),
            unsigned_entry, FIXTURE_NONCE, FIXTURE_AMOUNT,
            FIXTURE_AGENT_SEED.iter().map(|b| std::format!("{:02x}", b)).collect::<StdVec<_>>().join(""),
            crate::integration::EXPIRATION,
        );
        for p in path.split(':') {
            std::fs::create_dir_all(std::path::Path::new(p).parent().unwrap()).unwrap();
            std::fs::write(p, &json).unwrap();
        }
    }
}
