// Ticket Engine web UI — plain JavaScript, no framework.
// Talks to the same REST API (/api/v1) that Swagger documents.

const API = '/api/v1';
const PAGE_SIZE = 9;

const state = {
  token: null,
  user: null,
  page: 1,
  total: 0,
  booking: null, // { event, key, seats, tier } for the open booking dialog
  mode: 'rag', // 'rag' = policy Q&A, 'agent' = tool-calling bookings agent
  agentHistory: [], // [{ role: 'user' | 'model', text }]
};

// ---------- helpers ----------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null) continue;
    if (k === 'class') node.className = v;
    else if (k === 'on') for (const [evt, fn] of Object.entries(v)) node.addEventListener(evt, fn);
    else if (v !== undefined && v !== null) node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

const rupees = (paise) =>
  `₹${(Number(paise ?? 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const fmtDate = (iso) =>
  iso ? new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—';

let toastTimer;
function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('error', isError);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}

function logCall(method, path, status, body) {
  const li = el('li', {},
    el('span', { class: `s${String(status)[0]}` }, `${method} ${path} → ${status}`),
    body !== undefined ? ` ${JSON.stringify(body).slice(0, 300)}` : '');
  const log = $('#apiLog');
  log.prepend(li);
  while (log.children.length > 40) log.lastChild.remove();
}

async function api(method, path, { body, headers = {}, auth = false } = {}) {
  const h = { ...headers };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (auth || state.token) {
    if (state.token) h.Authorization = `Bearer ${state.token}`;
  }
  const res = await fetch(API + path, {
    method,
    headers: h,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  const text = await res.text();
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  logCall(method, path, res.status, data);
  if (!res.ok) {
    const detail = data?.details ? ` (${JSON.stringify(data.details)})` : '';
    const err = new Error((data?.error ?? `HTTP ${res.status}`) + detail);
    err.status = res.status;
    throw err;
  }
  return { data, res };
}

// ---------- session ----------
function saveSession(token, user) {
  state.token = token;
  state.user = user;
  try { localStorage.setItem('te.session', JSON.stringify({ token, user })); } catch { /* storage blocked */ }
  renderSession();
}

function clearSession() {
  state.token = null;
  state.user = null;
  if (state.mode === 'agent') setMode('rag');
  try { localStorage.removeItem('te.session'); } catch { /* ignore */ }
  renderSession();
  showTab('events', { scroll: false });
}

function loadSession() {
  try {
    const s = JSON.parse(localStorage.getItem('te.session') ?? 'null');
    if (s?.token) { state.token = s.token; state.user = s.user; }
  } catch { /* ignore */ }
}

function renderSession() {
  const u = state.user;
  $('#who').textContent = u ? `${u.name} · ${u.role}` : 'Not signed in';
  $('#logoutBtn').hidden = !u;
  $('#authPanel').hidden = Boolean(u);
  $$('[data-auth]').forEach((b) => { b.hidden = !u; });
  $$('[data-role]').forEach((b) => {
    b.hidden = !u || !(u.role === b.dataset.role || u.role === 'ADMIN');
  });
  loadEvents();
}

// ---------- tabs ----------
// Switch section; scroll=true brings it into view (below the sticky top bar).
function showTab(name, { scroll = true } = {}) {
  $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  $$('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== name; });
  if (name === 'bookings') loadBookings();
  if (name === 'events') loadEvents();
  if (scroll) {
    const panel = $(`[data-panel="${name}"]`);
    // after the panel is unhidden and laid out
    requestAnimationFrame(() => panel?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    if (name === 'support') setTimeout(() => $('#askForm').question.focus({ preventScroll: true }), 400);
  }
}

// ---------- events ----------
async function loadEvents() {
  const list = $('#eventsList');
  try {
    const { data } = await api('GET', `/events?page=${state.page}&limit=${PAGE_SIZE}`);
    state.total = data.total;
    const pages = Math.max(1, Math.ceil(data.total / PAGE_SIZE));
    $('#pageInfo').textContent = `Page ${state.page} of ${pages}`;
    $('#prevPage').disabled = state.page <= 1;
    $('#nextPage').disabled = state.page >= pages;
    list.replaceChildren(
      ...(data.events.length
        ? data.events.map(eventCard)
        : [el('p', { class: 'empty' }, 'No events yet. Register as an Organizer to create one.')]),
    );
  } catch (e) {
    list.replaceChildren(el('p', { class: 'empty' }, `Could not load events: ${e.message}`));
  }
}

function eventCard(ev) {
  const low = ev.available_seats <= Math.max(5, ev.total_seats * 0.1);
  const soldOut = ev.available_seats <= 0;
  const pctLeft = ev.total_seats ? Math.round((ev.available_seats / ev.total_seats) * 100) : 0;
  const bar = el('div', { class: `bar${low ? ' low' : ''}` }, el('span'));
  bar.firstChild.style.width = `${pctLeft}%`;
  return el('article', { class: 'event' },
    el('h3', {}, ev.title),
    el('div', { class: 'muted small' }, `📍 ${ev.venue}`),
    el('div', { class: 'muted small' }, `🗓️ ${fmtDate(ev.event_date)}`),
    el('div', { class: 'price' }, Number(ev.price_paise) === 0 ? 'Free' : rupees(ev.price_paise),
      Number(ev.price_paise) === 0 ? '' : el('span', { class: 'muted small' }, ' / seat')),
    bar,
    el('div', { class: `seats${low ? ' low' : ''}` },
      soldOut ? 'Sold out' : `${ev.available_seats} of ${ev.total_seats} seats left`),
    el('button', {
      disabled: soldOut ? '' : null,
      class: state.user ? null : 'ghost',
      on: { click: () => (state.user ? openBooking(ev) : goSignIn()) },
    }, soldOut ? 'Sold out' : (state.user ? 'Book seats' : 'Sign in to book')),
  );
}

function goSignIn() {
  toast('Sign in first — or use the one-click demo buttons at the top');
  $('#authPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ---------- booking (with idempotency demo) ----------
function openBooking(ev) {
  state.booking = { event: ev, key: null, seats: 1 };
  $('#bookTitle').textContent = `Book: ${ev.title}`;
  $('#bookMeta').textContent = `${rupees(ev.price_paise)} per seat · ${ev.available_seats} left`;
  $('#bookForm').seats.value = 1;
  $('#bookForm').seats.max = Math.min(20, ev.available_seats);
  $('#bookResult').hidden = true;
  $('#retryBtn').hidden = true;
  $('#confirmBook').disabled = false;
  $('#bookDialog').showModal();
}

async function sendBooking(reuseKey) {
  const b = state.booking;
  if (!reuseKey) {
    b.seats = Number($('#bookForm').seats.value);
    b.tier = $('#bookForm').tier.value;
    b.key = crypto.randomUUID();
  }
  const out = $('#bookResult');
  try {
    const { data, res } = await api('POST', '/bookings', {
      body: { eventId: b.event.id, seatsBooked: b.seats, ticketTier: b.tier },
      headers: { 'Idempotency-Key': b.key },
    });
    const replay = res.headers.get('X-Idempotent-Replay') === 'true';
    out.textContent =
      `${replay ? 'REPLAYED (same key → same result, no second booking)' : 'BOOKED'} · HTTP ${res.status}\n` +
      `Idempotency-Key: ${b.key}\n` +
      JSON.stringify(data.booking, null, 2);
    out.hidden = false;
    $('#retryBtn').hidden = false;
    $('#confirmBook').disabled = true;
    toast(replay ? 'Replayed — no duplicate booking created' : 'Booking confirmed');
    loadEvents();
  } catch (e) {
    out.textContent = `Failed: ${e.message}`;
    out.hidden = false;
    toast(e.message, true);
  }
}

// ---------- my bookings ----------
async function loadBookings() {
  const body = $('#bookingsBody');
  try {
    const { data } = await api('GET', '/bookings/my');
    body.replaceChildren(
      ...(data.length
        ? data.map((b) => el('tr', {},
          el('td', {}, b.event_title),
          el('td', {}, b.venue),
          el('td', {}, fmtDate(b.event_date)),
          el('td', {}, el('span', { class: `badge ${b.ticket_tier === 'VIP' ? '' : 'CONFIRMED'}` }, b.ticket_tier ?? 'STANDARD')),
          el('td', {}, b.seats_booked),
          el('td', {}, rupees(b.total_amount_paise)),
          el('td', {}, el('span', { class: `badge ${b.status}` }, b.status),
            b.status === 'CANCELLED' && b.refund_amount_paise != null
              ? el('div', { class: 'refund' }, `refund ${rupees(b.refund_amount_paise)}`) : null),
          el('td', {}, b.status !== 'CANCELLED'
            ? el('button', { class: 'danger', on: { click: () => cancelBooking(b.id) } }, 'Cancel')
            : ''),
        ))
        : [el('tr', {}, el('td', { colspan: 7, class: 'empty' }, 'No bookings yet.'))]),
    );
  } catch (e) {
    body.replaceChildren(el('tr', {}, el('td', { colspan: 7, class: 'empty' }, e.message)));
  }
}

async function cancelBooking(id) {
  try {
    await api('DELETE', `/bookings/${id}`);
    toast('Booking cancelled, seats released');
    loadBookings();
  } catch (e) {
    toast(e.message, true);
  }
}

// ---------- support assistant (RAG) ----------
function scrollChat() {
  const chat = $('#chat');
  // after layout, so the newly rendered answer is fully in view
  requestAnimationFrame(() => { chat.scrollTop = chat.scrollHeight; });
}

function addMsg(kind, ...children) {
  const m = el('div', { class: `msg ${kind}` }, ...children);
  $('#chat').append(m);
  scrollChat();
  return m;
}

// Minimal, safe Markdown for LLM answers: **bold**, `code`, "- " / "* " bullets, paragraphs.
// Builds DOM nodes (never innerHTML), so model output cannot inject HTML.
function inlineMd(text) {
  const out = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    out.push(tok.startsWith('**') ? el('strong', {}, tok.slice(2, -2)) : el('code', {}, tok.slice(1, -1)));
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function renderMarkdown(text) {
  const frag = el('div', { class: 'md' });
  let list = null;
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trimEnd();
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    if (bullet) {
      if (!list) { list = el('ul'); frag.append(list); }
      list.append(el('li', {}, inlineMd(bullet[1])));
      continue;
    }
    list = null;
    if (line.trim()) frag.append(el('p', {}, inlineMd(line)));
  }
  return frag;
}

async function ask(question, ticketTier) {
  addMsg('user', question);
  const pending = addMsg('bot', 'Searching the policy docs…');
  try {
    const body = { question };
    if (ticketTier) body.ticketTier = ticketTier;
    const { data } = await api('POST', '/support/ask', { body });
    const m = data.retrievalMetrics ?? {};
    pending.classList.toggle('refused', Boolean(m.guardrailTriggered));
    // NB: replaceChildren() would print a literal "null" for a null argument, so filter first.
    pending.replaceChildren(...[
      renderMarkdown(data.answer),
      data.citations?.length
        ? el('div', { class: 'cites' }, ...data.citations.map((c) =>
          el('span', { class: 'cite', title: `cosine ${c.cosineSimilarity?.toFixed?.(3)}` },
            `📄 ${c.sourceDoc}${c.ticketTier && c.ticketTier !== 'ALL' ? ` · ${c.ticketTier}` : ''}`)))
        : null,
      el('div', { class: 'metrics' },
        [
          m.guardrailTriggered ? 'guardrail: refused (no LLM call)' : null,
          m.topCosineSimilarity !== undefined ? `top cosine ${Number(m.topCosineSimilarity).toFixed(3)}` : null,
          m.candidateCount !== undefined ? `${m.candidateCount} candidates → ${m.rerankedCount ?? 0} used` : null,
          m.rerankerUsed ? `reranker: ${m.rerankerUsed}` : null,
          m.latencyMs !== undefined ? `${m.latencyMs} ms` : null,
        ].filter(Boolean).join(' · ')),
    ].filter(Boolean));
    scrollChat();
  } catch (e) {
    pending.classList.add('refused');
    pending.textContent = e.status === 429
      ? 'Rate limit reached (30 questions / 15 min). Try again later.'
      : `Error: ${e.message}`;
    scrollChat();
  }
}

// ---------- wire up ----------
function formData(form) {
  return Object.fromEntries(new FormData(form).entries());
}

$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]');
  if (b) showTab(b.dataset.tab);
});

$('#logoutBtn').addEventListener('click', clearSession);

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const { data } = await api('POST', '/auth/login', { body: formData(e.target) });
    saveSession(data.token, data.user);
    toast(`Welcome back, ${data.user.name}`);
    e.target.reset();
  } catch (err) { toast(err.message, true); }
});

$('#registerForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const { data } = await api('POST', '/auth/register', { body: formData(e.target) });
    saveSession(data.token, data.user);
    toast(`Account created — signed in as ${data.user.role}`);
    e.target.reset();
  } catch (err) { toast(err.message, true); }
});

$('#eventForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = formData(e.target);
  try {
    await api('POST', '/events', {
      body: {
        title: f.title,
        venue: f.venue,
        eventDate: new Date(f.eventDate).toISOString(),
        totalSeats: Number(f.totalSeats),
        pricePaise: Math.round(Number(f.priceRupees) * 100),
      },
    });
    toast('Event created');
    e.target.reset();
    state.page = 1;
    showTab('events');
  } catch (err) { toast(err.message, true); }
});

$('#prevPage').addEventListener('click', () => { if (state.page > 1) { state.page--; loadEvents(); } });
$('#nextPage').addEventListener('click', () => { state.page++; loadEvents(); });
$('#refreshBookings').addEventListener('click', loadBookings);
$('#clearLog').addEventListener('click', () => $('#apiLog').replaceChildren());

$('#confirmBook').addEventListener('click', () => {
  if ($('#bookForm').reportValidity()) sendBooking(false);
});
$('#retryBtn').addEventListener('click', () => sendBooking(true));

$('#askForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const { question, ticketTier } = formData(e.target);
  if (!question.trim()) return;
  e.target.question.value = '';
  const q = question.trim();
  // Personal requests ("cancel my ticket", "I booked …") need the bookings agent, not policy RAG.
  if (state.mode === 'rag' && state.user && PERSONAL_INTENT.test(q)) {
    setMode('agent');
    toast('Switched to the bookings agent: it can see and act on your own bookings');
  }
  if (state.mode === 'agent') askAgent(q);
  else ask(q, ticketTier || undefined);
});

// ---------- tool-calling bookings agent ----------
const PERSONAL_INTENT = /\b(my (booking|bookings|ticket|tickets|seat|seats|order|reservation|refund|cancellation)|i (have )?booked|this (ticket|booking|cancellation)|cancel (this|it|my|the)|booking id|bookings (do|have) i)\b|[0-9a-f]{8}-[0-9a-f]{4}-/i;
function setMode(mode) {
  if (mode === 'agent' && !state.user) {
    toast('Sign in (or use the demo customer) to chat with the bookings agent');
    $('#authPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  state.mode = mode;
  $$('.mode-switch .mode').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  $$('.rag-only').forEach((n) => { n.hidden = mode === 'agent'; });
  $$('.agent-flow, .agent-chips').forEach((n) => { n.hidden = mode !== 'agent'; });
  $('#supportSub').textContent = mode === 'agent'
    ? 'Gemini function calling over your own bookings + policies'
    : 'RAG over the booking policy docs';
  $('#askForm').question.placeholder = mode === 'agent'
    ? 'e.g. Can I cancel my booking? How much would I get back?'
    : 'Ask about refunds, VIP passes, booking errors…';
  $('#chat').replaceChildren();
  state.agentHistory = [];
}

async function askAgent(message) {
  addMsg('user', message);
  const pending = addMsg('bot', 'Thinking… (the agent may call several tools)');
  try {
    const { data } = await api('POST', '/agent/chat', { body: { message, history: state.agentHistory } });
    state.agentHistory.push({ role: 'user', text: message }, { role: 'model', text: data.reply });
    state.agentHistory = state.agentHistory.slice(-20);
    pending.replaceChildren(...[
      renderMarkdown(data.reply),
      data.toolsExecuted?.length
        ? el('div', { class: 'tools' }, ...data.toolsExecuted.map((t) =>
          el('span', { class: `tool ${t.status}`, title: JSON.stringify(t.args) }, `🔧 ${t.name} · ${t.status}`)))
        : null,
      el('div', { class: 'metrics' }, `${data.iterations} step(s) · ${data.model} · ${data.latencyMs} ms`),
    ].filter(Boolean));
    if (data.toolsExecuted?.some((t) => t.name === 'cancel_booking')) loadEvents();
  } catch (e) {
    pending.classList.add('refused');
    pending.textContent = e.status === 401
      ? 'Your session expired. Please sign in again.'
      : e.status === 429 ? e.message : `Error: ${e.message}`;
  }
  scrollChat();
}

$('.mode-switch').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mode]');
  if (b) setMode(b.dataset.mode);
});
$('#agentQs').addEventListener('click', (e) => {
  const chip = e.target.closest('button[data-q]');
  if (chip) askAgent(chip.dataset.q);
});

// ---------- one-click demo logins (hosted demo only, DEMO_MODE=true) ----------
async function loadDemoConfig() {
  try {
    const res = await fetch(`${API}/demo`);
    if (!res.ok) return;
    const cfg = await res.json();
    if (cfg.links?.github) $('#githubLink').href = cfg.links.github;
    if (!cfg.enabled) return;
    const byRole = Object.fromEntries(cfg.accounts.map((a) => [a.role, a]));
    const wire = (btnId, acct) => {
      if (!acct) return;
      const b = $(btnId);
      b.hidden = false;
      b.addEventListener('click', async () => {
        try {
          const { data } = await api('POST', '/auth/login', { body: { email: acct.email, password: acct.password } });
          saveSession(data.token, data.user);
          toast(`Signed in as ${data.user.name}`);
          showTab(acct.role === 'ORGANIZER' ? 'organizer' : 'events');
        } catch (err) { toast(err.message, true); }
      });
    };
    wire('#demoCustomer', byRole.CUSTOMER);
    wire('#demoOrganizer', byRole.ORGANIZER);
    $('#demoHint').hidden = false;
  } catch { /* demo config is optional */ }
}

// Hero / feature-card shortcuts: <button data-goto="events|support">
document.addEventListener('click', (e) => {
  const g = e.target.closest('[data-goto]');
  if (!g) return;
  e.preventDefault();
  showTab(g.dataset.goto);
  if (g.dataset.goto === 'events' && !state.user) toast('Use “Try as demo customer” to book seats');
});

$('#sampleQs').addEventListener('click', (e) => {
  const chip = e.target.closest('button[data-q]');
  if (!chip) return;
  $('#askForm').ticketTier.value = chip.dataset.tier ?? '';
  ask(chip.dataset.q, chip.dataset.tier || undefined);
});

loadSession();
renderSession();
loadDemoConfig();
