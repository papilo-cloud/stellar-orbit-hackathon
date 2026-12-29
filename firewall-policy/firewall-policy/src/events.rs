use soroban_sdk::{contractevent, Address, Symbol};
/// NOT emitted by the policy. x402 facilitators simulate the payment and reject
/// any contract event that is not a SEP-41 `transfer`
/// (`invalid_exact_stellar_payload_event_not_transfer`). Kept only so the
/// `event_emitted_before_a_panic_is_discarded` test can document why there is
/// no on-chain deny event either.
/// 
/// 
/// Emitted ONLY when a payment is allowed.
///
/// A denied payment panics, which reverts the whole transaction — including
/// any event emitted before the panic. So there is deliberately no on-chain
/// "deny" event; see docs/EVENT_SCHEMA.md for where denials come from.
///
/// On-chain shape (mirrored by the dashboard's decodeEvent.js):
///   topics: [Symbol("firewall_decision"), smart_account: Address, context_rule_id: u32]
///   data:   Map { destination, amount, asset, reason, limit_remaining, calls_in_window }
#[contractevent(topics = ["firewall_decision"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FirewallDecision {
    #[topic]
    pub smart_account: Address,
    #[topic]
    pub context_rule_id: u32,
    pub destination: Address,
    pub amount: i128,
    pub asset: Address,
    pub reason: Symbol,
    /// Budget left in the spend window AFTER this payment.
    pub limit_remaining: i128,
    /// Payments in the rate window INCLUDING this one.
    pub calls_in_window: u32,
}
