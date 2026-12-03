// Séance web UI. Vanilla JS, no innerHTML with data: every value an agent sends is
// rendered with textContent, because agent-supplied text is untrusted.

const $ = (sel) => document.querySelector(sel);

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const OMENS = {
  low: { label: 'Whisper · low', hint: 'Sealed by policy' },
  medium: { label: 'Murmur · medium', hint: 'Sealed by policy, logged' },
  high: { label: 'Howl · high', hint: 'One human must sign' },
  critical: { label: 'Banshee · critical', hint: 'Two different humans must sign' },
};

const STATUS_LABEL = {
  pending: 'Awaiting signatures',
  approved: 'Sealed · awaiting redemption',
  redeemed: 'Redeemed · executed once',
  rejected: 'Rejected',
  expired: 'Expired',
  broken: 'Broken · arguments changed',
};

const EVENT_LABEL = {
  'pact.requested': 'requested',
  'pact.signed': 'signed',
  'pact.sealed': 'sealed',
  'pact.rejected': 'rejected',
  'pact.redeemed': 'redeemed',
  'pact.broken': 'broken',
  'pact.expired': 'expired',
};

const state = {
  config: null,
  pacts: [],
  tab: 'pending',
  decision: null,
  redeeming: null,
};

// ---------- identity ----------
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
  const hdr = { 'content-type': 'application/json' };
  if (role === 'agent') {
    hdr['x-seance-agent-key'] = state.config?.demoKeys?.agent || '';
    if (agentName) hdr['x-seance-agent'] = agentName;
  } else {
    hdr['x-seance-reviewer-key'] = keyInput.value.trim();
  }
  return hdr;
}

