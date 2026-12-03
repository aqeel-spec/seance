// JSON file persistence with atomic writes (write temp file, then rename).
// One server process owns the file; the MCP bridge and SDK talk to it over HTTP.
import fs from 'node:fs';
import path from 'node:path';

export class Store {
  constructor(file) {
    this.file = file;
    this.state = this.#load();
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

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    fs.renameSync(tmp, this.file);
  }
}
