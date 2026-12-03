// Input validation at the trust boundary. Everything an agent sends is untrusted.
import { canonicalize } from './canonical.js';

export class GateError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const TOOL_RE = /^[A-Za-z0-9_.:\/-]{1,100}$/;
const ENV_RE = /^[A-Za-z0-9_.-]{1,40}$/;
const NAME_RE = /^[A-Za-z0-9 _.@-]{1,64}$/;
export const MAX_ARGS_BYTES = 32 * 1024;

const bad = (message, field) => new GateError(400, 'invalid_input', message, { field });

// Comparable identity: "Gomez  Addams", "gomez-addams" and "Gomez_Addams" are one person.
export function identityKey(name) {
  return name.trim().toLowerCase().replace(/[\s_.\-]+/g, '-');
}

// Control and format characters (bidi overrides, zero-width) let a reviewer misread what they sign.
const INVISIBLE_RE = /[\p{Cc}\p{Cf}]/u;

function findInvisible(value, path, depth = 0) {
  if (depth > 32) return path;
  if (typeof value === 'string') return INVISIBLE_RE.test(value.replace(/[\n\r\t]/g, '')) ? path : null;
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (INVISIBLE_RE.test(k)) return `${path}.${k}`;
      const hit = findInvisible(v, `${path}.${k}`, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

export function validateName(value, field = 'name') {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!NAME_RE.test(name)) {
    throw bad(`${field} must be 1-64 characters: letters, digits, space, _ . @ -`, field);
  }
  return name;
}

export function validateAction(input, { requireJustification = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('Body must be a JSON object', 'body');
  const { tool, target, environment, args, justification } = input;

  if (typeof tool !== 'string' || !TOOL_RE.test(tool)) {
    throw bad('tool must be 1-100 characters: letters, digits, _ . : / -', 'tool');
  }
  if (typeof target !== 'string' || target.trim().length === 0 || target.length > 200) {
    throw bad('target must be a non-empty string of at most 200 characters', 'target');
  }
  if (INVISIBLE_RE.test(target)) throw bad('target must not contain control or invisible formatting characters', 'target');
  if (typeof environment !== 'string' || !ENV_RE.test(environment)) {
    throw bad('environment must be 1-40 characters: letters, digits, _ . -', 'environment');
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw bad('args must be a JSON object (use {} for no arguments)', 'args');
  }
  let size;
  try {
    size = Buffer.byteLength(canonicalize(args), 'utf8');
  } catch (err) {
    throw bad(`args cannot be hashed: ${err.message}`, 'args');
  }
  if (size > MAX_ARGS_BYTES) throw bad(`args must be at most ${MAX_ARGS_BYTES} bytes`, 'args');
  const hidden = findInvisible(args, 'args');
  if (hidden) throw bad(`${hidden} contains control or invisible formatting characters`, 'args');

  const action = { tool, target, environment, args };
  if (requireJustification) {
    if (typeof justification !== 'string' || justification.trim().length < 3 || justification.length > 1000) {
      throw bad('justification must explain the action in 3-1000 characters', 'justification');
    }
    action.justification = justification.trim();
  }
  return action;
}
