use soroban_sdk::{contracttype, Address, Vec};

pub const DAY_IN_LEDGERS: u32 = 17_280;
pub const EXTEND_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
pub const TTL_THRESHOLD: u32 = EXTEND_AMOUNT - DAY_IN_LEDGERS;

/// Hard cap on history length (same figure OZ's spending_limit uses).
///
/// SECURITY: when a history is full we PANIC, we do not evict the oldest
/// entry. Evicting would let an agent fire hundreds of tiny payments to push
/// a large in-window payment out of the history and silently reset its own
/// budget — a spending-limit bypass. Refusing is the safe failure mode.
pub const MAX_HISTORY_ENTRIES: u32 = 815;

/// One storage entry per (smart_account, context_rule_id). The same policy
/// contract instance can be installed on many accounts/rules, so every key
/// MUST be scoped by both — an unscoped key lets one account's state leak
/// into another's.
#[contracttype]
pub enum FirewallStorageKey {
    AccountContext(Address, u32),
}

/// Install-time configuration (also the `AccountParams` of the Policy trait).
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct FirewallParams {
    /// Destinations the account may pay. Empty list = deny everything.
    pub allow_list: Vec<Address>,
    /// Max cumulative spend inside `spend_window_ledgers`.
    pub spending_limit: i128,
    pub spend_window_ledgers: u32,
    /// Max payments inside `rate_window_ledgers`. Catches a runaway or
    /// compromised agent firing many small payments that each pass the
    /// spend limit.
    pub max_calls_per_window: u32,
    pub rate_window_ledgers: u32,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct SpendEntry {
    pub ledger: u32,
    pub amount: i128,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct FirewallData {
    pub params: FirewallParams,
    pub spend_history: Vec<SpendEntry>,
    pub call_history: Vec<u32>,
}
