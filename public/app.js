// Séance web UI. Agent-supplied values are always rendered through textContent.
const $ = (sel) => document.querySelector(sel);

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const LUCIDE = {
  inbox: ['<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/>', '<path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>'],
  play: ['<polygon points="6 3 20 12 6 21 6 3"/>'],
  'shield-check': ['<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>', '<path d="m9 12 2 2 4-4"/>'],
  'shield-off': ['<path d="m2 2 20 20"/>', '<path d="M5 5a1 1 0 0 0-1 1v7c0 5 3.5 7.5 7.67 8.94a1 1 0 0 0 .67.01c2.35-.82 4.48-1.97 5.9-3.71"/>', '<path d="M9.309 3.652A12.252 12.252 0 0 0 11.24 2.28a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1v7a9.784 9.784 0 0 1-.08 1.264"/>'],
  'scroll-text': ['<path d="M15 12h-5"/>', '<path d="M15 8h-5"/>', '<path d="M19 17V5a2 2 0 0 0-2-2H4"/>', '<path d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3"/>'],
  'help-circle': ['<circle cx="12" cy="12" r="10"/>', '<path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/>', '<path d="M12 17h.01"/>'],
  'user-check': ['<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/>', '<circle cx="9" cy="7" r="4"/>', '<polyline points="16 11 18 13 22 9"/>'],
  clock: ['<circle cx="12" cy="12" r="10"/>', '<polyline points="12 6 12 12 16 14"/>'],
  flame: ['<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>'],
  bot: ['<path d="M12 8V4H8"/>', '<rect width="16" height="12" x="4" y="8" rx="2"/>', '<path d="M2 14h2"/>', '<path d="M20 14h2"/>', '<path d="M15 13v2"/>', '<path d="M9 13v2"/>'],
  scale: ['<path d="m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z"/>', '<path d="m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z"/>', '<path d="M7 21h10"/>', '<path d="M12 3v18"/>', '<path d="M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2"/>'],
  check: ['<path d="M20 6 9 17l-5-5"/>'],
  'check-circle-2': ['<circle cx="12" cy="12" r="10"/>', '<path d="m9 12 2 2 4-4"/>'],
  'loader-2': ['<path d="M21 12a9 9 0 1 1-6.219-8.56"/>'],
  ban: ['<circle cx="12" cy="12" r="10"/>', '<path d="m4.9 4.9 14.2 14.2"/>'],
  'x-circle': ['<circle cx="12" cy="12" r="10"/>', '<path d="m15 9-6 6"/>', '<path d="m9 9 6 6"/>'],
  lock: ['<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/>', '<path d="M7 11V7a5 5 0 0 1 10 0v4"/>'],
  'file-check-2': ['<path d="M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4"/>', '<path d="M14 2v4a2 2 0 0 0 2 2h4"/>', '<path d="m3 15 2 2 4-4"/>'],
  info: ['<circle cx="12" cy="12" r="10"/>', '<path d="M12 16v-4"/>', '<path d="M12 8h.01"/>'],
  'alert-triangle': ['<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/>', '<path d="M12 9v4"/>', '<path d="M12 17h.01"/>'],
  key: ['<path d="m21 2-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4"/>'],
};

