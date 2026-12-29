#![no_std]

//! Agent payment firewall — a Policy for OpenZeppelin Stellar Smart Accounts
//! (stellar-accounts 0.8).
//!
//! Attached to a `CallContract(<token>)` context rule, it vets every SEP-41
//! `transfer(from, to, amount)` the account authorizes through that rule:
//!   1. authenticated signer present
//!   2. destination on the allow-list          (cheap)
//!   3. payment count within the rate window   (anomaly check)
//!   4. cumulative spend within the spend window
//! Any failure panics with a distinct `FirewallError`, which reverts the
//! transaction. All four checks must pass; there is no partial allow.
//!
//! The policy composes with OZ's own policies on the same rule — every
//! attached policy must pass.

mod error;
#[allow(dead_code)]
mod events;
mod storage;

#[cfg(test)]
mod golden;
#[cfg(test)]
mod integration;
#[cfg(test)]
mod test;

pub use error::FirewallError;
pub use storage::{FirewallData, FirewallParams, FirewallStorageKey, SpendEntry};

// use events::FirewallDecision;
use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contractimpl, panic_with_error, symbol_short, Address, Env, TryFromVal, Vec,
};
use stellar_accounts::{
    policies::Policy,
    smart_account::{ContextRule, ContextRuleType, Signer},
};
use storage::{MAX_HISTORY_ENTRIES, EXTEND_AMOUNT, TTL_THRESHOLD};

#[contract]
pub struct FirewallPolicy;

// ---------------------------------------------------------------------------
// Policy trait — thin wrappers over the free functions in `firewall`, the same
// layout OZ uses, which keeps the logic unit-testable via `as_contract`.
// ---------------------------------------------------------------------------
#[contractimpl]
impl Policy for FirewallPolicy {
    type AccountParams = FirewallParams;

    fn enforce(
        e: &Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        firewall::enforce(e, &context, &authenticated_signers, &context_rule, &smart_account)
    }

    fn install(
        e: &Env,
        install_params: FirewallParams,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        firewall::install(e, &install_params, &context_rule, &smart_account)
    }

    fn uninstall(e: &Env, context_rule: ContextRule, smart_account: Address) {
        firewall::uninstall(e, &context_rule, &smart_account)
    }
}

// ---------------------------------------------------------------------------
// Admin surface used by the dashboard's policy editor. Callable only with the
// smart account's own authorization — which must itself pass the account's
// context rules. The agent's rule is scoped to CallContract(token), so an
// agent cannot reach these; an admin rule can.
// ---------------------------------------------------------------------------
#[contractimpl]
impl FirewallPolicy {
    pub fn set_allow_list(
        e: &Env,
        allow_list: Vec<Address>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        firewall::update(e, &context_rule, &smart_account, |p| p.allow_list = allow_list.clone());
    }

    pub fn set_spending_limit(
        e: &Env,
        spending_limit: i128,
        spend_window_ledgers: u32,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        firewall::update(e, &context_rule, &smart_account, |p| {
            p.spending_limit = spending_limit;
            p.spend_window_ledgers = spend_window_ledgers;
        });
    }

    pub fn set_rate_limit(
        e: &Env,
        max_calls_per_window: u32,
        rate_window_ledgers: u32,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        firewall::update(e, &context_rule, &smart_account, |p| {
            p.max_calls_per_window = max_calls_per_window;
            p.rate_window_ledgers = rate_window_ledgers;
        });
    }

    pub fn get_data(e: &Env, context_rule_id: u32, smart_account: Address) -> FirewallData {
        firewall::load(e, context_rule_id, &smart_account)
    }
}

pub mod firewall {
    use super::*;

    fn key(smart_account: &Address, rule_id: u32) -> FirewallStorageKey {
        FirewallStorageKey::AccountContext(smart_account.clone(), rule_id)
    }

    pub(crate) fn validate(e: &Env, p: &FirewallParams) {
        if p.spending_limit <= 0
            || p.spend_window_ledgers == 0
            || p.rate_window_ledgers == 0
            || p.max_calls_per_window == 0
            || p.max_calls_per_window > MAX_HISTORY_ENTRIES
        {
            panic_with_error!(e, FirewallError::InvalidParams)
        }
    }

    /// Reads state and extends its TTL. Persistent entries are archived once
    /// their TTL lapses, which would silently drop the allow-list and
    /// histories; extending on every read keeps live policies alive.
    pub fn load(e: &Env, rule_id: u32, smart_account: &Address) -> FirewallData {
        let k = key(smart_account, rule_id);
        match e.storage().persistent().get::<_, FirewallData>(&k) {
            Some(data) => {
                e.storage().persistent().extend_ttl(&k, TTL_THRESHOLD, EXTEND_AMOUNT);
                data
            }
            None => panic_with_error!(e, FirewallError::NotInstalled),
        }
    }

    fn save(e: &Env, rule_id: u32, smart_account: &Address, data: &FirewallData) {
        let k = key(smart_account, rule_id);
        e.storage().persistent().set(&k, data);
        e.storage().persistent().extend_ttl(&k, TTL_THRESHOLD, EXTEND_AMOUNT);
    }

