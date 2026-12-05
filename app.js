const $ = s => document.querySelector(s);
const view = $('#view');
const state = { user: null, cats: [], editing: null, filter: { type: '', month: '' }, charts: {} };

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const inr = n => '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const day = d => new Date(d + 'T00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
const today = () => new Date().toISOString().slice(0, 10);

function toast(msg, kind = 'ok') {
  const el = document.createElement('div');
  el.className = 'flash ' + kind; el.textContent = msg;
  $('#toast').append(el); setTimeout(() => el.remove(), 3500);
}

async function api(path, method = 'GET', data) {
  const res = await fetch('/api' + path, { method, headers: { 'Content-Type': 'application/json' },
    body: data ? JSON.stringify(data) : undefined });
  const out = await res.json().catch(() => ({}));
  if (res.status === 401 && state.user) { state.user = null; $('#nav').hidden = true; authView('login'); }
  if (!res.ok) throw new Error(out.error || 'Something went wrong. Try again.');
  return out;
}
const run = fn => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, 'error'); } };

/* ---------- Auth ---------- */
function authView(mode) {
  const login = mode === 'login';
  view.innerHTML = `<section class="auth glass">
    <h1>${login ? 'Welcome back' : 'Create your account'}</h1>
    <p class="muted">${login ? 'Log in to see where your money went.' : 'Track income and expenses in one place.'}</p>
    <form id="f">
      ${login ? '' : '<label>Name<input name="name" required></label>'}
      <label>Email<input type="email" name="email" required></label>
      <label>Password<input type="password" name="password" minlength="6" required></label>
      <button class="btn" type="submit">${login ? 'Log in' : 'Create account'}</button>
    </form>
    <p class="muted">${login ? 'New here?' : 'Already registered?'}
      <button class="link" id="swap">${login ? 'Create an account' : 'Log in'}</button></p>
  </section>`;
  $('#swap').onclick = () => authView(login ? 'register' : 'login');
  $('#f').onsubmit = run(async e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    if (!login) { await api('/register', 'POST', f); toast('Account created. Log in now.'); return authView('login'); }
    state.user = (await api('/login', 'POST', f)).user;
    start();
  });
}

async function start() {
  $('#nav').hidden = false;
  state.cats = (await api('/categories')).categories;
  go('dashboard');
}