function lucide(name, extraClass = '') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', `lucide ${extraClass}`.trim());
  const shapes = LUCIDE[name] || LUCIDE.info;
  for (const snippet of shapes) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<svg xmlns="${SVG_NS}">${snippet}</svg>`, 'image/svg+xml');
    if (doc.documentElement.firstChild) svg.append(document.importNode(doc.documentElement.firstChild, true));
  }
  return svg;
}

function hydrateIcons() {
  for (const el of document.querySelectorAll('[data-lucide]')) {
    const name = el.getAttribute('data-lucide');
    el.replaceChildren(lucide(name));
  }
}

const OMENS = {
  low: { label: 'Whisper · Low', hint: 'Read-only or low-impact action' },
  medium: { label: 'Murmur · Medium', hint: 'Policy-approved and fully logged' },
  high: { label: 'Howl · High', hint: 'One human signature required' },
  critical: { label: 'Banshee · Critical', hint: 'Two different humans required' },
};
const STATUS_LABEL = {
  pending: 'Waiting for you',
  approved: 'Approved · waiting to run',
  redeemed: 'Executed once',
  rejected: 'Blocked by human',
  expired: 'Permission expired',
  broken: 'Blocked · action changed',
};
const EVENT_LABEL = {
  'pact.requested': 'requested', 'pact.signed': 'signed', 'pact.sealed': 'approved',
  'pact.rejected': 'rejected', 'pact.redeemed': 'executed', 'pact.broken': 'blocked', 'pact.expired': 'expired',
};
const RISK_RANK = { critical: 4, high: 3, medium: 2, low: 1 };
const state = { config: null, pacts: [], tab: 'pending', decision: null, redeeming: null, auth: 'unknown' };

// ---------- identity and API ----------
const nameInput = $('#reviewer-name');
const keyInput = $('#reviewer-key');
nameInput.value = sessionStorage.getItem('seance.reviewer') || '';
keyInput.value = sessionStorage.getItem('seance.key') || '';
nameInput.addEventListener('input', () => sessionStorage.setItem('seance.reviewer', nameInput.value.trim()));
keyInput.addEventListener('change', () => {
  sessionStorage.setItem('seance.key', keyInput.value.trim());
  refresh();
});

function headers(role, agentName) {
  const result = { 'content-type': 'application/json' };
  if (role === 'agent') {
    result['x-seance-agent-key'] = state.config?.demoKeys?.agent || '';
    if (agentName) result['x-seance-agent'] = agentName;
  } else result['x-seance-reviewer-key'] = keyInput.value.trim();
  return result;
}

async function api(path, { method = 'GET', body, role = 'reviewer', agentName } = {}) {
  const response = await fetch(path, {
    method,
    headers: headers(role, agentName),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data?.error?.message || `Request failed (${response.status})`);
    error.code = data?.error?.code;
    error.details = data?.error?.details;
    error.status = response.status;
    throw error;
  }
  return data;
}

function toast(message, bad = false) {
  const el = h('div', { class: `toast${bad ? ' bad' : ''}`, role: 'status', text: message });
  document.body.append(el);
  setTimeout(() => el.remove(), 4200);
}

// ---------- formatting ----------
const short = (hash) => `${hash.slice(0, 10)}…${hash.slice(-6)}`;
const time = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const relativeTime = (iso) => {
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(iso)) / 60000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / 1440)}d ago`;
};
function remaining(iso) {
  const ms = new Date(iso) - Date.now();
  if (ms <= 0) return 'now';
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.floor((ms % 60000) / 1000);
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}
const showValue = (value) => (value === undefined ? '(none)' : JSON.stringify(value));
const humanTool = (tool) => tool.replace(/[_.:/-]+/g, ' ');
const initials = (name) => name.split(/[\s_.-]+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || 'AI';
const isProduction = (environment) => /(^|[_.-])(prod|prd|production|live)([_.-]|$)|^prod/i.test(environment);

// ---------- overview ----------
function renderOverview(groups) {
  const agents = new Set(state.pacts.map((p) => p.requestedBy));
  const critical = groups.pending.filter((p) => p.risk === 'critical').length;
  const protectedCount = state.pacts.filter((p) => p.status !== 'pending').length;
  const autoProtected = state.pacts.filter((p) => p.approvalsRequired === 0).length;
  const executed = state.pacts.filter((p) => p.status === 'redeemed').length;

  $('#metric-pending').textContent = groups.pending.length;
  $('#metric-critical').textContent = critical;
  $('#metric-agents').textContent = agents.size;
  $('#metric-protected').textContent = protectedCount;
  $('#flow-agent-count').textContent = agents.size;
  $('#flow-policy-count').textContent = autoProtected;
  $('#flow-review-count').textContent = groups.pending.length;
  $('#flow-executed-count').textContent = executed;
  $('.attention-metric').classList.toggle('has-attention', groups.pending.length > 0);
  $('#metric-pending-note').textContent = groups.pending.length ? `${critical || 'No'} critical ${critical === 1 ? 'request' : 'requests'}` : 'Nothing waiting on you';

  const reviewNow = $('#review-now');
  reviewNow.hidden = groups.pending.length === 0;
  reviewNow.textContent = groups.pending.length === 1 ? 'Review 1 action now' : `Review ${groups.pending.length} actions now`;

  if (state.auth === 'needs-key') {
    reviewNow.hidden = true;
    $('#attention-title').textContent = 'Sign in to open the command center';
    $('#attention-detail').textContent = 'Enter your reviewer key in the left panel. Until then Séance cannot show what the agents are asking for.';
  } else if (groups.pending.length) {
    const mostUrgent = groups.pending[0];
    $('#attention-title').textContent = `${groups.pending.length} ${groups.pending.length === 1 ? 'action needs' : 'actions need'} your judgment`;
    $('#attention-detail').textContent = `${mostUrgent.requestedBy} wants to ${humanTool(mostUrgent.tool)} on ${mostUrgent.target}. Séance has paused the action until you decide.`;
  } else {
    $('#attention-title').textContent = 'All sensitive actions are accounted for';
    $('#attention-detail').textContent = 'Nothing is waiting on you. Séance is still watching every agent request and preserving every decision.';
  }

  const recent = state.pacts.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 4);
  const list = $('#activity-list');
  if (!recent.length) {
    list.replaceChildren(h('div', { class: 'activity-item' }, h('span', { class: 'activity-dot', text: '—' }), h('div', {}, h('b', { text: 'No agent signals yet' }), h('small', { text: 'Connect an agent or load the demo scenario.' }))));
    return;
  }
  list.replaceChildren(...recent.map((p) =>
    h('div', { class: 'activity-item' },
      h('span', { class: 'activity-dot', text: initials(p.requestedBy) }),
      h('div', {}, h('b', { text: p.tool }), h('small', { text: `${p.requestedBy} · ${STATUS_LABEL[p.status]}` })),
      h('span', { class: 'activity-time', text: relativeTime(p.createdAt) }),
    ),
  ));
}

// ---------- pact cards (compact hierarchy: essential info visible, deep details tucked) ----------
const RISK_ICON = { low: 'shield-check', medium: 'info', high: 'alert-triangle', critical: 'flame' };

