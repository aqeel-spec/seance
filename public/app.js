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
const state = { config: null, pacts: [], tab: 'pending', decision: null, redeeming: null };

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

  if (groups.pending.length) {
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

// ---------- pact cards ----------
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
      ? h('span', { class: 'sig', title: approval.note || '', text: `✓ ${approval.reviewer}` })
      : h('span', { class: 'sig empty-slot', text: `Signature ${i + 1} needed` }));
  }
  if (pact.approvalsRequired === 0) signatures.push(h('span', { class: 'sig', text: '✓ Policy approved' }));

  const actions = [];
  if (pact.status === 'pending') {
    actions.push(h('button', { type: 'button', class: 'approve', onclick: () => openDecision(pact, 'approve') }, pact.approvalsRequired > 1 ? 'Add my approval' : 'Approve exact action'));
    actions.push(h('button', { type: 'button', class: 'danger', onclick: () => openDecision(pact, 'reject') }, 'Block action'));
  }
  if (pact.status === 'approved' && state.config?.demoMode) {
    actions.push(h('button', { type: 'button', class: 'secondary-button', onclick: () => openRedeem(pact) }, 'Test exact-action lock'));
  }

  return h('article', { class: `pact risk-${pact.risk}`, 'aria-label': `${pact.tool} on ${pact.target}` },
    h('div', { class: 'pact-top' },
      h('span', { class: 'omen', title: omen.hint, text: omen.label }),
      h('span', { class: `status ${pact.status}`, text: STATUS_LABEL[pact.status] }),
    ),
    h('div', { class: 'requester-line' },
      h('span', { class: 'agent-avatar', text: initials(pact.requestedBy) }),
      h('div', {}, h('small', { text: 'Requested by AI agent' }), h('b', { text: pact.requestedBy })),
    ),
    h('div', { class: 'action-summary' },
      h('p', { class: 'action-verb' }, 'Wants permission to run ', h('code', { text: pact.tool })),
      h('p', { class: 'target-line' }, pact.target, h('span', { class: `env${isProduction(pact.environment) ? ' prod' : ''}`, text: pact.environment })),
    ),
    h('p', { class: 'why' }, h('span', { class: 'why-label', text: 'Why the agent says this matters' }), pact.justification),
    h('div', { class: 'risk-reason' }, h('span', { text: '◆' }), h('div', {}, h('b', { text: 'Why Séance paused it: ' }), pact.riskReasons.join('; '))),
    h('dl', { class: 'facts' },
      h('dt', { text: 'Requested' }), h('dd', { text: time(pact.createdAt) }),
      open ? h('dt', { text: pact.status === 'pending' ? 'Decision window' : 'Execution window' }) : h('dt', { text: 'Closed' }),
      open ? h('dd', { dataset: { expires: pact.expiresAt }, text: remaining(pact.expiresAt) }) : h('dd', { text: pact.closedAt ? time(pact.closedAt) : '—' }),
    ),
    h('div', { class: 'approval-progress' },
      h('div', { class: 'progress-copy' }, h('span', { text: 'Human approval' }), h('b', { text: `${pact.approvals.length}/${pact.approvalsRequired || 'policy'}` })),
      h('div', { class: 'progress-track' }, h('span', { class: `progress-fill ${progressClass}` })),
      h('div', { class: 'signatures', 'aria-label': 'Approval signatures' }, signatures),
    ),
    pact.rejection ? h('p', { class: 'breach' }, h('b', { text: `Blocked by ${pact.rejection.reviewer}: ` }), pact.rejection.note) : null,
    pact.breach ? h('div', { class: 'breach' }, h('b', { text: 'Séance stopped a changed action:' }), h('ul', {}, pact.breach.changes.map((change) => h('li', { text: `${change.path}: ${showValue(change.before)} → ${showValue(change.after)}` })))) : null,
    h('details', {}, h('summary', { text: 'Inspect the exact action and arguments' }), h('pre', { text: JSON.stringify({ tool: pact.tool, target: pact.target, environment: pact.environment, args: pact.args }, null, 2) })),
    h('div', { class: 'hash', title: pact.actionHash, text: `Action fingerprint · ${short(pact.actionHash)}` }),
    actions.length ? h('div', { class: 'pact-actions' }, actions) : null,
  );
}

function emptyState(kind) {
  const copy = {
    pending: ['You are all caught up', 'No agent action needs your decision. New sensitive requests will appear here immediately.'],
    sealed: ['No protected actions yet', 'Actions approved by policy or a human will appear here with their execution status.'],
    closed: ['No actions have been stopped', 'Rejected, expired, or changed requests will appear here as proof that the boundary held.'],
  }[kind];
  return h('div', { class: 'empty' },
    h('span', { class: 'empty-icon', text: kind === 'pending' ? '✓' : '○' }),
    h('h3', { text: copy[0] }), h('p', { text: copy[1] }),
    state.config?.demoMode && kind === 'pending' ? h('button', { type: 'button', onclick: summon }, 'Load demo scenario') : null,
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
async function refresh() {
  try {
    const data = await api('/api/pacts');
    state.pacts = data.pacts;
    $('#identity-status').textContent = '';
    renderLists();
    verifyLedger();
    if (state.tab === 'ledger') renderLedger();
  } catch (error) {
    state.pacts = [];
    renderLists();
    $('#identity-status').textContent = error.status === 401 ? 'Enter a valid reviewer key to open the command center.' : `Cannot reach Séance: ${error.message}`;
    verifyLedger();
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

// ---------- navigation ----------
const tabButtons = [...document.querySelectorAll('[role="tab"]')];
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

function activateTab(button, { scroll = true } = {}) {
  state.tab = button.dataset.tab;
  const panel = $(`#panel-${state.tab}`);
  for (const item of tabButtons) {
    const selected = item === button;
    item.setAttribute('aria-selected', String(selected));
    item.tabIndex = selected ? 0 : -1;
  }
  for (const candidate of document.querySelectorAll('[role="tabpanel"]')) candidate.hidden = candidate !== panel;
  if (state.tab === 'ledger') renderLedger().catch((error) => toast(error.message, true));
  if (scroll) {
    requestAnimationFrame(() => {
      panel.focus({ preventScroll: true });
      panel.scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth', block: 'start' });
    });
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
$('#review-now').addEventListener('click', () => activateTab($('#tab-pending')));
setInterval(() => { for (const el of document.querySelectorAll('[data-expires]')) el.textContent = remaining(el.dataset.expires); }, 1000);

async function boot() {
  try { state.config = await (await fetch('/api/config')).json(); }
  catch { $('#identity-status').textContent = 'Cannot reach the Séance server.'; return; }
  if (state.config.demoMode) {
    $('#demo-banner').hidden = false;
    $('#summon').hidden = false;
    if (!keyInput.value) { keyInput.value = state.config.demoKeys.reviewer; sessionStorage.setItem('seance.key', keyInput.value); }
    if (!nameInput.value) { nameInput.value = 'Morticia'; sessionStorage.setItem('seance.reviewer', nameInput.value); }
  }
  await refresh();
  const events = new EventSource('/api/stream');
  events.onmessage = scheduleRefresh;
  setInterval(refresh, 30_000);
}
boot();
