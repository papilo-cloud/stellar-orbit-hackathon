#!/usr/bin/env bash
# Builds and deploys the firewall policy contract, then prints the dashboard
# env line. Needs the Stellar CLI (https://developers.stellar.org/docs/tools/cli)
# and an identity with funds on the target network:
#   stellar keys generate deployer --network testnet --fund
#
# Usage: scripts/deploy-policy.sh <identity> [network]
#
# NOTE: written against the Stellar CLI's documented flags but not run in the
# environment this crate was developed in (no CLI there). The contract itself
# is covered by `cargo test`.
set -euo pipefail

IDENTITY="${1:?usage: $0 <stellar-cli-identity> [network]}"
NETWORK="${2:-testnet}"

command -v stellar >/dev/null 2>&1 || {
  echo "error: 'stellar' CLI not found" >&2
  exit 1
}

cd "$(dirname "$0")/.."

echo "==> running tests (refusing to deploy a build that fails them)"
cargo test --quiet

echo "==> building wasm"
stellar contract build

# The target dir name depends on the CLI version (wasm32v1-none / wasm32-unknown-unknown).
WASM="$(ls target/wasm32*/release/firewall_policy.wasm 2>/dev/null | head -n1 || true)"
[ -n "$WASM" ] || { echo "error: built wasm not found under target/" >&2; exit 1; }
echo "    $WASM ($(wc -c < "$WASM") bytes)"

echo "==> deploying to $NETWORK as $IDENTITY"
POLICY_ID="$(stellar contract deploy --wasm "$WASM" --source-account "$IDENTITY" --network "$NETWORK")"

echo
echo "Deployed. Add this to the dashboard's .env:"
echo "VITE_POLICY_CONTRACT_ID=$POLICY_ID"
