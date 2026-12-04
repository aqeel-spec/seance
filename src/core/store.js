// JSON file persistence with atomic writes (write temp file, then rename)
// and a separate append-only ledger head anchor to detect tail truncation.
// One server process owns the file; the MCP bridge and SDK talk to it over HTTP.
import fs from 'node:fs';
import path from 'node:path';
import { anchorSignature } from './ledger.js';

export class Store {
  #lastAnchoredSeq = 0;

  constructor(file, { anchorFile = null, hmacKey = null } = {}) {
    this.file = file;
    this.anchorFile = anchorFile || `${file}.anchor`;
    this.hmacKey = hmacKey || null;
    this.state = this.#load();
    this.#lastAnchoredSeq = this.readAnchor()?.seq ?? 0;
  }

  #load() {
    if (!fs.existsSync(this.file)) return { version: 1, pacts: [], ledger: [] };
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (err) {
      // Fail closed: never silently start with an empty ledger over a corrupt one.
      throw new Error(`Cannot read data file ${this.file}: ${err.message}. Fix or move it before starting.`);
    }
    if (!Array.isArray(parsed.pacts) || !Array.isArray(parsed.ledger)) {
      throw new Error(`Data file ${this.file} is missing "pacts" or "ledger" arrays.`);
    }
    return parsed;
  }

  readAnchor() {
    if (!fs.existsSync(this.anchorFile)) return null;
    const raw = fs.readFileSync(this.anchorFile, 'utf8').trim();
    if (!raw) return null;
    const lines = raw.split(/\r?\n/).filter(Boolean);
    let last = null;
    for (const line of lines) {
      let entry;
      try {
        entry = JSON.parse(line);
      } catch (err) {
        throw new Error(`Cannot read ledger anchor ${this.anchorFile}: ${err.message}`);
      }
      if (!Number.isInteger(entry?.seq) || entry.seq < 1 || typeof entry.headHash !== 'string') {
        throw new Error(`Ledger anchor ${this.anchorFile} contains an invalid entry.`);
      }
      if (last && entry.seq < last.seq) {
        throw new Error(`Ledger anchor ${this.anchorFile} moved backwards from #${last.seq} to #${entry.seq}.`);
      }
      last = entry;
    }
    return last;
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    fs.renameSync(tmp, this.file);

    const ledger = this.state.ledger;
    if (ledger.length > 0) {
      const last = ledger[ledger.length - 1];
      if (last.seq > this.#lastAnchoredSeq) {
        fs.mkdirSync(path.dirname(this.anchorFile), { recursive: true });
        const record = { seq: last.seq, headHash: last.hash, at: last.at };
        if (this.hmacKey) record.hmac = anchorSignature(last.seq, last.hash, this.hmacKey);
        fs.appendFileSync(this.anchorFile, `${JSON.stringify(record)}\n`);
        this.#lastAnchoredSeq = last.seq;
      }
    }
  }
}