    pub fn install(e: &Env, params: &FirewallParams, rule: &ContextRule, smart_account: &Address) {
        smart_account.require_auth();

        // An allow-list only means something relative to a fixed token.
        if !matches!(rule.context_type, ContextRuleType::CallContract(_)) {
            panic_with_error!(e, FirewallError::OnlyCallContractAllowed)
        }
        validate(e, params);

        if e.storage().persistent().has(&key(smart_account, rule.id)) {
            panic_with_error!(e, FirewallError::AlreadyInstalled)
        }

        save(
            e,
            rule.id,
            smart_account,
            &FirewallData {
                params: params.clone(),
                spend_history: Vec::new(e),
                call_history: Vec::new(e),
            },
        );
    }

    pub fn update(
        e: &Env,
        rule: &ContextRule,
        smart_account: &Address,
        apply: impl FnOnce(&mut FirewallParams),
    ) {
        smart_account.require_auth();
        let mut data = load(e, rule.id, smart_account);
        apply(&mut data.params);
        validate(e, &data.params);
        save(e, rule.id, smart_account, &data);
    }

    pub fn uninstall(e: &Env, rule: &ContextRule, smart_account: &Address) {
        smart_account.require_auth();
        e.storage().persistent().remove(&key(smart_account, rule.id));
    }

    /// Window is "the last `window` ledgers": an entry recorded at ledger L is
    /// live while `now - L < window`.
    fn prune_spend(
        e: &Env,
        history: &Vec<SpendEntry>,
        now: u32,
        window: u32,
    ) -> (Vec<SpendEntry>, i128) {
        let mut kept = Vec::new(e);
        let mut total: i128 = 0;
        for entry in history.iter() {
            if now.saturating_sub(entry.ledger) < window {
                total += entry.amount;
                kept.push_back(entry);
            }
        }
        (kept, total)
    }

    fn prune_calls(e: &Env, history: &Vec<u32>, now: u32, window: u32) -> Vec<u32> {
        let mut kept = Vec::new(e);
        for ledger in history.iter() {
            if now.saturating_sub(ledger) < window {
                kept.push_back(ledger);
            }
        }
        kept
    }

    /// Pulls (token, destination, amount) from a SEP-41 `transfer` context.
    fn parse_transfer(e: &Env, context: &Context) -> (Address, Address, i128) {
        match context {
            Context::Contract(ContractContext { contract, fn_name, args })
                if fn_name == &symbol_short!("transfer") =>
            {
                let to = args
                    .get(1)
                    .and_then(|v| Address::try_from_val(e, &v).ok());
                let amount = args.get(2).and_then(|v| i128::try_from_val(e, &v).ok());
                match (to, amount) {
                    (Some(to), Some(amount)) => (contract.clone(), to, amount),
                    _ => panic_with_error!(e, FirewallError::InvalidAmount),
                }
            }
            _ => panic_with_error!(e, FirewallError::UnsupportedContext),
        }
    }

    pub fn enforce(
        e: &Env,
        context: &Context,
        authenticated_signers: &Vec<Signer>,
        rule: &ContextRule,
        smart_account: &Address,
    ) {
        smart_account.require_auth();

        if authenticated_signers.is_empty() {
            panic_with_error!(e, FirewallError::NoAuthenticatedSigner)
        }

        let mut data = load(e, rule.id, smart_account);
        let (_asset, destination, amount) = parse_transfer(e, context);

        if amount < 0 {
            panic_with_error!(e, FirewallError::InvalidAmount)
        }

        // 1. allow-list — runs even for zero-amount transfers.
        if !data.params.allow_list.contains(&destination) {
            panic_with_error!(e, FirewallError::NotAllowed)
        }

        // A zero transfer to an allowed destination moves no funds; it
        // consumes neither budget nor rate allowance.
        if amount == 0 {
            return;
        }

        let now = e.ledger().sequence();

        // 2. rate / anomaly
        let calls = prune_calls(e, &data.call_history, now, data.params.rate_window_ledgers);
        if calls.len() >= data.params.max_calls_per_window {
            panic_with_error!(e, FirewallError::RateSpike)
        }

        // 3. spend limit. Written as `amount > limit - spent` rather than
        // `spent + amount > limit` so a huge `amount` cannot overflow i128.
        let (spend, spent) =
            prune_spend(e, &data.spend_history, now, data.params.spend_window_ledgers);
        if amount > data.params.spending_limit - spent {
            panic_with_error!(e, FirewallError::OverLimit)
        }

        // Never evict to make room (see storage::MAX_HISTORY_ENTRIES).
        if spend.len() >= MAX_HISTORY_ENTRIES || calls.len() >= MAX_HISTORY_ENTRIES {
            panic_with_error!(e, FirewallError::HistoryCapacityExceeded)
        }

        let mut spend = spend;
        let mut calls = calls;
        spend.push_back(SpendEntry { ledger: now, amount });
        calls.push_back(now);
        // let limit_remaining = data.params.spending_limit - spent - amount;
        // let calls_in_window = calls.len();

        data.spend_history = spend;
        data.call_history = calls;
        save(e, rule.id, smart_account, &data);

        // FirewallDecision {
        //     smart_account: smart_account.clone(),
        //     context_rule_id: rule.id,
        //     destination,
        //     amount,
        //     asset,
        //     reason: symbol_short!("ok"),
        //     limit_remaining,
        //     calls_in_window,
        // }
        // .publish(e);
    }
}
