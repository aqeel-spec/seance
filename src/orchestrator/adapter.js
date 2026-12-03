// Protected demo adapter: the only code that "executes" a demo release.
// It redeems the pact first and writes evidence only if redemption succeeds, so an agent
// that skips Séance, changes an argument or replays a pact gets no side effect.
// The side effect is a local JSON release plan. No service is deployed.
import fs from 'node:fs';
import path from 'node:path';
import { canonicalize, sha256 } from '../core/canonical.js';

export const DEMO_TOOL = 'deploy_demo_release';
export const DEMO_ENVIRONMENT = 'demo';

export async function executeDemoRelease({ client, pactId, action, artifactDir, clock = () => new Date() }) {
  if (action.tool !== DEMO_TOOL || action.environment !== DEMO_ENVIRONMENT) {
    throw new Error(`The protected adapter only executes ${DEMO_TOOL} in the ${DEMO_ENVIRONMENT} environment`);
  }
  // Throws pact_broken / already_redeemed / pact_pending / wrong_agent unless this exact action was approved.
  const pact = await client.redeem(pactId, action);

  const artifact = {
    kind: 'seance-demo-release-plan',
    note: 'Demo artifact only. No service was deployed.',
    pactId: pact.id,
    actionHash: pact.actionHash,
    approvedBy: pact.approvals.map((a) => a.reviewer),
    redeemedAt: pact.redeemedAt,
    writtenAt: clock().toISOString(),
    action: { tool: action.tool, target: action.target, environment: action.environment, args: action.args },
  };
  const body = `${JSON.stringify(artifact, null, 2)}\n`;
  fs.mkdirSync(artifactDir, { recursive: true });
  const file = path.join(artifactDir, `${pact.id}.json`);
  // "wx" refuses to overwrite: one pact can produce at most one artifact file.
  fs.writeFileSync(file, body, { flag: 'wx' });
  return {
    file,
    bytes: Buffer.byteLength(body),
    checksum: sha256(body),
    actionHashMatches: pact.actionHash === sha256(canonicalize(artifact.action)),
  };
}
