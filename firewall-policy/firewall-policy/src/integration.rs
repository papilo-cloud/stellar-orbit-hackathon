//! Integration tests against OpenZeppelin's REAL smart-account machinery
//! (`do_check_auth`, `add_context_rule`, `execute`), not just my policy in
//! isolation. A mock SEP-41 token is the payment target, and every payment is
//! authorized through signed auth entries so the host invokes the account's
//! real `__check_auth`, which calls the policy's `enforce`.
//!
//! The AGENT is an External Ed25519 signer, checked by a real verifier contract
//! against a real signature over the real auth digest. That is the only kind of
//! agent that works with x402: a Delegated (G-address) signer needs its own
//! nested auth entry, which the x402 client rejects ("unexpected signer(s)
//! required") and which a facilitator that rebuilds the transaction can't carry.
//! The ADMIN is a Delegated stand-in contract that always approves.

extern crate std;

use crate::{FirewallParams, FirewallPolicy, FirewallPolicyClient};
use core::cell::Cell;
use ed25519_dalek::{Signer as DalekSigner, SigningKey};
use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractimpl,
    crypto::Hash,
    map,
    testutils::{Address as _, Events, Ledger as _},
    vec,
    xdr::{
        Hash as XdrHash, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs,
        Limits, ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials, VecM, WriteXdr,
    },
    Address, Bytes, BytesN, Env, IntoVal, Map, String, Symbol, TryFromVal, Val, Vec,
};
use stellar_accounts::{
    smart_account::{
        add_context_rule, do_check_auth, AuthDigestPreimage, AuthPayload, ContextRule,
        ContextRuleType, ExecutionEntryPoint, Signer, SmartAccount, SmartAccountError,
    },
    verifiers::{ed25519, Verifier},
};

pub(crate) const EXPIRATION: u32 = 100_000;

// ------------------------------------------------------------ test contracts

#[contract]
struct TestAccount;

#[contractimpl]
impl CustomAccountInterface for TestAccount {
    type Error = SmartAccountError;
    type Signature = AuthPayload;
    fn __check_auth(
        e: Env,
        signature_payload: Hash<32>,
        signatures: AuthPayload,
        auth_contexts: Vec<Context>,
    ) -> Result<(), Self::Error> {
        do_check_auth(&e, &signature_payload, &signatures, &auth_contexts)
    }
}

#[contractimpl(contracttrait)]
impl SmartAccount for TestAccount {}

#[contractimpl(contracttrait)]
impl ExecutionEntryPoint for TestAccount {}

/// Always approves. Stands in for the agent's / admin's key.
#[contract]
struct ApprovingSigner;

#[contractimpl]
impl CustomAccountInterface for ApprovingSigner {
    type Error = SmartAccountError;
    type Signature = Val;
    fn __check_auth(
        _e: Env,
        _p: Hash<32>,
        _s: Val,
        _c: Vec<Context>,
    ) -> Result<(), Self::Error> {
        Ok(())
    }
}

/// Real Ed25519 verifier, built from OZ's own `ed25519::verify` — the same
/// logic as the verifier deployed on testnet.
#[contract]
struct Ed25519VerifierContract;

#[contractimpl]
impl Verifier for Ed25519VerifierContract {
    type KeyData = BytesN<32>;
    type SigData = BytesN<64>;
    fn verify(e: &Env, hash: Bytes, key_data: BytesN<32>, sig_data: BytesN<64>) -> bool {
        ed25519::verify(e, &hash, &key_data, &sig_data)
    }
    fn canonicalize_key(e: &Env, key_data: BytesN<32>) -> Bytes {
        ed25519::canonicalize_key(e, &key_data)
    }
    fn batch_canonicalize_key(e: &Env, key_data: Vec<BytesN<32>>) -> Vec<Bytes> {
        ed25519::batch_canonicalize_key(e, &key_data)
    }
}

/// Minimal SEP-41-shaped token: transfer(from, to, amount) requires `from`'s
/// auth and records balances so tests can prove funds did or didn't move.
#[contract]
struct MockToken;

#[contractimpl]
impl MockToken {
    pub fn transfer(e: &Env, from: Address, to: Address, amount: i128) {
        from.require_auth();
        let cur: i128 = e.storage().instance().get(&to).unwrap_or(0);
        e.storage().instance().set(&to, &(cur + amount));
    }
    pub fn balance(e: &Env, who: Address) -> i128 {
        e.storage().instance().get(&who).unwrap_or(0)
    }
}

