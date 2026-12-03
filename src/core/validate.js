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

export function validateName(value, field = 'name') {
  const name = typeof value === 'string' ? value.trim() : '';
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

  const action = { tool, target, environment, args };
  if (requireJustification) {
    if (typeof justification !== 'string' || justification.trim().length < 3 || justification.length > 1000) {
      throw bad('justification must explain the action in 3-1000 characters', 'justification');
    }
    action.justification = justification.trim();
  }
  return action;
}