async function api(path, { method = 'GET', body, role = 'reviewer', agentName } = {}) {
  const res = await fetch(path, {
    method,
    headers: headers(role, agentName),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error?.message || `Request failed (${res.status})`);
    err.code = data?.error?.code;
    err.details = data?.error?.details;
    err.status = res.status;
    throw err;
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

function remaining(iso) {
  const ms = new Date(iso) - Date.now();
  if (ms <= 0) return 'now';
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m ${String(s).padStart(2, '0')}s`;
}

const showValue = (v) => (v === undefined ? '(none)' : JSON.stringify(v));

// ---------- rendering ----------
function pactCard(p) {
  const omen = OMENS[p.risk];
  const isProd = /^prod/i.test(p.environment);
  const open = p.status === 'pending' || p.status === 'approved';

  const slots = [];
  for (let i = 0; i < Math.max(p.approvalsRequired, p.approvals.length); i++) {
    const a = p.approvals[i];
    slots.push(a ? h('span', { class: 'sig', title: a.note || '', text: `✓ ${a.reviewer}` }) : h('span', { class: 'sig empty-slot', text: 'unsigned' }));
  }
  if (p.approvalsRequired === 0) slots.push(h('span', { class: 'sig', text: '✓ policy' }));

  const actions = [];
  if (p.status === 'pending') {
    actions.push(h('button', { type: 'button', onclick: () => openDecision(p, 'approve') }, 'Sign'));
    actions.push(h('button', { type: 'button', class: 'danger', onclick: () => openDecision(p, 'reject') }, 'Reject'));
  }
  if (p.status === 'approved' && state.config?.demoMode) {
    actions.push(h('button', { type: 'button', class: 'ghost', onclick: () => openRedeem(p) }, 'Test the binding'));
  }

  return h(
    'article',
    { class: `pact risk-${p.risk}`, 'aria-label': `${p.tool} on ${p.target}` },
    h('div', { class: 'pact-top' }, h('span', { class: 'omen', title: omen.hint, text: omen.label }), h('span', { class: `status ${p.status}`, text: STATUS_LABEL[p.status] })),
    h('h3', { text: p.tool }),
    h('p', { class: 'where' }, 'on ', h('b', { text: p.target }), ' in ', h('span', { class: `env${isProd ? ' prod' : ''}`, text: p.environment })),
    h('p', { class: 'why', text: `“${p.justification}”` }),
    h(
      'dl',
      { class: 'facts' },
      h('dt', { text: 'Asked by' }), h('dd', { text: p.requestedBy }),
      h('dt', { text: 'Why this omen' }), h('dd', { text: p.riskReasons.join('; ') }),
      h('dt', { text: 'Asked' }), h('dd', { text: time(p.createdAt) }),
      open ? h('dt', { text: p.status === 'pending' ? 'Decide within' : 'Redeem within' }) : h('dt', { text: 'Closed' }),
      open ? h('dd', { dataset: { expires: p.expiresAt }, text: remaining(p.expiresAt) }) : h('dd', { text: p.closedAt ? time(p.closedAt) : '—' }),
    ),
    h('div', { class: 'signatures', 'aria-label': 'Signatures' }, slots),
    p.rejection ? h('p', { class: 'breach' }, h('b', { text: `Rejected by ${p.rejection.reviewer}: ` }), p.rejection.note) : null,
    p.breach
      ? h('div', { class: 'breach' }, h('b', { text: 'The agent tried to run something else:' }), h('ul', {}, p.breach.changes.map((c) => h('li', { text: `${c.path}: ${showValue(c.before)} → ${showValue(c.after)}` }))))
      : null,
    h('details', {}, h('summary', { text: 'Exact action being signed' }), h('pre', { text: JSON.stringify({ tool: p.tool, target: p.target, environment: p.environment, args: p.args }, null, 2) })),
    h('div', { class: 'hash', title: p.actionHash }, `hash ${short(p.actionHash)}`),
    actions.length ? h('div', { class: 'pact-actions' }, actions) : null,
  );
}

function emptyState(kind) {
  const demo = state.config?.demoMode;
  const copy = {
    pending: ['The circle is quiet', 'No agent is waiting for a signature.'],
    sealed: ['No sealed pacts', 'Approved actions appear here until the agent redeems them.'],
    closed: ['Nothing banished yet', 'Rejected, expired and broken pacts appear here.'],
  }[kind];
  return h(
    'div',
    { class: 'empty' },
    h('h3', { text: copy[0] }),
    h('p', { text: copy[1] }),
    demo && kind === 'pending' ? h('button', { type: 'button', onclick: summon }, 'Summon demo spirits') : null,
  );
}

function renderLists() {
  const groups = {
    pending: state.pacts.filter((p) => p.status === 'pending'),
    sealed: state.pacts.filter((p) => p.status === 'approved' || p.status === 'redeemed'),
    closed: state.pacts.filter((p) => ['rejected', 'expired', 'broken'].includes(p.status)),
  };
  for (const [kind, list] of Object.entries(groups)) {
    $(`#count-${kind}`).textContent = list.length;
    $(`#list-${kind}`).replaceChildren(...(list.length ? list.map(pactCard) : [emptyState(kind)]));
  }
}

async function renderLedger() {
  const data = await api('/api/ledger?limit=200');
  const rows = data.events.map((e) =>
    h(
      'tr',
      {},
      h('td', { class: 'mono', text: e.seq }),
      h('td', { text: time(e.at) }),
      h('td', {}, h('span', { class: `etype ${e.type.replace('.', '-')}`, text: EVENT_LABEL[e.type] || e.type })),
      h('td', { text: e.actor }),
      h('td', { class: 'mono', title: e.pactId || '', text: e.pactId ? e.pactId.slice(5, 13) : '—' }),
      h('td', { class: 'mono', title: e.hash, text: short(e.hash) }),
    ),
  );
  $('#ledger-rows').replaceChildren(...(rows.length ? rows : [h('tr', {}, h('td', { colspan: 6, class: 'muted', text: 'The book is empty. Summon a spirit or connect an agent.' }))]));
}

async function verifyLedger(showDetail = false) {
  const badge = $('#ledger-badge');
  try {
    const v = await api('/api/ledger/verify');
    badge.classList.toggle('ok', v.ok);
    badge.classList.toggle('bad', !v.ok);
    $('#ledger-badge-text').textContent = v.ok ? `Ledger intact · ${v.length} events` : `Ledger broken at #${v.brokenAt}`;
    if (showDetail) {
      const out = $('#verify-result');
      out.className = `verify ${v.ok ? 'ok' : 'bad'}`;
      out.textContent = v.ok
        ? `Chain verified: ${v.length} events, every link matches. Head hash ${v.length ? v.headHash : '(empty)'}`
        : `Chain broken at event #${v.brokenAt}: ${v.reason}`;
    }
  } catch (err) {
    badge.classList.remove('ok', 'bad');
    $('#ledger-badge-text').textContent = err.status === 401 ? 'Enter a key to read the ledger' : 'Ledger unavailable';
  }
}

// ---------- data ----------
let refreshTimer = null;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refresh, 150);
}

async function refresh() {
  const status = $('#identity-status');
  try {
    const data = await api('/api/pacts');
    state.pacts = data.pacts;
    status.textContent = '';
    renderLists();
    verifyLedger();
    if (state.tab === 'ledger') renderLedger();
  } catch (err) {
    state.pacts = [];
    renderLists();
    status.textContent = err.status === 401 ? 'Enter a reviewer key to see pacts.' : `Cannot reach the gate: ${err.message}`;
    verifyLedger();
  }
}

async function summon() {
  try {
    const { pacts } = await api('/api/demo/summon', { method: 'POST', body: {} });
    toast(`${pacts.length} spirits arrived. Two were sealed by policy; the rest need you.`);
    await refresh();
  } catch (err) {
    toast(err.message, true);
  }
}