// ------------------------------------------------------------ auth plumbing
// (same construction OZ uses in its own auth-entry tests)

pub(crate) fn to_scval<T: IntoVal<Env, Val>>(e: &Env, v: T) -> ScVal {
    ScVal::try_from_val(e, &v.into_val(e)).unwrap()
}

pub(crate) fn contract_fn(contract: &Address, name: &str, args: std::vec::Vec<ScVal>) -> SorobanAuthorizedInvocation {
    SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: contract.into(),
            function_name: name.try_into().unwrap(),
            args: args.try_into().unwrap(),
        }),
        sub_invocations: VecM::default(),
    }
}

fn signature_payload(e: &Env, nonce: i64, inv: &SorobanAuthorizedInvocation) -> BytesN<32> {
    let pre = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
        network_id: XdrHash(soroban_sdk::testutils::Ledger::get(&e.ledger()).network_id),
        nonce,
        signature_expiration_ledger: EXPIRATION,
        invocation: inv.clone(),
    });
    e.crypto()
        .sha256(&Bytes::from_slice(e, &pre.to_xdr(Limits::none()).unwrap()))
        .to_bytes()
}

pub(crate) fn entry(addr: &Address, nonce: i64, sig: ScVal, root: SorobanAuthorizedInvocation) -> SorobanAuthorizationEntry {
    SorobanAuthorizationEntry {
        credentials: SorobanCredentials::Address(SorobanAddressCredentials {
            address: addr.into(),
            nonce,
            signature_expiration_ledger: EXPIRATION,
            signature: sig,
        }),
        root_invocation: root,
    }
}

// ----------------------------------------------------------------- the world

struct World {
    e: Env,
    account: Address,
    token: Address,
    policy: Address,
    verifier: Address,
    agent_key: SigningKey,
    admin: Address,
    merchant: Address,
    agent_rule: u32,
    admin_rule: u32,
    nonce: Cell<i64>,
}

fn agent_signer(e: &Env, verifier: &Address, key: &SigningKey) -> Signer {
    Signer::External(verifier.clone(), Bytes::from_array(e, key.verifying_key().as_bytes()))
}

