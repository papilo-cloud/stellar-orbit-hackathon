import { x402Client } from '@x402/core/client'
import { wrapFetchWithPayment, decodePaymentResponseHeader } from '@x402/fetch'
import { ExactStellarScheme } from '@x402/stellar/exact/client'

export class PaymentNotAcceptedError extends Error {
  constructor(detail) {
    super(`Seller still answered 402 after payment: ${detail}`)
    this.name = 'PaymentNotAcceptedError'
  }
}

/**
 * Builds `pay(url)`: GET the url, and if the seller answers 402, create and
 * sign an x402 payment (token.transfer from the smart account) and retry.
 *
 * `paidFetch` can be injected for tests; otherwise it is the real x402 client.
 */
export function createPayer({ signer, rpcUrl, fetchImpl = globalThis.fetch, paidFetch }) {
  const fetchWithPayment =
    paidFetch ??
    wrapFetchWithPayment(
      fetchImpl,
      new x402Client().register('stellar:*', new ExactStellarScheme(signer, rpcUrl ? { url: rpcUrl } : undefined))
    )

  return async function pay(url) {
    const res = await fetchWithPayment(url, { method: 'GET' })
    const body = await res.text()
    if (res.status === 402) throw new PaymentNotAcceptedError(body.slice(0, 200) || 'no detail')
    const header = res.headers.get('PAYMENT-RESPONSE')
    const settlement = header ? decodePaymentResponseHeader(header) : undefined
    return { status: res.status, txHash: settlement?.transaction, body }
  }
}

/**
 * Reads what an endpoint would charge WITHOUT paying: the asset, payee and
 * amount the 402 advertises. Use it to learn the token contract and payee to
 * put in the policy's rule and allow-list.
 */
export async function inspectRequirements(url, fetchImpl = globalThis.fetch) {
  const res = await fetchImpl(url)
  if (res.status !== 402) throw new Error(`Expected 402 Payment Required, got ${res.status}`)
  const header = res.headers.get('PAYMENT-REQUIRED')
  let parsed
  if (header) {
    parsed = JSON.parse(Buffer.from(header, 'base64').toString('utf8'))
  } else {
    parsed = await res.json()
  }
  return (parsed.accepts ?? []).map((a) => ({
    scheme: a.scheme,
    network: a.network,
    asset: a.asset,
    payTo: a.payTo,
    amount: a.amount ?? a.maxAmountRequired,
  }))
}