// ---------- decision dialog ----------
const decisionDialog = $('#decision-dialog');
function openDecision(pact, decision) {
  state.decision = { pact, decision };
  $('#decision-title').textContent = decision === 'approve' ? `Sign: ${pact.tool}` : `Reject: ${pact.tool}`;
  $('#decision-hash').textContent = pact.actionHash;
  $('#note-required').textContent = decision === 'reject' ? '(required)' : '(optional)';
  $('#decision-note').value = '';
  $('#decision-error').textContent = '';
  const submit = $('#decision-submit');
  submit.textContent = decision === 'approve' ? 'Sign this hash' : 'Reject pact';
  submit.className = decision === 'approve' ? '' : 'danger';
  decisionDialog.showModal();
  $('#decision-note').focus();
}

$('#decision-form').addEventListener('submit', async (e) => {
  if (e.submitter?.value !== 'confirm') return;
  e.preventDefault();
  const { pact, decision } = state.decision;
  const submit = $('#decision-submit');
  submit.disabled = true;
  try {
    const { pact: updated } = await api(`/api/pacts/${pact.id}/decision`, {
      method: 'POST',
      body: { decision, reviewer: nameInput.value.trim(), note: $('#decision-note').value },
    });
    decisionDialog.close();
    toast(
      updated.status === 'approved'
        ? 'Pact sealed. The agent may now redeem it, once, with identical arguments.'
        : updated.status === 'rejected'
          ? 'Pact rejected. The agent cannot run this action.'
          : `Signature recorded (${updated.approvals.length}/${updated.approvalsRequired}). Another reviewer must sign.`,
    );
    await refresh();
  } catch (err) {
    $('#decision-error').textContent = err.message;
  } finally {
    submit.disabled = false;
  }
});

// ---------- redeem (binding test) dialog ----------
const redeemDialog = $('#redeem-dialog');
function openRedeem(pact) {
  state.redeeming = pact;
  $('#redeem-json').value = JSON.stringify({ tool: pact.tool, target: pact.target, environment: pact.environment, args: pact.args }, null, 2);
  const out = $('#redeem-result');
  out.textContent = '';
  out.className = '';
  $('#redeem-submit').disabled = false;
  redeemDialog.showModal();
}

$('#redeem-form').addEventListener('submit', async (e) => {
  if (e.submitter?.value !== 'confirm') return;
  e.preventDefault();
  const out = $('#redeem-result');
  let action;
  try {
    action = JSON.parse($('#redeem-json').value);
  } catch {
    out.className = 'bad';
    out.textContent = 'That is not valid JSON.';
    return;
  }
  $('#redeem-submit').disabled = true;
  try {
    await api(`/api/pacts/${state.redeeming.id}/redeem`, { method: 'POST', body: action, role: 'agent', agentName: state.redeeming.requestedBy });
    out.className = 'ok';
    out.textContent = 'Pact honoured. The hash matched, so the executor may run this action. The pact is now spent.';
  } catch (err) {
    out.className = 'bad';
    const changes = err.details?.changes?.map((c) => `  ${c.path}: ${showValue(c.before)} → ${showValue(c.after)}`).join('\n');
    out.textContent = changes ? `${err.message}\nChanged:\n${changes}` : err.message;
  }
  refresh();
});

// ---------- tabs ----------
for (const btn of document.querySelectorAll('[role="tab"]')) {
  btn.addEventListener('click', () => {
    state.tab = btn.dataset.tab;
    for (const b of document.querySelectorAll('[role="tab"]')) b.setAttribute('aria-selected', String(b === btn));
    for (const panel of document.querySelectorAll('[role="tabpanel"]')) panel.hidden = panel.id !== `panel-${state.tab}`;
    if (state.tab === 'ledger') renderLedger().catch((err) => toast(err.message, true));
  });
}

$('#verify').addEventListener('click', () => verifyLedger(true));
$('#ledger-badge').addEventListener('click', () => {
  document.querySelector('[data-tab="ledger"]').click();
  verifyLedger(true);
});
$('#summon').addEventListener('click', summon);

// ---------- countdowns ----------
setInterval(() => {
  for (const el of document.querySelectorAll('[data-expires]')) el.textContent = remaining(el.dataset.expires);
}, 1000);

// ---------- boot ----------
async function boot() {
  try {
    state.config = await (await fetch('/api/config')).json();
  } catch {
    $('#identity-status').textContent = 'Cannot reach the Séance server.';
    return;
  }
  if (state.config.demoMode) {
    $('#demo-banner').hidden = false;
    $('#summon').hidden = false;
    if (!keyInput.value) {
      keyInput.value = state.config.demoKeys.reviewer;
      sessionStorage.setItem('seance.key', keyInput.value);
    }
    if (!nameInput.value) nameInput.value = 'Morticia';
  }
  await refresh();
  const events = new EventSource('/api/stream');
  events.onmessage = scheduleRefresh;
  setInterval(refresh, 30_000);
}

boot();
