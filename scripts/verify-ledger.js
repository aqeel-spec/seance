// Offline ledger verification. Reads the data file directly and checks the hash chain.
//   node scripts/verify-ledger.js          human-readable report, exit 1 if broken
//   node scripts/verify-ledger.js --hook   silent on success (for the Kiro Stop hook)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyLedger } from '../src/core/ledger.js';
import { Store } from '../src/core/store.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.resolve(process.env.SEANCE_DATA_FILE || path.join(root, 'data', 'seance.json'));
const anchorFile = process.env.SEANCE_LEDGER_ANCHOR_FILE ? path.resolve(process.env.SEANCE_LEDGER_ANCHOR_FILE) : `${file}.anchor`;
const hmacKey = process.env.SEANCE_LEDGER_HMAC_KEY || null;
const hookMode = process.argv.includes('--hook');

if (!fs.existsSync(file) && !fs.existsSync(anchorFile)) {
  if (!hookMode) console.log(`No data file at ${file}; nothing to verify.`);
  process.exit(0);
}

let store;
try {
  store = new Store(file, { anchorFile, hmacKey });
} catch (err) {
  console.error(`Séance data file is unreadable: ${err.message}`);
  process.exit(1);
}

const result = verifyLedger(store.state.ledger ?? [], store.readAnchor(), { hmacKey });
if (!result.ok) {
  console.error(`Séance ledger is BROKEN at event #${result.brokenAt}: ${result.reason}. Investigate before continuing.`);
  process.exit(1);
}
if (!hookMode) console.log(`Ledger intact: ${result.length} events, head ${result.headHash.slice(0, 16)}…`);