function pactCard(pact) {
  const omen = OMENS[pact.risk];
  const open = pact.status === 'pending' || pact.status === 'approved';
  const approvalTotal = Math.max(pact.approvalsRequired, pact.approvals.length);
  const percentage = pact.approvalsRequired === 0 ? 100 : Math.min(100, Math.round((pact.approvals.length / pact.approvalsRequired) * 100));
  const progressClass = percentage === 100 ? 'progress-100' : percentage >= 50 ? 'progress-50' : 'progress-0';

  const signatures = [];
  for (let i = 0; i < approvalTotal; i++) {
    const approval = pact.approvals[i];
    signatures.push(approval
      ? h('span', { class: 'sig', 'data-tip': approval.note || `Signed at ${time(approval.at)}`, text: `✓ ${approval.reviewer}` })
      : h('span', { class: 'sig empty-slot', text: `Signature ${i + 1} needed` }));
  }
  if (pact.approvalsRequired === 0) signatures.push(h('span', { class: 'sig', text: '✓ Policy approved' }));

  const actions = [];
  if (pact.status === 'pending') {
    actions.push(h('button', { type: 'button', class: 'approve', onclick: () => openDecision(pact, 'approve') },
      lucide('check-circle-2'), pact.approvalsRequired > 1 ? 'Add my approval' : 'Approve exact action'));
    actions.push(h('button', { type: 'button', class: 'danger', onclick: () => openDecision(pact, 'reject') },
      lucide('ban'), 'Block'));
  }
  if (['approved', 'redeemed', 'broken', 'rejected'].includes(pact.status)) {
    actions.push(h('button', { type: 'button', class: 'ghost proof', onclick: () => openProof(pact) },
      lucide('file-check-2'), 'View proof'));
  }
  if (pact.status === 'approved' && state.config?.demoMode) {
    actions.push(h('button', { type: 'button', class: 'secondary-button', onclick: () => openRedeem(pact) },
      lucide('lock'), 'Test lock'));
  }

  const argKeys = Object.keys(pact.args || {});
  const argPreview = argKeys.length
    ? argKeys.slice(0, 3).map((k) => `${k}: ${JSON.stringify(pact.args[k])}`).join(' · ') + (argKeys.length > 3 ? ` (+${argKeys.length - 3})` : '')
    : 'No arguments';

  return h('article', { class: `pact risk-${pact.risk}`, 'aria-label': `${pact.tool} on ${pact.target}`, dataset: { pactId: pact.id } },
    h('div', { class: 'pact-top' },
      h('span', { class: 'omen', 'data-tip': omen.hint }, lucide(RISK_ICON[pact.risk] || 'info'), omen.label),
      h('span', { class: `status ${pact.status}`, text: STATUS_LABEL[pact.status] }),
    ),
    h('div', { class: 'action-summary' },
      h('div', { class: 'action-head-row' },
        h('code', { class: 'action-tool', text: pact.tool }),
        h('span', { class: 'agent-pill', 'data-tip': `Requested by ${pact.requestedBy}` }, lucide('bot'), pact.requestedBy),
      ),
      h('p', { class: 'target-line' },
        pact.target,
        h('span', { class: `env${isProduction(pact.environment) ? ' prod' : ''}`, 'data-tip': isProduction(pact.environment) ? 'Production environment' : 'Non-production environment', text: pact.environment }),
      ),
      h('p', { class: 'arg-preview', text: argPreview }),
    ),
    h('p', { class: 'why' }, pact.justification),
    h('div', { class: 'pact-meta-bar' },
      h('span', { class: 'meta-pill', 'data-tip': `Why Séance paused it: ${pact.riskReasons.join('; ')}` }, lucide('info'), pact.riskReasons[0] || 'Policy gate'),
      open
        ? h('span', { class: 'meta-timer', 'data-tip': pact.status === 'pending' ? 'Decision window remaining' : 'Execution window remaining' }, lucide('clock'), h('span', { dataset: { expires: pact.expiresAt }, text: remaining(pact.expiresAt) }))
        : h('span', { class: 'meta-timer', text: pact.closedAt ? time(pact.closedAt) : 'Closed' }),
    ),
    h('div', { class: 'approval-progress' },
      h('div', { class: 'progress-copy' }, h('span', { text: 'Signatures' }), h('b', { text: `${pact.approvals.length}/${pact.approvalsRequired || 'policy'}` })),
      h('div', { class: 'progress-track' }, h('span', { class: `progress-fill ${progressClass}` })),
      h('div', { class: 'signatures', 'aria-label': 'Approval signatures' }, signatures),
    ),
    pact.rejection ? h('p', { class: 'breach' }, h('b', { text: `Blocked by ${pact.rejection.reviewer}: ` }), pact.rejection.note) : null,
    pact.breach ? h('div', { class: 'breach' }, h('b', { text: 'Séance stopped a changed action:' }), h('ul', {}, pact.breach.changes.map((change) => h('li', { text: `${change.path}: ${showValue(change.before)} → ${showValue(change.after)}` })))) : null,
    h('details', { class: 'compact-details' },
      h('summary', {}, 'Inspect payload & fingerprint'),
      h('div', { class: 'details-meta' },
        h('span', { text: `Requested ${time(pact.createdAt)}` }),
        h('span', { class: 'mono', 'data-tip': pact.actionHash, text: `SHA-256 ${short(pact.actionHash)}` }),
      ),
      h('pre', { text: JSON.stringify({ tool: pact.tool, target: pact.target, environment: pact.environment, args: pact.args }, null, 2) }),
    ),
    actions.length ? h('div', { class: 'pact-actions' }, actions) : null,
  );
}

function signInCard() {
  const secure = state.config && !state.config.demoMode;
  return h('div', { class: 'empty' },
    h('span', { class: 'empty-icon', text: '⚿' }),
    h('h3', { text: 'Sign in to open the command center' }),
    h('p', { text: secure
      ? 'This gate uses named keys. Paste your reviewer key in the left panel. It is the value after your name in SEANCE_REVIEWER_KEYS in the .env file.'
      : 'Enter a reviewer key in the left panel to see the review queue.' }),
    h('button', { type: 'button', onclick: () => keyInput.focus() }, 'Enter reviewer key'),
  );
}

function emptyState(kind) {
  if (state.auth === 'needs-key') return signInCard();
  const copy = {
    pending: ['You are all caught up', 'No agent action needs your decision. New sensitive requests will appear here immediately.'],
    sealed: ['No protected actions yet', 'Actions approved by policy or a human will appear here with their execution status.'],
    closed: ['No actions have been stopped', 'Rejected, expired, or changed requests will appear here as proof that the boundary held.'],
  }[kind];
  return h('div', { class: 'empty' },
    h('span', { class: 'empty-icon', text: kind === 'pending' ? '✓' : '○' }),
    h('h3', { text: copy[0] }), h('p', { text: copy[1] }),
    kind === 'pending'
      ? h('div', { class: 'empty-actions' },
        h('button', { type: 'button', onclick: () => activateTab($('#tab-run')) }, 'Test with AI agents'),
        state.config?.demoMode ? h('button', { type: 'button', class: 'ghost', onclick: summon }, 'Load demo scenario') : null)
      : null,
  );
}

