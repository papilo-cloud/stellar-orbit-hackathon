import express from 'express'
import { paymentMiddleware, x402ResourceServer } from '@x402/express'
import { HTTPFacilitatorClient } from '@x402/core/server'
import { ExactStellarScheme } from '@x402/stellar/exact/server'

/** x402 route table. Three sellers let the agent hit each policy outcome. */
export function buildRoutes(cfg) {
  const route = (payTo, price, description) => ({
    accepts: [{ scheme: 'exact', price, network: cfg.network, payTo }],
    description,
  })
  return {
    'GET /api/data': route(cfg.payTo, cfg.price, 'Demo data — seller on the allow-list'),
    'GET /api/rogue': route(cfg.roguePayTo, cfg.price, 'Demo data — seller NOT on the allow-list'),
    'GET /api/premium': route(cfg.payTo, cfg.premiumPrice, 'Expensive demo data — exceeds the spending limit'),
  }
}

export function createSeller(cfg) {
  const authHeaders = cfg.facilitatorApiKey
    ? async () => {
        const h = { Authorization: `Bearer ${cfg.facilitatorApiKey}` }
        return { verify: h, settle: h, supported: h }
      }
    : undefined

  const facilitator = new HTTPFacilitatorClient({
    url: cfg.facilitatorUrl,
    ...(authHeaders ? { createAuthHeaders: authHeaders } : {}),
  })
  const server = new x402ResourceServer(facilitator).register(cfg.network, new ExactStellarScheme())

  const app = express()
  app.use(paymentMiddleware(buildRoutes(cfg), server))
  const ok = (label) => (_req, res) => res.json({ ok: true, label, at: new Date().toISOString() })
  app.get('/api/data', ok('data'))
  app.get('/api/rogue', ok('rogue'))
  app.get('/api/premium', ok('premium'))
  return app
}
