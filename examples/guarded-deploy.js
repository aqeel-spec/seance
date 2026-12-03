// Example executor: a deploy script that cannot run without a redeemed pact.
//   npm start                      (in one terminal)
//   npm run example:deploy         (in another), then approve it in the browser
//   node examples/guarded-deploy.js 2026.12.04 --tamper   shows the pact breaking
//
// The "deploy" here only prints what it would do. Replace the body of the guarded
// function with your real deploy call.
import { SeanceClient, SeanceError } from '../src/client.js';

const version = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : '2026.12.03-rc2';
const tamper = process.argv.includes('--tamper');

const seance = new SeanceClient({
  baseUrl: process.env.SEANCE_URL || 'http://localhost:6660',
  agentKey: process.env.SEANCE_AGENT_KEY || 'demo-agent-key',
  agentName: process.env.SEANCE_AGENT_NAME || 'release-script',
});

const action = {
  tool: 'deploy_service',
  target: 'checkout-web',
  environment: 'production',
  args: { version, replicas: 3, strategy: 'canary' },
  justification: `Release ${version} of checkout-web`,
};

try {
  if (tamper) {
    // Request approval for 3 replicas, then try to redeem with 30.
    const pact = await seance.requestPact(action);
    console.log(`Pact ${pact.id} requested (${pact.risk}). Approve it in the browser…`);
    const decided = await seance.waitForDecision(pact.id, { timeoutMs: 300_000 });
    console.log(`Decision: ${decided.status}. Now redeeming with replicas: 30 instead of 3…`);
    await seance.redeem(pact.id, { ...action, args: { ...action.args, replicas: 30 } });
  } else {
    await seance.guard(
      action,
      async (args) => {
        console.log(`Pact redeemed. Deploying checkout-web ${args.version} with ${args.replicas} replicas (${args.strategy}).`);
      },
      { timeoutMs: 300_000, onPending: (p) => console.log(`Pact ${p.id} is waiting for a reviewer at ${seance.baseUrl}`) },
    );
  }
} catch (err) {
  if (err instanceof SeanceError) {
    console.error(`Blocked by Séance: ${err.code}: ${err.message}`);
    if (err.details?.changes) console.error('Changed fields:', JSON.stringify(err.details.changes));
    process.exit(2);
  }
  throw err;
}