function renderLists() {
  const groups = {
    pending: state.pacts.filter((p) => p.status === 'pending').sort((a, b) => RISK_RANK[b.risk] - RISK_RANK[a.risk] || a.createdAt.localeCompare(b.createdAt)),
    sealed: state.pacts.filter((p) => p.status === 'approved' || p.status === 'redeemed').sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    closed: state.pacts.filter((p) => ['rejected', 'expired', 'broken'].includes(p.status)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  };
  for (const [kind, list] of Object.entries(groups)) {
    $(`#count-${kind}`).textContent = list.length;
    $(`#list-${kind}`).replaceChildren(...(list.length ? list.map(pactCard) : [emptyState(kind)]));
  }
  renderOverview(groups);
}

// ---------- ledger ----------
async function renderLedger() {
  const data = await api('/api/ledger?limit=200');
  const rows = data.events.map((event) => h('tr', {},
    h('td', { class: 'mono', text: event.seq }), h('td', { text: time(event.at) }),
    h('td', {}, h('span', { class: `etype ${event.type.replace('.', '-')}`, text: EVENT_LABEL[event.type] || event.type })),
    h('td', { text: event.actor }), h('td', { class: 'mono', title: event.pactId || '', text: event.pactId ? event.pactId.slice(5, 13) : '—' }),
    h('td', { class: 'mono', title: event.hash, text: short(event.hash) }),
  ));
  $('#ledger-rows').replaceChildren(...(rows.length ? rows : [h('tr', {}, h('td', { colspan: 6, class: 'muted', text: 'No audit events yet.' }))]));
}

async function verifyLedger(showDetail = false) {
  const badge = $('#ledger-badge');
  try {
    const result = await api('/api/ledger/verify');
    badge.classList.toggle('ok', result.ok);
    badge.classList.toggle('bad', !result.ok);
    $('#ledger-badge-text').textContent = result.ok ? `Audit trail verified · ${result.length} events` : `Audit trail broken at #${result.brokenAt}`;
    if (showDetail) {
      const out = $('#verify-result');
      out.className = `verify ${result.ok ? 'ok' : 'bad'}`;
      out.textContent = result.ok ? `Verified. All ${result.length} events link correctly. Head hash: ${result.length ? result.headHash : '(empty)'}` : `Chain broken at event #${result.brokenAt}: ${result.reason}`;
    }
  } catch (error) {
    badge.classList.remove('ok', 'bad');
    $('#ledger-badge-text').textContent = error.status === 401 ? 'Enter your reviewer key' : 'Audit trail unavailable';
  }
}

// ---------- data ----------
let refreshTimer = null;
function scheduleRefresh() { clearTimeout(refreshTimer); refreshTimer = setTimeout(refresh, 150); }
// In secure mode the reviewer's name comes from their key. Show it and stop it being edited.
let boundFor = null;
async function bindIdentity() {
  const key = keyInput.value.trim();
  if (boundFor === key) return;
  boundFor = key;
  try {
    const who = await api('/api/whoami');
    const bound = who.role === 'reviewer' && who.name;
    if (bound) {
      nameInput.value = who.name;
      sessionStorage.setItem('seance.reviewer', who.name);
    }
    nameInput.readOnly = Boolean(bound);
    nameInput.title = bound ? 'Your name comes from your reviewer key' : '';
  } catch {
    boundFor = null;
  }
}

async function refresh() {
  try {
    const data = await api('/api/pacts');
    state.pacts = data.pacts;
    state.auth = 'ok';
    $('#identity-status').textContent = '';
    bindIdentity();
    renderLists();
    verifyLedger();
    refreshRuns();
    renderLedger().catch(() => {});
  } catch (error) {
    state.pacts = [];
    state.auth = error.status === 401 ? 'needs-key' : 'error';
    if (state.auth === 'needs-key' && state.config && !state.config.demoMode && keyInput.value) {
      // A key left over from another session (for example the demo key) is useless here; clear it.
      keyInput.value = '';
      sessionStorage.removeItem('seance.key');
      boundFor = null;
      nameInput.readOnly = false;
    }
    renderLists();
    $('#identity-status').textContent = error.status === 401 ? 'That key was not recognised. Enter a valid reviewer key.' : `Cannot reach Séance: ${error.message}`;
    verifyLedger();
    state.orchestrator = null;
    state.runs = [];
    renderRun();
  }
}
async function summon() {
  try {
    const { pacts } = await api('/api/demo/summon', { method: 'POST', body: {} });
    toast(`${pacts.length} realistic agent requests loaded. Review what needs you; policy handled the rest.`);
    await refresh();
  } catch (error) { toast(error.message, true); }
}

// ---------- decisions ----------
const decisionDialog = $('#decision-dialog');
function openDecision(pact, decision) {
  state.decision = { pact, decision };
  $('#decision-title').textContent = decision === 'approve' ? `Approve ${humanTool(pact.tool)}` : `Block ${humanTool(pact.tool)}`;
  $('#decision-hash').textContent = pact.actionHash;
  $('#note-required').textContent = decision === 'reject' ? '(required)' : '(optional)';
  $('#decision-note').value = '';
  $('#decision-error').textContent = '';
  const submit = $('#decision-submit');
  submit.textContent = decision === 'approve' ? 'Approve exact action' : 'Block this action';
  submit.className = decision === 'approve' ? '' : 'danger';
  decisionDialog.showModal();
  $('#decision-note').focus();
}

$('#decision-form').addEventListener('submit', async (event) => {
  if (event.submitter?.value !== 'confirm') return;
  event.preventDefault();
  const { pact, decision } = state.decision;
  const submit = $('#decision-submit');
  submit.disabled = true;
  try {
    const { pact: updated } = await api(`/api/pacts/${pact.id}/decision`, { method: 'POST', body: { decision, reviewer: nameInput.value.trim(), note: $('#decision-note').value } });
    decisionDialog.close();
    toast(updated.status === 'approved' ? 'Approved. The agent may run this exact action once.' : updated.status === 'rejected' ? 'Blocked. The agent cannot run this action.' : `Your approval is recorded. ${updated.approvalsRequired - updated.approvals.length} more signature needed.`);
    await refresh();
  } catch (error) { $('#decision-error').textContent = error.message; }
  finally { submit.disabled = false; }
});

// ---------- proof receipt ----------
const proofDialog = $('#proof-dialog');
let proofText = '';
async function openProof(pact) {
  try {
    const receipt = await api(`/api/pacts/${pact.id}/receipt`);
    proofText = JSON.stringify(receipt, null, 2);
    $('#proof-json').textContent = proofText;
    $('#proof-summary').textContent = `${receipt.chain.events.length} ledger events from #${receipt.chain.fromSeq} to head #${receipt.chain.headSeq}. Raw arguments are not included.`;
    $('#proof-copied').textContent = '';
    proofDialog.showModal();
  } catch (error) { toast(error.message, true); }
}
$('#proof-copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(proofText);
    $('#proof-copied').textContent = 'Copied. Save it as receipt.json, then run: node scripts/verify-receipt.js receipt.json';
  } catch { $('#proof-copied').textContent = 'Copy failed. Select the text and copy it manually.'; }
});