/* ---------- Navigation ---------- */
const views = {};
async function go(name) {
  document.querySelectorAll('.nav [data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === name));
  state.editing = null;
  try { await views[name](); } catch (e) { toast(e.message, 'error'); }
}
document.querySelectorAll('.nav [data-view]').forEach(b => b.onclick = () => go(b.dataset.view));
$('#logout').onclick = run(async () => { await api('/logout', 'POST'); state.user = null; $('#nav').hidden = true; authView('login'); });

/* ---------- Dashboard ---------- */
views.dashboard = async () => {
  view.innerHTML = `
    <div class="row between"><h1>Dashboard</h1><input type="month" id="month" value="${today().slice(0, 7)}"></div>
    <section class="cards">
      <div class="glass stat"><span class="muted">Income</span><b id="income" class="mono">₹0</b></div>
      <div class="glass stat"><span class="muted">Expenses</span><b id="expense" class="mono">₹0</b></div>
      <div class="glass stat"><span class="muted">Savings</span><b id="savings" class="mono">₹0</b></div>
    </section>
    <section class="charts">
      <div class="glass chart"><h2>Spending by category</h2><canvas id="pie"></canvas><p class="empty" id="pie-empty" hidden>No expenses this month. Add one from Transactions.</p></div>
      <div class="glass chart"><h2>Income vs expenses</h2><canvas id="bar"></canvas></div>
      <div class="glass chart wide"><h2>Monthly spending trend</h2><canvas id="line"></canvas></div>
    </section>`;
  $('#month').onchange = run(loadSummary);
  await loadSummary();
};

const COLORS = ['#7c5cff', '#5b8dff', '#3ddc97', '#ffb454', '#ff6b81', '#4fd1e8', '#c084fc', '#94a3b8'];
function draw(id, config) {
  if (state.charts[id]) state.charts[id].destroy();
  state.charts[id] = new Chart($('#' + id), config);
}

async function loadSummary() {
  Chart.defaults.color = '#8b93b8';
  Chart.defaults.font.family = "'Space Grotesk', sans-serif";
  Chart.defaults.borderColor = 'rgba(255,255,255,.08)';
  const d = await api('/summary?month=' + encodeURIComponent($('#month').value));
  $('#income').textContent = inr(d.income);
  $('#expense').textContent = inr(d.expense);
  const sv = $('#savings'); sv.textContent = inr(d.savings);
  sv.className = 'mono ' + (d.savings >= 0 ? 'income' : 'expense');

  const has = d.categories.values.length > 0;
  $('#pie').hidden = !has; $('#pie-empty').hidden = has;
  if (has) draw('pie', { type: 'pie',
    data: { labels: d.categories.labels, datasets: [{ data: d.categories.values, backgroundColor: COLORS, borderWidth: 0 }] },
    options: { plugins: { legend: { position: 'bottom' } } } });
  else if (state.charts.pie) { state.charts.pie.destroy(); delete state.charts.pie; }

  draw('bar', { type: 'bar', data: { labels: d.monthly.labels, datasets: [
    { label: 'Income', data: d.monthly.income, backgroundColor: '#3ddc97', borderRadius: 6 },
    { label: 'Expenses', data: d.monthly.expense, backgroundColor: '#ff6b81', borderRadius: 6 }] },
    options: { scales: { y: { beginAtZero: true } } } });
  draw('line', { type: 'line', data: { labels: d.monthly.labels, datasets: [
    { label: 'Spending', data: d.monthly.expense, borderColor: '#7c5cff', backgroundColor: 'rgba(124,92,255,.18)',
      fill: true, tension: .35, pointRadius: 4 }] },
    options: { scales: { y: { beginAtZero: true } } } });
}

/* ---------- Transactions ---------- */
const catOptions = (type, sel) => state.cats.filter(c => c.type === type)
  .map(c => `<option value="${c.id}" ${c.id === sel ? 'selected' : ''}>${esc(c.name)}</option>`).join('');

function txForm(t) {
  const type = t ? t.type : 'expense';
  return `<section class="glass panel"><h2>${t && t.id ? 'Edit transaction' : 'Add transaction'}</h2>
    <form id="tx">
      <label>Type<select name="type" id="t-type">
        <option value="expense" ${type === 'expense' ? 'selected' : ''}>Expense</option>
        <option value="income" ${type === 'income' ? 'selected' : ''}>Income</option></select></label>
      <label>Category<select name="category_id" id="t-cat" required>${catOptions(type, t && t.category_id)}</select></label>
      <label>Amount (₹)<input type="number" name="amount" step="0.01" min="0.01" value="${t ? t.amount : ''}" required></label>
      <label>Date<input type="date" name="date" value="${t ? t.date : today()}" required></label>
      <label>Description<input name="description" maxlength="255" value="${esc(t ? t.description : '')}"></label>
      <div class="row"><button class="btn" type="submit">${t && t.id ? 'Save changes' : 'Add transaction'}</button>
        <button class="btn ghost" type="button" id="t-cancel">Cancel</button></div>
    </form></section>`;
}

views.transactions = async () => {
  const q = new URLSearchParams(state.filter).toString();
  const { transactions: rows } = await api('/transactions?' + q);
  const f = state.filter;
  view.innerHTML = `
    <div class="row between"><h1>Transactions</h1><button class="btn" id="add">Add transaction</button></div>
    <div id="form-slot"></div>
    <form class="row filters" id="flt">
      <select name="type"><option value="">All types</option>
        <option value="income" ${f.type === 'income' ? 'selected' : ''}>Income</option>
        <option value="expense" ${f.type === 'expense' ? 'selected' : ''}>Expense</option></select>
      <input type="month" name="month" value="${f.month}">
      <button class="btn ghost" type="submit">Filter</button>
      <button class="link muted" type="button" id="clr">Clear</button>
    </form>
    <div class="glass table-wrap">${rows.length ? `<table>
      <thead><tr><th>Date</th><th>Category</th><th>Description</th><th class="r">Amount</th><th></th></tr></thead><tbody>
      ${rows.map(r => `<tr><td class="mono">${day(r.date)}</td><td>${esc(r.category)}</td><td>${esc(r.description)}</td>
        <td class="r mono ${r.type}">${r.type === 'income' ? '+' : '−'}${inr(r.amount)}</td>
        <td class="r"><div class="actions"><button class="link" data-edit="${r.id}">Edit</button>
        <button class="link danger" data-del="${r.id}">Delete</button></div></td></tr>`).join('')}
      </tbody></table>` : '<p class="empty">No transactions yet. Add your first income or expense.</p>'}</div>`;

  const openForm = t => {
    $('#form-slot').innerHTML = txForm(t);
    const typeSel = $('#t-type');
    typeSel.onchange = () => { $('#t-cat').innerHTML = catOptions(typeSel.value); };
    $('#t-cancel').onclick = () => { $('#form-slot').innerHTML = ''; };
    $('#tx').onsubmit = run(async e => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(e.target));
      if (t && t.id) { await api('/transactions/' + t.id, 'PUT', data); toast('Transaction updated.'); }
      else { await api('/transactions', 'POST', data); toast('Transaction added.'); }
      views.transactions();
    });
    $('#form-slot').scrollIntoView({ behavior: 'smooth' });
  };
  $('#add').onclick = () => openForm(null);
  $('#flt').onsubmit = e => { e.preventDefault(); state.filter = Object.fromEntries(new FormData(e.target)); views.transactions(); };
  $('#clr').onclick = () => { state.filter = { type: '', month: '' }; views.transactions(); };
  view.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => openForm(rows.find(r => r.id == b.dataset.edit)));
  view.querySelectorAll('[data-del]').forEach(b => b.onclick = run(async () => {
    if (!confirm('Delete this transaction?')) return;
    await api('/transactions/' + b.dataset.del, 'DELETE'); toast('Transaction deleted.'); views.transactions();
  }));
};

