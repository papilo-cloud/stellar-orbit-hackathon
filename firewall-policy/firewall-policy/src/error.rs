use soroban_sdk::contracterror;

/// Error codes live in their own range (4100+) so they can't collide with
/// OpenZeppelin's policy errors (3200s) when both are attached to the same
/// context rule. Each deny reason has its own code: a denied payment never
/// lands on-chain (the transaction reverts), so the code surfaced by
/// simulation / the failed-tx result is the only record of *why*.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum FirewallError {
    /// install() not yet called for this (smart_account, context_rule_id).
    NotInstalled = 4100,
    /// Destination is not on the allow-list.
    NotAllowed = 4101,
    /// Payment would push cumulative spend over the limit for the window.
    OverLimit = 4102,
    /// Too many payments inside the rate window.
    RateSpike = 4103,
    /// No authenticated signer accompanied this authorization.
    NoAuthenticatedSigner = 4104,
    /// Context is not a SEP-41 `transfer` call this policy understands.
    UnsupportedContext = 4105,
    /// Negative amount, or an argument that failed to decode.
    InvalidAmount = 4106,
    /// install() called twice for the same (smart_account, context_rule_id).
    AlreadyInstalled = 4107,
    /// Install/update parameters failed validation.
    InvalidParams = 4108,
    /// Policy only guards CallContract rules (a fixed token to allow-list on).
    OnlyCallContractAllowed = 4109,
    /// History is full. We refuse rather than evict — see storage.rs.
    HistoryCapacityExceeded = 4110,
}