const redeemDialog = $('#redeem-dialog');
function openRedeem(pact) {
  state.redeeming = pact;
  $('#redeem-json').value = JSON.stringify({ tool: pact.tool, target: pact.target, environment: pact.environment, args: pact.args }, null, 2);
  $('#redeem-result').textContent = '';
  $('#redeem-result').className = '';
  $('#redeem-submit').disabled = false;
  redeemDialog.showModal();
}
$('#redeem-form').addEventListener('submit', async (event) => {
  if (event.submitter?.value !== 'confirm') return;
  event.preventDefault();
  const out = $('#redeem-result');
  let action;
  try { action = JSON.parse($('#redeem-json').value); }
  catch { out.className = 'bad'; out.textContent = 'The action is not valid JSON.'; return; }
  $('#redeem-submit').disabled = true;
  try {
    await api(`/api/pacts/${state.redeeming.id}/redeem`, { method: 'POST', body: action, role: 'agent', agentName: state.redeeming.requestedBy });
    out.className = 'ok';
    out.textContent = 'Exact match. This action is authorized once, and the pact is now spent.';
  } catch (error) {
    out.className = 'bad';
    const changes = error.details?.changes?.map((change) => `  ${change.path}: ${showValue(change.before)} → ${showValue(change.after)}`).join('\n');
    out.textContent = changes ? `${error.message}\nChanged fields:\n${changes}` : error.message;
  }
  refresh();
});

// ---------- live agent run ----------
const AGENT_LABEL = {
  planner: 'planner',
  'release-agent': 'release-agent',
  'qa-agent': 'qa-agent',
  'audit-agent': 'audit-agent',
  human: 'human reviewer',
  adapter: 'protected adapter',
};
const STEP_STATE = {
  running: ['…', 'Working'],
  waiting: ['⏳', 'Needs you'],
  done: ['✓', 'Done'],
  blocked: ['⛔', 'Blocked by Séance'],
  failed: ['✗', 'Failed'],
  skipped: ['–', 'Skipped'],
};
const RUN_STATUS = { running: 'Running', waiting_human: 'Waiting for you', completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled' };
const RUN_OUTCOME = {
  executed_once: 'The exact approved action ran once. Every other attempt was refused.',
  stopped_rejected: 'A human blocked the action. Nothing was executed.',
  stopped_expired: 'The approval window expired. Nothing was executed.',
  stopped_by_qa: 'The QA agent rejected the proposal before it reached a human.',
};
state.orchestrator = null;
state.runs = [];

function fillSelect(select, options, preferred) {
  const previous = select.value;
  select.replaceChildren(...options.map((o) =>
    h('option', { value: o.id, disabled: !o.available, title: o.reason || '' }, o.available ? o.label : `${o.label} (unavailable)`)));
  const pick = [previous, preferred].find((v) => options.some((o) => o.id === v && o.available)) ?? options.find((o) => o.available)?.id;
  if (pick) select.value = pick;
}

function renderRunConfig() {
  const cfg = state.orchestrator;
  const note = $('#run-config-note');
  const start = $('#run-start');
  const customBox = $('#custom-llm-fields');
  if (!cfg) {
    note.textContent = 'Enter a reviewer key to load the orchestrator.';
    note.classList.remove('warn');
    if (customBox) customBox.hidden = true;
    start.disabled = true;
    return;
  }
  const preferredProvider = cfg.providers.find((p) => p.id === 'live' && p.available)?.id ?? 'scripted';
  fillSelect($('#run-engine'), cfg.engines, cfg.defaultEngine);
  fillSelect($('#run-provider'), cfg.providers, preferredProvider);
  const engine = cfg.engines.find((e) => e.id === $('#run-engine').value);
  const provider = cfg.providers.find((p) => p.id === $('#run-provider').value);
  if (customBox) customBox.hidden = provider?.id !== 'custom';

  const selectedIssue = !cfg.enabled ? cfg.reason : !engine?.available ? engine?.reason : !provider?.available ? provider?.reason : null;
  if (selectedIssue) {
    note.textContent = selectedIssue;
    note.classList.add('warn');
  } else if (provider?.id === 'live' && provider.models) {
    note.replaceChildren(
      lucide('check-circle-2'),
      document.createTextNode(' Ready · Live Bedrock role models active '),
      h('span', {
        class: 'info-tip',
        'data-tip': `Planner: ${provider.models.planner} | Release: ${provider.models.release} | QA: ${provider.models.qa}`,
      }, lucide('info')),
    );
    note.classList.remove('warn');
  } else if (provider?.id === 'custom') {
    note.textContent = 'Custom LLM: endpoint, model, and key run in memory for this run only.';
    note.classList.remove('warn');
  } else {
    note.textContent = 'Scripted mode: fixed replies, real gate, real keys, and real ledger.';
    note.classList.remove('warn');
  }
  const active = state.runs[0] && ['running', 'waiting_human'].includes(state.runs[0].status);
  start.disabled = !cfg.enabled || !engine?.available || !provider?.available || active;
  $('#run-cancel').hidden = !active;
}

const STEP_ICON = { running: 'loader-2', waiting: 'clock', done: 'check', blocked: 'ban', failed: 'x-circle', skipped: 'ban' };

function formatElapsed(startedAt, endedAt) {
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start)) return '';
  const end = endedAt ? Date.parse(endedAt) : Date.now();
  return `${Math.max(0, (end - start) / 1000).toFixed(1)}s`;
}