/// Who signs an authorization.
enum Who<'a> {
    /// Delegated stand-in contract that always approves.
    Delegated(&'a Address),
    /// Ed25519 key checked by the real verifier contract.
    Key(&'a SigningKey),
}

fn params(e: &Env, allowed: &[&Address]) -> FirewallParams {
    let mut allow_list = Vec::new(e);
    for a in allowed {
        allow_list.push_back((*a).clone());
    }
    FirewallParams {
        allow_list,
        spending_limit: 1_000,
        spend_window_ledgers: 100,
        max_calls_per_window: 3,
        rate_window_ledgers: 20,
    }
}

fn world() -> World {
    let e = Env::default(); // NOTE: no mock_all_auths — real check_auth must run
    e.cost_estimate().budget().reset_unlimited();

    let account = e.register(TestAccount, ());
    let token = e.register(MockToken, ());
    let policy = e.register(FirewallPolicy, ());
    let verifier = e.register(Ed25519VerifierContract, ());
    let agent_key = SigningKey::from_bytes(&[7u8; 32]);
    let admin = e.register(ApprovingSigner, ());
    let merchant = Address::generate(&e);

    let (agent_rule, admin_rule) = e.as_contract(&account, || {
        // Agent: may only call the token, and only through the firewall policy.
        let a = add_context_rule(
            &e,
            &ContextRuleType::CallContract(token.clone()),
            &String::from_str(&e, "agent"),
            None,
            &vec![&e, agent_signer(&e, &verifier, &agent_key)],
            &map![&e, (policy.clone(), params(&e, &[&merchant]).into_val(&e))],
        );
        // Admin: Default rule (any call), no policy.
        let d = add_context_rule(
            &e,
            &ContextRuleType::Default,
            &String::from_str(&e, "admin"),
            None,
            &vec![&e, Signer::Delegated(admin.clone())],
            &Map::new(&e),
        );
        (a.id, d.id)
    });

    World { e, account, token, policy, verifier, agent_key, admin, merchant, agent_rule, admin_rule, nonce: Cell::new(10) }
}

impl World {
    /// Signs `root` as `signer` under `rule_id` and installs the entries for the next call.
    fn authorize(&self, root: SorobanAuthorizedInvocation, rule_id: u32, who: Who) {
        let e = &self.e;
        let n = self.nonce.get();
        self.nonce.set(n + 2);

        let preimage = AuthDigestPreimage {
            account: self.account.clone(),
            signature_payload: signature_payload(e, n, &root),
            context_rule_ids: vec![e, rule_id],
        };

        match who {
            Who::Delegated(delegate) => {
                let payload = AuthPayload {
                    signers: map![e, (Signer::Delegated(delegate.clone()), Bytes::new(e))],
                    context_rule_ids: vec![e, rule_id],
                };
                let account_entry = entry(&self.account, n, to_scval(e, payload), root);
                // A delegated signer needs its OWN nested entry.
                let delegate_entry = entry(
                    delegate,
                    n + 1,
                    ScVal::Void,
                    contract_fn(&self.account, "__check_auth", std::vec![to_scval(e, preimage)]),
                );
                e.set_auths(&[account_entry, delegate_entry]);
            }
            Who::Key(key) => {
                // An External Ed25519 signer signs the auth digest and carries
                // the signature inside the account's entry: ONE entry, nothing
                // nested — which is why this is the shape x402 can carry.
                let digest = preimage.digest(e);
                let sig = key.sign(&digest.to_array()).to_bytes();
                let payload = AuthPayload {
                    signers: map![e, (agent_signer(e, &self.verifier, key), Bytes::from_array(e, &sig))],
                    context_rule_ids: vec![e, rule_id],
                };
                e.set_auths(&[entry(&self.account, n, to_scval(e, payload), root)]);
            }
        }
    }

    fn token_client(&self) -> MockTokenClient<'_> {
        MockTokenClient::new(&self.e, &self.token)
    }
    fn policy_client(&self) -> FirewallPolicyClient<'_> {
        FirewallPolicyClient::new(&self.e, &self.policy)
    }

    /// The agent tries to pay `to` `amount` through the account.
    fn pay(&self, to: &Address, amount: i128) -> bool {
        let root = contract_fn(
            &self.token,
            "transfer",
            std::vec![to_scval(&self.e, self.account.clone()), to_scval(&self.e, to.clone()), to_scval(&self.e, amount)],
        );
        self.authorize(root, self.agent_rule, Who::Key(&self.agent_key));
        self.token_client().try_transfer(&self.account, to, &amount).is_ok()
    }

    /// `account.execute(policy, fn, args)`, authorized under `rule_id` by `who`.
    fn execute_on_policy(&self, f: &str, args: Vec<Val>, rule_id: u32, who: Who) -> bool {
        let e = &self.e;
        let root = contract_fn(
            &self.account,
            "execute",
            std::vec![
                to_scval(e, self.policy.clone()),
                to_scval(e, Symbol::new(e, f)),
                to_scval(e, args.clone()),
            ],
        );
        self.authorize(root, rule_id, who);
        TestAccountClient::new(e, &self.account)
            .try_execute(&self.policy, &Symbol::new(e, f), &args)
            .is_ok()
    }

    fn rule(&self, id: u32) -> ContextRule {
        TestAccountClient::new(&self.e, &self.account).get_context_rule(&id)
    }
}

// ------------------------------------------------------------------- tests

#[test]
fn policy_installs_through_the_real_add_context_rule() {
    let w = world();
    let data = w.policy_client().get_data(&w.agent_rule, &w.account);
    assert_eq!(data.params, params(&w.e, &[&w.merchant]));
    assert!(w.rule(w.agent_rule).policies.contains(&w.policy));
}

#[test]
fn allowed_payment_moves_funds_and_is_recorded() {
    let w = world();
    assert!(w.pay(&w.merchant, 250));
    // Read events BEFORE any further call: they belong to the latest top-level
    // invocation, and balance() below is a new one.
    // let emitted = w.e.events().all().events().len();
    // assert_eq!(emitted, 1, "one firewall_decision event, emitted from inside __check_auth");
    let emitted = w.e.events().all().events().len();
    assert_eq!(emitted, 0, "the policy must emit no events: x402 facilitators reject non-transfer events");
    assert_eq!(w.token_client().balance(&w.merchant), 250);

    let d = w.policy_client().get_data(&w.agent_rule, &w.account);
    assert_eq!(d.spend_history.len(), 1);
    assert_eq!(d.spend_history.get(0).unwrap().amount, 250);
}

