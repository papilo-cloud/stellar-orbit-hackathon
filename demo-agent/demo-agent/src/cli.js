import { Keypair } from '@stellar/stellar-sdk'
import { loadAgentConfig, loadSellerConfig } from './config.js'
import { createSmartAccountSigner } from './signer.js'
import { createPayer, inspectRequirements } from './pay.js'
import { createLogger } from './log.js'
import { runScenario, SCENARIOS } from './agent.js'
import { createSeller } from './seller.js'

const [cmd, ...rest] = process.argv.slice(2)

function usage() {
  console.log(`usage:
  node src/cli.js seller                       start the demo x402 seller
  node src/cli.js inspect [/path]              show the asset/payee/amount a path charges (no payment)
  node src/cli.js agent <scenario> [--count N] run a payment scenario
  node src/cli.js whoami                       print the agent's public key (G…) to register on the rule

scenarios:
${Object.entries(SCENARIOS).map(([k, v]) => `  ${k.padEnd(10)} ${v.describe}`).join('\n')}`)
}

const flag = (name) => {
  const i = rest.indexOf(name)
  return i === -1 ? undefined : rest[i + 1]
}

try {
  if (cmd === 'seller') {
    const cfg = loadSellerConfig()
    createSeller(cfg).listen(cfg.port, () => console.log(`x402 seller on :${cfg.port} (facilitator ${cfg.facilitatorUrl})`))
  } else if (cmd === 'whoami') {
    const cfg = loadAgentConfig()
    console.log(Keypair.fromSecret(cfg.agentSecret).publicKey())
  } else if (cmd === 'inspect') {
    const cfg = loadAgentConfig()
    const path = rest[0] && !rest[0].startsWith('--') ? rest[0] : '/api/data'
    console.table(await inspectRequirements(cfg.sellerUrl + path))
  } else if (cmd === 'agent' && rest[0] && SCENARIOS[rest[0]]) {
    const cfg = loadAgentConfig()
    const signer = createSmartAccountSigner(cfg)
    const pay = createPayer({ signer, rpcUrl: cfg.rpcUrl })
    const count = flag('--count') === undefined ? undefined : Number(flag('--count'))
    const summary = await runScenario(rest[0], {
      pay,
      log: createLogger(cfg.logPath),
      sellerUrl: cfg.sellerUrl,
      count,
      onResult: (r) => console.log(`#${r.attempt} ${r.outcome.toUpperCase()}${r.code ? ` (#${r.code})` : ''} — ${r.label}${r.txHash ? ` · ${r.txHash}` : ''}`),
    })
    console.log(`\n${summary.paid} paid · ${summary.denied} denied · ${summary.errored} errored  (log: ${cfg.logPath})`)
  } else {
    usage()
    process.exitCode = cmd ? 1 : 0
  }
} catch (err) {
  console.error(err.message)
  process.exitCode = 1
}