/* ---------- Categories ---------- */
views.categories = async () => {
  state.cats = (await api('/categories')).categories;
  const list = kind => {
    const items = state.cats.filter(c => c.type === kind);
    return `<div class="glass chart"><h2>${kind === 'expense' ? 'Expense' : 'Income'}</h2><ul class="cat-list">
      ${items.map(c => `<li>${esc(c.name)}<button class="link danger" data-cdel="${c.id}">Delete</button></li>`).join('')
        || `<li class="muted">No ${kind} categories yet.</li>`}</ul></div>`;
  };
  view.innerHTML = `<h1>Categories</h1>
    <form class="row filters" id="cf"><input name="name" placeholder="New category name" maxlength="60" required>
      <select name="type"><option value="expense">Expense</option><option value="income">Income</option></select>
      <button class="btn" type="submit">Add category</button></form>
    <section class="charts">${list('expense')}${list('income')}</section>`;
  $('#cf').onsubmit = run(async e => {
    e.preventDefault();
    await api('/categories', 'POST', Object.fromEntries(new FormData(e.target)));
    toast('Category added.'); views.categories();
  });
  view.querySelectorAll('[data-cdel]').forEach(b => b.onclick = run(async () => {
    if (!confirm('Delete this category?')) return;
    await api('/categories/' + b.dataset.cdel, 'DELETE'); toast('Category deleted.'); views.categories();
  }));
};

/* ---------- Profile ---------- */
views.profile = async () => {
  const { user } = await api('/profile');
  view.innerHTML = `<section class="auth glass"><h1>Your profile</h1>
    <p class="muted mono">${esc(user.email)} · joined ${day(user.created_at.slice(0, 10))}</p>
    <form id="pf"><label>Name<input name="name" value="${esc(user.name)}" required></label>
      <label>Phone<input type="tel" name="phone" maxlength="15" value="${esc(user.phone)}"></label>
      <button class="btn" type="submit">Save profile</button></form></section>`;
  $('#pf').onsubmit = run(async e => {
    e.preventDefault();
    const r = await api('/profile', 'PUT', Object.fromEntries(new FormData(e.target)));
    state.user.name = r.user.name; toast('Profile saved.');
  });
};

/* ---------- Boot ---------- */
(async () => {
  try { state.user = (await api('/me')).user; } catch (e) {}
  state.user ? start() : authView('login');
})();