function stepCard(step, waitingPact) {
  const [, label] = STEP_STATE[step.status] ?? ['?', step.status];
  const agent = AGENT_LABEL[step.agent] ?? step.agent;
  const chipClass = step.agent === 'human' ? ' human' : step.agent === 'adapter' ? ' adapter' : '';
  const d = step.data ?? {};
  const extras = [];
  if (d.plan?.steps) extras.push(h('ol', { class: 'step-list' }, d.plan.steps.map((s) => h('li', {}, h('b', { text: `${s.owner}: ` }), s.task))));
  if (d.action) extras.push(h('pre', { text: JSON.stringify(d.action, null, 2) }));
  if (d.qa) extras.push(h('ul', { class: 'step-list' }, [...d.qa.risks.map((r) => h('li', {}, h('b', { text: 'Risk: ' }), r)), ...d.qa.checks.map((c) => h('li', {}, h('b', { text: 'Check: ' }), c))]));
  if (d.riskReasons) extras.push(h('span', { class: 'step-meta', text: `pact ${d.pactId.slice(5, 13)} · ${d.riskReasons.join('; ')}` }));
  if (d.injected) extras.push(h('span', { class: 'step-meta', text: 'Simulated drift test by orchestrator.' }));
  const meta = [d.model && d.model !== 'scripted' ? d.model : null, d.tokens ? `${d.tokens} tok` : null].filter(Boolean);

  const durationEl = step.status === 'running' || step.status === 'waiting'
    ? h('span', { class: 'step-timer live', dataset: { elapsed: step.startedAt }, text: formatElapsed(step.startedAt, null) })
    : step.endedAt
      ? h('span', { class: 'step-timer', text: d.latencyMs ? `${(d.latencyMs / 1000).toFixed(1)}s` : formatElapsed(step.startedAt, step.endedAt) })
      : null;

  const inlineDecision = step.status === 'waiting' && waitingPact
    ? h('div', { class: 'step-inline-actions' },
      h('button', { type: 'button', class: 'quick-approve', onclick: () => openDecision(waitingPact, 'approve') }, lucide('check-circle-2'), 'Approve exact action'),
      h('button', { type: 'button', class: 'danger', onclick: () => openDecision(waitingPact, 'reject') }, lucide('ban'), 'Block'),
      h('span', { class: 'step-meta', text: `${waitingPact.tool} → ${waitingPact.target} (${waitingPact.environment})` }),
    )
    : null;

  const moreInfo = (extras.length || meta.length)
    ? h('details', { class: 'step-more' },
      h('summary', {}, meta.length ? `Output & telemetry (${meta.join(' · ')})` : 'View step details'),
      extras,
    )
    : null;

  return h('li', { class: `run-step ${step.status}` },
    h('span', { class: 'step-icon', 'aria-hidden': 'true' }, lucide(STEP_ICON[step.status] || 'info', step.status === 'running' ? 'spin' : '')),
    h('div', { class: 'step-body' },
      h('div', { class: 'step-head' },
        h('span', { class: `agent-chip${chipClass}`, text: agent }),
        h('b', { text: step.title }),
        durationEl,
        h('span', { class: 'step-state', text: label }),
      ),
      step.detail ? h('p', { class: 'step-detail', text: step.detail }) : null,
      inlineDecision,
      moreInfo,
    ),
  );
}

