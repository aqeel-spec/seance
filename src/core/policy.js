// Risk policy: deterministic rules decide how much human sign-off an action needs.
// When several rules match, the highest risk wins, so the policy fails toward caution.
import { readFileSync } from 'node:fs';
import { canonicalize } from './canonical.js';

export const RISK_LEVELS = ['low', 'medium', 'high', 'critical'];
const MATCH_KEYS = ['tool', 'toolNot', 'environment', 'target', 'args'];

const rank = (risk) => RISK_LEVELS.indexOf(risk);

function compileRegex(source, ruleId, field) {
  if (source === undefined) return null;
  if (typeof source !== 'string') throw new Error(`Policy rule "${ruleId}": match.${field} must be a string`);
  try {
    return new RegExp(source, 'i');
  } catch (err) {
    throw new Error(`Policy rule "${ruleId}": invalid regex in match.${field}: ${err.message}`);
  }
}

export function compilePolicy(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Policy must be a JSON object');
  const defaultRisk = raw.defaultRisk ?? 'medium';
  if (rank(defaultRisk) < 0) throw new Error(`Policy defaultRisk "${defaultRisk}" is not one of ${RISK_LEVELS.join(', ')}`);

  const approvalsRequired = {};
  for (const level of RISK_LEVELS) {
    const n = raw.approvalsRequired?.[level];
    if (!Number.isInteger(n) || n < 0 || n > 5) {
      throw new Error(`Policy approvalsRequired.${level} must be an integer between 0 and 5`);
    }
    approvalsRequired[level] = n;
  }
  if (approvalsRequired.critical < approvalsRequired.high) {
    throw new Error('Policy approvalsRequired.critical must be at least approvalsRequired.high');
  }

  const seenIds = new Set();
  const rules = (raw.rules ?? []).map((rule, i) => {
    const id = rule.id ?? `rule-${i + 1}`;
    if (rank(rule.risk) < 0) throw new Error(`Policy rule "${id}": risk must be one of ${RISK_LEVELS.join(', ')}`);
    if (seenIds.has(id)) throw new Error(`Policy rule id "${id}" is used more than once`);
    seenIds.add(id);
    const match = rule.match ?? {};
    const unknown = Object.keys(match).filter((k) => !MATCH_KEYS.includes(k));
    if (unknown.length) throw new Error(`Policy rule "${id}": unknown match key(s) ${unknown.join(', ')}`);
    const compiled = {
      id,
      risk: rule.risk,
      reason: String(rule.reason ?? id),
      tool: compileRegex(match.tool, id, 'tool'),
      toolNot: compileRegex(match.toolNot, id, 'toolNot'),
      environment: compileRegex(match.environment, id, 'environment'),
      target: compileRegex(match.target, id, 'target'),
      args: compileRegex(match.args, id, 'args'),
    };
    if (!compiled.tool && !compiled.environment && !compiled.target && !compiled.args) {
      throw new Error(`Policy rule "${id}" must match on at least one of tool, environment, target, args`);
    }
    return compiled;
  });

  const minutes = (v, name, fallback) => {
    const n = v ?? fallback;
    if (!Number.isFinite(n) || n <= 0 || n > 7 * 24 * 60) throw new Error(`Policy ${name} must be a positive number of minutes`);
    return n;
  };

  return {
    version: raw.version ?? 1,
    defaultRisk,
    approvalsRequired,
    pendingTtlMinutes: minutes(raw.pendingTtlMinutes, 'pendingTtlMinutes', 60),
    redeemTtlMinutes: minutes(raw.redeemTtlMinutes, 'redeemTtlMinutes', 15),
    rules,
  };
}

export function loadPolicy(file) {
  return compilePolicy(JSON.parse(readFileSync(file, 'utf8')));
}

// "setSecret", "git.push-force" and "Drop Table" all become snake_case words
// ("set_secret", "git_push_force", "drop_table") so rules can use (^|_)word(_|$).
export function normalizeTool(tool) {
  return String(tool)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export function classify(policy, { tool, target, environment, args = {} }) {
  const name = normalizeTool(tool);
  const argText = canonicalize(args);
  const matched = policy.rules.filter(
    (r) =>
      (!r.tool || r.tool.test(name)) &&
      (!r.toolNot || !r.toolNot.test(name)) &&
      (!r.environment || r.environment.test(environment)) &&
      (!r.target || r.target.test(target)) &&
      (!r.args || r.args.test(argText)),
  );
  if (matched.length === 0) {
    return { risk: policy.defaultRisk, reasons: ['No rule matched; default risk applied'], ruleIds: [] };
  }
  const top = Math.max(...matched.map((r) => rank(r.risk)));
  const winners = matched.filter((r) => rank(r.risk) === top);
  return {
    risk: RISK_LEVELS[top],
    reasons: winners.map((r) => r.reason),
    ruleIds: matched.map((r) => r.id),
  };
}

export function describePolicy(policy) {
  return {
    version: policy.version,
    defaultRisk: policy.defaultRisk,
    approvalsRequired: policy.approvalsRequired,
    pendingTtlMinutes: policy.pendingTtlMinutes,
    redeemTtlMinutes: policy.redeemTtlMinutes,
    rules: policy.rules.map((r) => ({ id: r.id, risk: r.risk, reason: r.reason })),
  };
}