#[test]
fn unlisted_destination_is_blocked_and_no_funds_move() {
    let w = world();
    let attacker = Address::generate(&w.e);
    assert!(!w.pay(&attacker, 1));
    assert_eq!(w.token_client().balance(&attacker), 0);
    assert_eq!(w.policy_client().get_data(&w.agent_rule, &w.account).call_history.len(), 0);
}

#[test]
fn over_limit_is_blocked_after_a_partial_spend() {
    let w = world();
    assert!(w.pay(&w.merchant, 600));
    assert!(!w.pay(&w.merchant, 401));
    assert_eq!(w.token_client().balance(&w.merchant), 600);
    assert!(w.pay(&w.merchant, 400), "exactly at the limit is allowed");
}

#[test]
fn rate_spike_is_blocked_even_far_under_the_spend_limit() {
    let w = world();
    for _ in 0..3 {
        assert!(w.pay(&w.merchant, 1));
    }
    assert!(!w.pay(&w.merchant, 1));
    assert_eq!(w.token_client().balance(&w.merchant), 3);
}

#[test]
fn admin_can_tighten_the_policy_through_execute() {
    let w = world();
    let args: Vec<Val> = vec![&w.e, 100_i128.into_val(&w.e), 100_u32.into_val(&w.e), w.rule(w.agent_rule).into_val(&w.e), w.account.clone().into_val(&w.e)];
    assert!(w.execute_on_policy("set_spending_limit", args, w.admin_rule, Who::Delegated(&w.admin)));

    assert_eq!(w.policy_client().get_data(&w.agent_rule, &w.account).params.spending_limit, 100);
    assert!(!w.pay(&w.merchant, 101), "new, lower limit is enforced");
    assert!(w.pay(&w.merchant, 100));
}

#[test]
fn agent_cannot_loosen_its_own_policy() {
    // The agent's rule is CallContract(token). An `execute` on the account is
    // a call to the ACCOUNT, so that rule doesn't cover it — the agent can
    // spend within its limits but cannot raise them.
    let w = world();
    let args: Vec<Val> = vec![&w.e, i128::MAX.into_val(&w.e), 100_u32.into_val(&w.e), w.rule(w.agent_rule).into_val(&w.e), w.account.clone().into_val(&w.e)];
    assert!(!w.execute_on_policy("set_spending_limit", args, w.agent_rule, Who::Key(&w.agent_key)));
    assert_eq!(w.policy_client().get_data(&w.agent_rule, &w.account).params.spending_limit, 1_000);
}

#[test]
fn nobody_can_call_the_policys_admin_functions_directly() {
    // set_* require the smart account's authorization; a direct call with no
    // authorization for the account must fail.
    let w = world();
    let stranger_call = w.policy_client().try_set_spending_limit(&i128::MAX, &100, &w.rule(w.agent_rule), &w.account);
    assert!(stranger_call.is_err());
    assert_eq!(w.policy_client().get_data(&w.agent_rule, &w.account).params.spending_limit, 1_000);
}

#[test]
fn denial_reaches_the_caller_as_a_generic_auth_error_with_the_policy_code_only_in_diagnostics() {
    // Documents what a denied payment looks like in the REAL flow: the caller
    // only sees Error(Context, InvalidAction); the policy's own code (#4101) is
    // recoverable from diagnostic events. Anything that parses denials (the
    // dashboard's policyErrors.js) must handle both.
    let w = world();
    let attacker = Address::generate(&w.e);
    let root = contract_fn(
        &w.token,
        "transfer",
        std::vec![to_scval(&w.e, w.account.clone()), to_scval(&w.e, attacker.clone()), to_scval(&w.e, 1_i128)],
    );
    w.authorize(root, w.agent_rule, Who::Key(&w.agent_key));
    let res = w.token_client().try_transfer(&w.account, &attacker, &1);

    let seen = std::format!("{:?}", res);
    assert!(seen.contains("Context, InvalidAction"), "caller sees: {seen}");
    assert!(!seen.contains("4101"), "the reason is NOT in the caller-visible error");

    let diag = std::format!("{:?}", w.e.host().get_diagnostic_events());
    assert!(diag.contains("4101"), "the policy's NotAllowed code is in the diagnostics");
}