function renderRun() {
  const run = state.runs[0];
  const view = $('#run-view');
  $('#count-run').textContent = run ? (run.status === 'waiting_human' ? '!' : run.steps.length) : '–';
  if (!run) {
    view.replaceChildren(h('div', { class: 'run-empty' },
      h('h3', { text: 'No run yet' }),
      h('p', { text: 'Start a run to watch live AI agents plan, hit the approval gate, and get blocked when trying to misuse an approval.' })));
    renderRunConfig();
    return;
  }
  const badges = [
    h('span', { class: 'badge', text: run.engineLabel }),
    h('span', { class: `badge ${run.provider.live ? 'live' : 'scripted'}`, text: run.provider.label }),
  ];
  const summary = h('div', { class: 'run-summary' },
    h('div', {},
      h('div', { class: 'run-status-row' },
        h('span', { class: `run-status ${run.status}`, text: RUN_STATUS[run.status] ?? run.status }),
        run.finishedAt
          ? h('span', { class: 'step-timer', text: `Total ${formatElapsed(run.createdAt, run.finishedAt)}` })
          : h('span', { class: 'step-timer live', dataset: { elapsed: run.createdAt }, text: formatElapsed(run.createdAt, null) }),
      ),
      h('h3', { text: run.goal }),
      h('p', { text: run.error ? `Stopped: ${run.error}` : RUN_OUTCOME[run.outcome] ?? `Started by ${run.startedBy} · ${time(run.createdAt)}` })),
    h('div', { class: 'run-badges' }, badges));

  const activeStep = run.steps.findLast((s) => s.status === 'running' || s.status === 'waiting');
  const liveBar = (run.status === 'running' || run.status === 'waiting_human')
    ? h('div', { class: `run-live-bar ${run.status}`, role: 'status' },
      lucide(run.status === 'running' ? 'loader-2' : 'clock', run.status === 'running' ? 'spin' : ''),
      h('span', { class: 'live-bar-copy' },
        h('b', { text: run.status === 'running' ? `Working: ${activeStep?.title || 'Starting agents…'}` : 'Waiting for your popup decision' }),
        h('small', { text: `Step ${run.steps.length}` }),
      ),
      h('span', { class: 'step-timer live', dataset: { elapsed: activeStep?.startedAt || run.createdAt }, text: formatElapsed(activeStep?.startedAt || run.createdAt, null) }),
    )
    : null;

  const waitingPact = run.waitingFor ? state.pacts.find((p) => p.id === run.waitingFor && p.status === 'pending') : null;
  const callout = run.status === 'waiting_human'
    ? h('div', { class: 'run-callout' },
      h('div', {}, h('b', { text: 'Your decision is needed' }), h('span', { text: 'Approve or block via popup right here—no extra navigation.' })),
      h('div', { class: 'callout-actions' },
        h('button', { type: 'button', onclick: () => activateTab($('#tab-pending')) }, 'Review in queue'),
        waitingPact ? h('button', { type: 'button', class: 'quick-approve', onclick: () => openDecision(waitingPact, 'approve') }, lucide('check-circle-2'), 'Quick approve') : null,
        waitingPact ? h('button', { type: 'button', class: 'danger', onclick: () => openDecision(waitingPact, 'reject') }, lucide('ban'), 'Block') : null))
    : null;
  const artifact = run.artifact
    ? h('div', { class: 'artifact-card' },
      h('b', {}, lucide('file-check-2'), ' Evidence: one demo release plan written'),
      h('span', { text: `${run.artifact.name} · ${run.artifact.bytes} bytes · pact ${run.artifact.pactId.slice(5, 13)}` }),
      h('code', { 'data-tip': 'SHA-256 checksum of the written artifact', text: `sha256 ${run.artifact.checksum}` }),
      h('span', { text: 'Written by the protected adapter after exact redemption. No service was deployed.' }))
    : null;
  view.replaceChildren(summary, liveBar ?? '', callout ?? '', h('ol', { class: 'run-steps' }, run.steps.map((s) => stepCard(s, waitingPact))), artifact ?? '');
  renderRunConfig();
}

async function refreshRuns() {
  try {
    if (!state.orchestrator) state.orchestrator = await api('/api/orchestrator');
    state.runs = (await api('/api/runs')).runs;
  } catch {
    state.orchestrator = null;
    state.runs = [];
  }
  renderRun();
}

$('#run-engine').addEventListener('change', renderRunConfig);
$('#run-provider').addEventListener('change', renderRunConfig);
$('#custom-kind').addEventListener('change', () => {
  const kind = $('#custom-kind').value;
  if (kind === 'bedrock_mantle') {
    if (!$('#custom-base-url').value || $('#custom-base-url').value.includes('openai.com')) {
      $('#custom-base-url').value = 'https://bedrock-mantle.us-east-1.api.aws';
    }
    if (!$('#custom-model').value || $('#custom-model').value === 'gpt-4o-mini') {
      $('#custom-model').value = 'mistral.mistral-large-3-675b-instruct';
    }
  } else {
    if (!$('#custom-base-url').value || $('#custom-base-url').value.includes('bedrock-mantle')) {
      $('#custom-base-url').value = 'https://api.openai.com/v1';
    }
    if (!$('#custom-model').value || $('#custom-model').value.startsWith('mistral.')) {
      $('#custom-model').value = 'gpt-4o-mini';
    }
  }
});
$('#run-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#run-error').textContent = '';
  $('#run-start').disabled = true;
  try {
    const provider = $('#run-provider').value;
    const payload = {
      goal: $('#run-goal').value,
      engine: $('#run-engine').value,
      provider,
      includeDriftTest: $('#run-drift').checked,
      reviewer: nameInput.value.trim(),
    };
    if (provider === 'custom') {
      payload.customProvider = {
        kind: $('#custom-kind').value,
        baseUrl: $('#custom-base-url').value,
        model: $('#custom-model').value,
        apiKey: $('#custom-api-key').value,
      };
    }
    const { run } = await api('/api/runs', {
      method: 'POST',
      body: payload,
    });
    state.runs = [run, ...state.runs];
    renderRun();
    toast('Run started. The agents are planning; you will be asked to approve.');
  } catch (error) {
    $('#run-error').textContent = error.message;
    renderRunConfig();
  }
});
$('#run-cancel').addEventListener('click', async () => {
  const run = state.runs[0];
  if (!run) return;
  try {
    await api(`/api/runs/${run.id}/cancel`, { method: 'POST', body: { reviewer: nameInput.value.trim() } });
    toast('Cancel requested. The run stops at its next step.');
  } catch (error) { toast(error.message, true); }
});

// ---------- navigation (unified dashboard: jump & focus without hiding panels) ----------
const tabButtons = [...document.querySelectorAll('[role="tab"]')];

