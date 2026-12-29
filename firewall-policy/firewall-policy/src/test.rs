extern crate std;

use crate::{firewall, FirewallParams, FirewallPolicy, FirewallPolicyClient};
use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contractimpl, symbol_short,
    testutils::{Address as _, Events, Ledger},
    Address, Env, IntoVal, Symbol, Vec,
};
use stellar_accounts::smart_account::{ContextRule, ContextRuleType, Signer};

// ------------------------------------------------------------------ helpers

struct Fixture {
    e: Env,
    policy: Address,
    account: Address,
    token: Address,
    merchant: Address,
}

fn setup() -> Fixture {
    let e = Env::default();
    e.mock_all_auths();
    e.cost_estimate().budget().reset_unlimited();
    let policy = e.register(FirewallPolicy, ());
    let account = Address::generate(&e);
    let token = Address::generate(&e);
    let merchant = Address::generate(&e);
    Fixture { e, policy, account, token, merchant }
}

fn rule(e: &Env, id: u32, token: &Address) -> ContextRule {
    ContextRule {
        id,
        context_type: ContextRuleType::CallContract(token.clone()),
        name: soroban_sdk::String::from_str(e, "agent"),
        signers: Vec::new(e),
        signer_ids: Vec::new(e),
        policies: Vec::new(e),
        policy_ids: Vec::new(e),
        valid_until: None,
    }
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

fn transfer_ctx(e: &Env, token: &Address, to: &Address, amount: i128) -> Context {
    let mut args = Vec::new(e);
    args.push_back(Address::generate(e).into_val(e)); // from
    args.push_back(to.clone().into_val(e));
    args.push_back(amount.into_val(e));
    Context::Contract(ContractContext {
        contract: token.clone(),
        fn_name: symbol_short!("transfer"),
        args,
    })
}

fn signers(e: &Env) -> Vec<Signer> {
    let mut s = Vec::new(e);
    s.push_back(Signer::Delegated(Address::generate(e)));
    s
}

impl Fixture {
    fn install(&self, p: &FirewallParams) {
        let r = rule(&self.e, 1, &self.token);
        self.e.as_contract(&self.policy, || firewall::install(&self.e, p, &r, &self.account));
    }
    fn pay(&self, to: &Address, amount: i128) {
        self.pay_with(1, to, amount);
    }
    fn pay_with(&self, rule_id: u32, to: &Address, amount: i128) {
        let r = rule(&self.e, rule_id, &self.token);
        let ctx = transfer_ctx(&self.e, &self.token, to, amount);
        let s = signers(&self.e);
        self.e.as_contract(&self.policy, || {
            firewall::enforce(&self.e, &ctx, &s, &r, &self.account)
        });
    }
    fn advance(&self, ledgers: u32) {
        self.e.ledger().with_mut(|l| l.sequence_number += ledgers);
    }
}

// ------------------------------------------------------------------ install

#[test]
fn install_stores_params_and_empty_history() {
    let f = setup();
    let p = params(&f.e, &[&f.merchant]);
    f.install(&p);
    let d = FirewallPolicyClient::new(&f.e, &f.policy).get_data(&1, &f.account);
    assert_eq!(d.params, p);
    assert_eq!(d.spend_history.len(), 0);
    assert_eq!(d.call_history.len(), 0);
}

#[test]
#[should_panic(expected = "Error(Contract, #4109)")]
fn install_rejects_default_rule() {
    let f = setup();
    let mut r = rule(&f.e, 1, &f.token);
    r.context_type = ContextRuleType::Default;
    let p = params(&f.e, &[&f.merchant]);
    f.e.as_contract(&f.policy, || firewall::install(&f.e, &p, &r, &f.account));
}

#[test]
#[should_panic(expected = "Error(Contract, #4108)")]
fn install_rejects_zero_spending_limit() {
    let f = setup();
    let mut p = params(&f.e, &[&f.merchant]);
    p.spending_limit = 0;
    f.install(&p);
}

#[test]
#[should_panic(expected = "Error(Contract, #4108)")]
fn install_rejects_rate_cap_above_history_capacity() {
    let f = setup();
    let mut p = params(&f.e, &[&f.merchant]);
    p.max_calls_per_window = 10_000;
    f.install(&p);
}

#[test]
#[should_panic(expected = "Error(Contract, #4107)")]
fn install_twice_is_rejected() {
    let f = setup();
    let p = params(&f.e, &[&f.merchant]);
    f.install(&p);
    f.install(&p);
}

#[test]
#[should_panic(expected = "Error(Contract, #4100)")]
fn enforce_before_install_is_rejected() {
    let f = setup();
    f.pay(&f.merchant, 10);
}

// ------------------------------------------------------------- allow path

// #[test]
// fn allows_listed_payment_records_state_and_emits_one_event() {
//     let f = setup();
//     f.install(&params(&f.e, &[&f.merchant]));
//     f.pay(&f.merchant, 250);

//     assert_eq!(f.e.events().all().events().len(), 1);
//     let d = FirewallPolicyClient::new(&f.e, &f.policy).get_data(&1, &f.account);
//     assert_eq!(d.spend_history.len(), 1);
//     assert_eq!(d.spend_history.get(0).unwrap().amount, 250);
//     assert_eq!(d.call_history.len(), 1);
// }

#[test]
fn zero_amount_to_listed_destination_is_a_noop() {
    let f = setup();
    f.install(&params(&f.e, &[&f.merchant]));
    f.pay(&f.merchant, 0);
    let d = FirewallPolicyClient::new(&f.e, &f.policy).get_data(&1, &f.account);
    assert_eq!(d.spend_history.len(), 0);
    assert_eq!(d.call_history.len(), 0);
}

// -------------------------------------------------------------- deny paths

#[test]
#[should_panic(expected = "Error(Contract, #4101)")]
fn denies_destination_not_on_allow_list() {
    let f = setup();
    f.install(&params(&f.e, &[&f.merchant]));
    let attacker = Address::generate(&f.e);
    f.pay(&attacker, 1);
}

#[test]
#[should_panic(expected = "Error(Contract, #4101)")]
fn denies_zero_amount_to_unlisted_destination() {
    // The zero-amount shortcut must not skip the allow-list check.
    let f = setup();
    f.install(&params(&f.e, &[&f.merchant]));
    f.pay(&Address::generate(&f.e), 0);
}

#[test]
#[should_panic(expected = "Error(Contract, #4101)")]
fn empty_allow_list_denies_everything() {
    let f = setup();
    f.install(&params(&f.e, &[]));
    f.pay(&f.merchant, 1);
}

#[test]
#[should_panic(expected = "Error(Contract, #4102)")]
fn denies_cumulative_spend_over_limit() {
    let f = setup();
    f.install(&params(&f.e, &[&f.merchant]));
    f.pay(&f.merchant, 600);
    f.pay(&f.merchant, 401); // 1001 > 1000
}

#[test]
fn allows_spend_exactly_at_limit() {
    let f = setup();
    f.install(&params(&f.e, &[&f.merchant]));
    f.pay(&f.merchant, 600);
    f.pay(&f.merchant, 400); // exactly 1000
}

#[test]
#[should_panic(expected = "Error(Contract, #4103)")]
fn denies_rate_spike_even_when_far_under_spend_limit() {
    // 4 payments of 1 against a limit of 1000: spend check alone would never
    // fire. Only the rate check catches this.
    let f = setup();
    f.install(&params(&f.e, &[&f.merchant]));
    for _ in 0..4 {
        f.pay(&f.merchant, 1);
    }
}

#[test]
#[should_panic(expected = "Error(Contract, #4102)")]
fn huge_amount_is_denied_not_overflowed() {
    let f = setup();
    f.install(&params(&f.e, &[&f.merchant]));
    f.pay(&f.merchant, 1);
    f.pay(&f.merchant, i128::MAX);
}

#[test]
#[should_panic(expected = "Error(Contract, #4106)")]
fn denies_negative_amount() {
    let f = setup();
    f.install(&params(&f.e, &[&f.merchant]));
    f.pay(&f.merchant, -5);
}

#[test]
#[should_panic(expected = "Error(Contract, #4105)")]
fn denies_non_transfer_function() {
    let f = setup();
    f.install(&params(&f.e, &[&f.merchant]));
    let r = rule(&f.e, 1, &f.token);
    let ctx = Context::Contract(ContractContext {
        contract: f.token.clone(),
        fn_name: symbol_short!("approve"),
        args: Vec::new(&f.e),
    });
    let s = signers(&f.e);
    f.e.as_contract(&f.policy, || firewall::enforce(&f.e, &ctx, &s, &r, &f.account));
}

#[test]
#[should_panic(expected = "Error(Contract, #4104)")]
fn denies_when_no_authenticated_signer() {
    let f = setup();
    f.install(&params(&f.e, &[&f.merchant]));
    let r = rule(&f.e, 1, &f.token);
    let ctx = transfer_ctx(&f.e, &f.token, &f.merchant, 10);
    let none: Vec<Signer> = Vec::new(&f.e);
    f.e.as_contract(&f.policy, || firewall::enforce(&f.e, &ctx, &none, &r, &f.account));
}

// ------------------------------------------------------- window behaviour

#[test]
fn budget_frees_up_once_window_rolls_forward() {
    let f = setup();
    f.install(&params(&f.e, &[&f.merchant]));
    f.pay(&f.merchant, 1_000);
    f.advance(101); // spend window is 100 ledgers
    f.pay(&f.merchant, 1_000); // would be OverLimit if eviction were broken
}

#[test]
fn rate_allowance_frees_up_once_window_rolls_forward() {
    let f = setup();
    f.install(&params(&f.e, &[&f.merchant]));
    for _ in 0..3 {
        f.pay(&f.merchant, 1);
    }
    f.advance(21); // rate window is 20 ledgers
    f.pay(&f.merchant, 1);
}

// ----------------------------------------------- regressions from my draft

#[test]
#[should_panic(expected = "Error(Contract, #4110)")]
fn never_evicts_history_to_make_room() {
    // My first draft evicted the oldest entry once history was full. An agent
    // could then spam tiny payments to push a large in-window spend out and
    // reset its own budget. Here the rate window is 1 ledger (so the rate
    // check never fires) and the spend window is huge, so spend history grows
    // to capacity — the next payment must be REFUSED, not accepted-by-evicting.
    let f = setup();
    let mut p = params(&f.e, &[&f.merchant]);
    p.spending_limit = i128::MAX / 2;
    p.spend_window_ledgers = 1_000_000;
    p.rate_window_ledgers = 1;
    p.max_calls_per_window = 815;
    f.install(&p);
    for _ in 0..815 {
        f.pay(&f.merchant, 1);
        f.advance(2);
    }
    f.pay(&f.merchant, 1);
}

#[test]
fn state_is_isolated_per_account_and_rule() {
    let f = setup();
    let other_account = Address::generate(&f.e);
    let p = params(&f.e, &[&f.merchant]);
    f.install(&p);
    // Same policy contract, different smart account: install must succeed
    // independently and must start with empty history.
    let r = rule(&f.e, 1, &f.token);
    f.e.as_contract(&f.policy, || firewall::install(&f.e, &p, &r, &other_account));

    f.pay(&f.merchant, 900);

    let client = FirewallPolicyClient::new(&f.e, &f.policy);
    assert_eq!(client.get_data(&1, &f.account).spend_history.len(), 1);
    assert_eq!(client.get_data(&1, &other_account).spend_history.len(), 0);
}

#[test]
fn state_is_isolated_per_context_rule() {
    // Same account, two rules (e.g. two agents): spend under rule 1 must not
    // consume rule 2's budget.
    let f = setup();
    let p = params(&f.e, &[&f.merchant]);
    f.install(&p);
    let r2 = rule(&f.e, 2, &f.token);
    f.e.as_contract(&f.policy, || firewall::install(&f.e, &p, &r2, &f.account));

    f.pay_with(1, &f.merchant, 1_000); // exhaust rule 1
    f.pay_with(2, &f.merchant, 1_000); // rule 2 still has its full budget

    let client = FirewallPolicyClient::new(&f.e, &f.policy);
    assert_eq!(client.get_data(&2, &f.account).spend_history.len(), 1);
}

#[test]
fn uninstall_removes_state_and_allows_reinstall() {
    let f = setup();
    let p = params(&f.e, &[&f.merchant]);
    f.install(&p);
    let r = rule(&f.e, 1, &f.token);
    f.e.as_contract(&f.policy, || firewall::uninstall(&f.e, &r, &f.account));
    f.install(&p); // would panic #4107 if uninstall left state behind
}

// ------------------------------------------------------------ admin updates

#[test]
fn admin_can_update_allow_list_and_limit() {
    let f = setup();
    f.install(&params(&f.e, &[&f.merchant]));
    let client = FirewallPolicyClient::new(&f.e, &f.policy);
    let r = rule(&f.e, 1, &f.token);

    let new_dest = Address::generate(&f.e);
    let mut list = Vec::new(&f.e);
    list.push_back(new_dest.clone());
    client.set_allow_list(&list, &r, &f.account);
    client.set_spending_limit(&50, &100, &r, &f.account);

    f.pay(&new_dest, 50); // new destination now allowed, limit is 50
    let d = client.get_data(&1, &f.account);
    assert_eq!(d.params.spending_limit, 50);
}

#[test]
fn admin_update_rejects_invalid_limit() {
    let f = setup();
    f.install(&params(&f.e, &[&f.merchant]));
    let client = FirewallPolicyClient::new(&f.e, &f.policy);
    let r = rule(&f.e, 1, &f.token);
    let res = client.try_set_spending_limit(&0, &100, &r, &f.account);
    assert!(res.is_err());
}

// --------------------------- do denied calls leave events/state behind? ----

#[test]
fn denied_enforce_leaves_no_event_and_no_state_change() {
    let f = setup();
    f.install(&params(&f.e, &[&f.merchant]));
    let client = FirewallPolicyClient::new(&f.e, &f.policy);
    let r = rule(&f.e, 1, &f.token);
    let s = signers(&f.e);

    let ctx = transfer_ctx(&f.e, &f.token, &Address::generate(&f.e), 5); // not allow-listed
    let res = client.try_enforce(&ctx, &s, &r, &f.account);

    assert!(res.is_err());
    assert_eq!(f.e.events().all().events().len(), 0);
    assert_eq!(client.get_data(&1, &f.account).call_history.len(), 0);
}

#[contract]
struct EmitThenPanic;

#[contractimpl]
impl EmitThenPanic {
    pub fn go(e: &Env, who: Address) {
        crate::events::FirewallDecision {
            smart_account: who.clone(),
            context_rule_id: 1,
            destination: who.clone(),
            amount: 1,
            asset: who,
            reason: Symbol::new(e, "not_allowed"),
            limit_remaining: 0,
            calls_in_window: 0,
        }
        .publish(e);
        panic!("deny");
    }
}

#[test]
fn event_emitted_before_a_panic_is_discarded() {
    // This is why the contract has NO on-chain deny event: my first design
    // emitted "deny" and then panicked. Proven here — the event vanishes.
    let e = Env::default();
    let id = e.register(EmitThenPanic, ());
    let client = EmitThenPanicClient::new(&e, &id);
    let res = client.try_go(&Address::generate(&e));
    assert!(res.is_err());
    assert_eq!(e.events().all().events().len(), 0);
}
