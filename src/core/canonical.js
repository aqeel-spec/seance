// Canonical JSON and hashing. The action hash is the "binding" in a pact:
// a human approves this exact hash, and only an identical action can redeem it.
import { createHash } from 'node:crypto';

export function canonicalize(value) {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Non-finite numbers cannot be canonicalized');
    // Integers beyond 2^53 were already rounded by JSON.parse; refuse rather than sign a different number.
    if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
      throw new TypeError('Integers larger than 2^53 must be sent as strings');
    }
    return JSON.stringify(value);
  }
  if (type === 'boolean' || type === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalize).join(',') + ']';
  if (type === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalize(value[k])).join(',') + '}';
  }
  throw new TypeError(`Unsupported type in canonical JSON: ${type}`);
}

export function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function actionHash({ tool, target, environment, args }) {
  return sha256(canonicalize({ tool, target, environment, args }));
}

const isObject = (v) => v !== null && typeof v === 'object';

// Lists the paths that differ between two JSON values, capped to keep responses small.
export function diffPaths(before, after, path = '', out = [], limit = 20) {
  if (out.length >= limit) return out;
  if (isObject(before) && isObject(after) && Array.isArray(before) === Array.isArray(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    for (const key of keys) {
      if (out.length >= limit) break;
      const childPath = Array.isArray(before) ? `${path}[${key}]` : path ? `${path}.${key}` : key;
      if (!Object.hasOwn(before, key)) out.push({ path: childPath, change: 'added', after: after[key] });
      else if (!Object.hasOwn(after, key)) out.push({ path: childPath, change: 'removed', before: before[key] });
      else diffPaths(before[key], after[key], childPath, out, limit);
    }
    return out;
  }
  if (canonicalize(before) !== canonicalize(after)) {
    out.push({ path: path || '(root)', change: 'changed', before, after });
  }
  return out;
}
