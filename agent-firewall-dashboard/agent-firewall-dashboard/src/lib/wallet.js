import { connectSmartAccount } from './adminSigner'

// "Connecting a wallet" here means connecting the passkey-controlled smart
// account that owns the policy — not a G-address. The returned `publicKey` is
// that account's contract ID (the field name is kept so NavBar/useWallet are
// unchanged).

/** @returns {Promise<{ publicKey: string }>} */
export async function connectWallet() {
  const { contractId } = await connectSmartAccount()
  return { publicKey: contractId }
}