#[test]
fn payment_signed_by_a_key_the_rule_does_not_know_is_rejected() {
    // Having a valid-looking Ed25519 signature is not enough: the signer must
    // be registered on the agent's rule.
    let w = world();
    let stranger = SigningKey::from_bytes(&[9u8; 32]);
    let root = contract_fn(
        &w.token,
        "transfer",
        std::vec![to_scval(&w.e, w.account.clone()), to_scval(&w.e, w.merchant.clone()), to_scval(&w.e, 10_i128)],
    );
    w.authorize(root, w.agent_rule, Who::Key(&stranger));
    assert!(w.token_client().try_transfer(&w.account, &w.merchant, &10).is_err());
    assert_eq!(w.token_client().balance(&w.merchant), 0);
}

// ---------------------------------------------------------------------------
// Cross-implementation check: an auth entry signed by the JS agent's signer
// (demo-agent/src/signer.js, i.e. smart-account-kit) must pass the REAL OZ
// __check_auth and my policy. Regenerate the fixture with `npm run make-fixture`
// in demo-agent after changing anything that affects it.
// ---------------------------------------------------------------------------

use crate::golden::{ACCOUNT, FIXTURE_AGENT_SEED, FIXTURE_AMOUNT, MERCHANT, POLICY, TOKEN, VERIFIER};
use soroban_sdk::xdr::ReadXdr;

fn fixed_world() -> (Env, Address, Address, Address) {
    let e = Env::default();
    e.cost_estimate().budget().reset_unlimited();

    // The JS side signed for the Stellar TESTNET passphrase; the signature
    // payload commits to the network id, so the test env must match it.
    let net = e
        .crypto()
        .sha256(&Bytes::from_slice(&e, b"Test SDF Network ; September 2015"))
        .to_bytes()
        .to_array();
    e.ledger().with_mut(|l| l.network_id = net);

    let at = |s: &str| Address::from_str(&e, s);
    let account = e.register_at(&at(ACCOUNT), TestAccount, ());
    let token = e.register_at(&at(TOKEN), MockToken, ());
    let verifier = e.register_at(&at(VERIFIER), Ed25519VerifierContract, ());
    let policy = e.register_at(&at(POLICY), FirewallPolicy, ());
    let merchant = at(MERCHANT);
    let key = SigningKey::from_bytes(&FIXTURE_AGENT_SEED);

    let rule_id = e.as_contract(&account, || {
        add_context_rule(
            &e,
            &ContextRuleType::CallContract(token.clone()),
            &String::from_str(&e, "agent"),
            None,
            &vec![&e, agent_signer(&e, &verifier, &key)],
            &map![&e, (policy.clone(), params(&e, &[&merchant]).into_val(&e))],
        )
        .id
    });
    assert_eq!(rule_id, 0, "the JS fixture signs for rule id 0");
    (e, account, token, merchant)
}

fn js_signed_entry() -> SorobanAuthorizationEntry {
    SorobanAuthorizationEntry::from_xdr_base64(
        include_str!("../test_fixtures/js-signed-transfer-entry.b64").trim(),
        Limits::none(),
    )
    .unwrap()
}

#[test]
fn entry_signed_by_the_js_agent_signer_passes_the_real_check_auth_and_the_policy() {
    let (e, account, token, merchant) = fixed_world();
    e.set_auths(&[js_signed_entry()]);

    let res = MockTokenClient::new(&e, &token).try_transfer(&account, &merchant, &FIXTURE_AMOUNT);
    assert!(res.is_ok(), "JS-signed entry rejected: {:?}", res);
    assert_eq!(MockTokenClient::new(&e, &token).balance(&merchant), FIXTURE_AMOUNT);
}

#[test]
fn the_js_signature_is_bound_to_the_exact_invocation() {
    // Same signed entry, different amount: the signature must not carry over.
    let (e, account, token, merchant) = fixed_world();
    e.set_auths(&[js_signed_entry()]);

    let res = MockTokenClient::new(&e, &token).try_transfer(&account, &merchant, &(FIXTURE_AMOUNT + 1));
    assert!(res.is_err());
    assert_eq!(MockTokenClient::new(&e, &token).balance(&merchant), 0);
}