function activateTab(button, { scroll = true } = {}) {
  state.tab = button.dataset.tab;
  const panel = $(`#panel-${state.tab}`);
  for (const item of tabButtons) {
    const selected = item === button;
    item.setAttribute('aria-selected', String(selected));
    item.tabIndex = selected ? 0 : -1;
  }
  if (state.tab === 'ledger') renderLedger().catch((error) => toast(error.message, true));
  if (scroll && panel) {
    panel.focus({ preventScroll: true });
    panel.scrollIntoView({ behavior: 'auto', block: 'start' });
  }
}

for (const button of tabButtons) {
  button.addEventListener('click', () => activateTab(button));
  button.addEventListener('keydown', (event) => {
    const current = tabButtons.indexOf(button);
    let next = null;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (current + 1) % tabButtons.length;
    if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (current - 1 + tabButtons.length) % tabButtons.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = tabButtons.length - 1;
    if (next === null) return;
    event.preventDefault();
    tabButtons[next].focus();
    activateTab(tabButtons[next]);
  });
}
$('#verify').addEventListener('click', () => verifyLedger(true));
$('#ledger-badge').addEventListener('click', () => { activateTab($('#tab-ledger')); verifyLedger(true); });
$('#summon').addEventListener('click', summon);
const customActionDialog = $('#custom-action-dialog');
$('#custom-action-btn').addEventListener('click', () => {
  $('#ca-error').textContent = '';
  customActionDialog.showModal();
});
$('#custom-action-form').addEventListener('submit', async (event) => {
  if (event.submitter?.value !== 'confirm') return;
  event.preventDefault();
  $('#ca-error').textContent = '';
  let args;
  try {
    args = JSON.parse($('#ca-args').value);
  } catch {
    $('#ca-error').textContent = 'Arguments must be valid JSON.';
    return;
  }
  const btn = $('#ca-submit');
  btn.disabled = true;
  try {
    const { pact } = await api('/api/pacts', {
      method: 'POST',
      role: 'agent',
      agentName: $('#ca-agent').value.trim() || 'custom-agent',
      body: {
        tool: $('#ca-tool').value.trim(),
        target: $('#ca-target').value.trim(),
        environment: $('#ca-env').value.trim(),
        args,
        justification: $('#ca-why').value.trim(),
      },
    });
    customActionDialog.close();
    toast(`Created ${pact.risk} risk pact for ${pact.tool}.`);
    await refresh();
  } catch (error) {
    $('#ca-error').textContent = error.message;
  } finally {
    btn.disabled = false;
  }
});
$('#review-now').addEventListener('click', () => activateTab($('#tab-pending')));
$('#ai-test').addEventListener('click', () => {
  if (state.auth === 'needs-key') { keyInput.focus(); return; }
  activateTab($('#tab-run'));
});
setInterval(() => { for (const el of document.querySelectorAll('[data-expires]')) el.textContent = remaining(el.dataset.expires); }, 1000);
setInterval(() => {
  for (const el of document.querySelectorAll('[data-elapsed]')) el.textContent = formatElapsed(el.dataset.elapsed, null);
}, 150);

// ---------- connect your own agent ----------
// Built from the address of this page, so on the live site these point at the live site and on a laptop at the laptop.
function renderSnippets() {
  const origin = location.origin;
  const demo = Boolean(state.config?.demoMode);
  const agentKey = demo ? state.config.demoKeys.agent : 'YOUR_AGENT_KEY';
  $('#snippet-note').textContent = demo
    ? 'This is a public demo. Anything you send is visible to everyone who opens it, so use a throwaway agent name and never send secrets. Then approve your own request in the review queue.'
    : 'This server uses named keys. Ask its administrator for an agent key and use it where the snippets say YOUR_AGENT_KEY.';
  $('#snippet-install').textContent = `curl -O ${origin}/seance-mcp.mjs -O ${origin}/seance-client.mjs\n# Windows PowerShell: use curl.exe instead of curl\n# Needs Node.js 20 or newer. No npm install.`;
  $('#snippet-mcp').textContent = JSON.stringify({
    mcpServers: {
      seance: {
        command: 'node',
        args: ['/full/path/to/seance-mcp.mjs'],
        env: { SEANCE_URL: origin, SEANCE_AGENT_KEY: agentKey, SEANCE_AGENT_NAME: 'my-agent' },
      },
    },
  }, null, 2);
  $('#snippet-sdk').textContent = `import { SeanceClient } from './seance-client.mjs';

const seance = new SeanceClient({
  baseUrl: '${origin}',
  agentKey: '${agentKey}',
  agentName: 'my-script',
});

await seance.guard(
  { tool: 'deploy_service',
    target: 'checkout-web',
    environment: 'production',
    args: { version: '2026.12.03' },
    justification: 'Ship the fix' },
  async (args) => deploy(args)   // runs only after a human approves these exact args
);`;
}

for (const button of document.querySelectorAll('[data-copy]')) {
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($(`#${button.dataset.copy}`).textContent);
      toast('Copied.');
    } catch { toast('Copy failed. Select the text and copy it manually.', true); }
  });
}

async function boot() {
  hydrateIcons();
  try { state.config = await (await fetch('/api/config')).json(); }
  catch { $('#identity-status').textContent = 'Cannot reach the Séance server.'; return; }
  renderSnippets();
  if (state.config.demoMode) {
    $('#demo-banner').hidden = false;
    $('#summon').hidden = false;
    $('#custom-action-btn').hidden = false;
    if (!keyInput.value) { keyInput.value = state.config.demoKeys.reviewer; sessionStorage.setItem('seance.key', keyInput.value); }
    if (!nameInput.value) { nameInput.value = 'Morticia'; sessionStorage.setItem('seance.reviewer', nameInput.value); }
  }
  await refresh();
  const events = new EventSource('/api/stream');
  events.onmessage = scheduleRefresh;
  setInterval(refresh, 30_000);
}
boot();
