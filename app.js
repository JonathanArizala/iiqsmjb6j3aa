'use strict';
// Todos los datos viven SOLO en el almacenamiento del navegador de este móvil.
const KEY = 'cuentas-casa-v1';
const COVER = 'cuentas-casa-portada'; // imagen de portada elegida por ti
const IGNORE = 'ignore';
// Movimientos que no son gasto (pago y recarga de la tarjeta): se contarían dos veces
const CARD_PAYMENT = /TARJ\.?\s*CRDTO|PAGO RECIBO \d|ABONO EN TARJETA|TRASPASO A \d{12,}/i;
const TYPES = ['Cuenta remunerada', 'Fondo indexado', 'Criptomonedas', 'Otro'];

const emptyState = () => ({
  v: 1,
  setup: false,          // ¿se ha hecho la primera configuración?
  start: '2027-01-01',   // desde cuándo se cuentan los movimientos
  balance: null,         // { amount, date } de tu cuenta
  jointTotal: null,
  cats: [
    { id: 'ahorro', name: 'Inversiones y Ahorro', pct: 35 },
    { id: 'casa', name: 'Gastos de casa', pct: 12 },
    { id: 'indiv', name: 'Gastos individuales', pct: 28 },
    { id: 'transp', name: 'Transporte y Viajes', pct: 10 },
    { id: 'ocio', name: 'Deseos y Ocio', pct: 15 },
  ],
  names: { me: 'Jonathan', partner: 'Mi pareja' },
  carry: 0,              // ocio acumulado antes de empezar
  months: {},            // 'AAAA-MM': { income, pcts, joint:{total,me,partner}, inv:{id:{put,val}} }
  tx: [],
  products: [],
  rules: {},             // concepto -> último apartado elegido
  lastBackup: null,
});

const today = () => new Date().toLocaleDateString('sv');
let state = load();
let month = [today(), state.start].sort()[1].slice(0, 7);
let route = ['inicio'];
let ui = { skipped: new Set(), part: false, last: null, step: 1, found: null };
const $ = s => document.querySelector(s);
const view = $('#view');

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    return saved ? Object.assign(emptyState(), saved) : emptyState();
  } catch { return emptyState(); }
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); }
  catch { toast('NO se ha podido guardar. Exporta una copia.'); }
}

// ---------- utilidades ----------
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = n => n.toLocaleString('es-ES', { style: 'currency', currency: 'EUR', useGrouping: 'always' });
const round = n => Math.round(n * 100) / 100;
const sum = list => round(list.reduce((a, n) => a + n, 0));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const field = n => n === undefined || n === null ? '' : String(n).replace('.', ',');
const day = d => d.split('-').reverse().join('/');
const sign = n => n < 0 ? 'bad' : '';

// Acepta "1.234,56", "1234.56" o "-20". Devuelve null si está vacío o no es un número.
function num(value) {
  if (typeof value === 'number') return value;
  let s = String(value ?? '').replace(/[\s€]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  return s !== '' && isFinite(s) ? Number(s) : null;
}

function toast(message) {
  const t = $('#toast');
  t.textContent = message;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 4000);
}

function addMonths(m, n) {
  const [y, mm] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mm - 1 + n, 1)).toISOString().slice(0, 7);
}
const monthName = (m, long = true) => new Date(m + '-15').toLocaleDateString('es-ES', { month: long ? 'long' : 'short', year: long ? 'numeric' : '2-digit' });

// ---------- cálculos ----------
const monthData = m => state.months[m] || {};
const editMonth = m => (state.months[m] = state.months[m] || {});
const pct = (m, id) => monthData(m).pcts?.[id] ?? state.cats.find(c => c.id === id).pct;
const budget = (m, id) => round((monthData(m).income || 0) * pct(m, id) / 100);
const txOf = (m, id) => state.tx.filter(t => t.month === m && t.cat === id);
// Gasto en positivo; las devoluciones y Bizum recibidos restan
const spent = (m, id) => -sum(txOf(m, id).map(t => t.amount)) || 0;
const pending = () => state.tx.filter(t => !t.cat).sort((a, b) => a.date.localeCompare(b.date));

// Ocio: lo que sobra (o falta) pasa al mes siguiente
function ocio(m) {
  let carry = state.carry;
  for (let k = state.start.slice(0, 7); k < m; k = addMonths(k, 1)) carry = round(carry + budget(k, 'ocio') - spent(k, 'ocio'));
  const base = budget(m, 'ocio'), used = spent(m, 'ocio');
  return { base, carry, used, left: round(base + carry - used) };
}

// Último dato de cada inversión hasta el mes indicado
function investments(m) {
  const keys = Object.keys(state.months).filter(k => k <= m).sort().reverse();
  const items = state.products.map(p => {
    const k = keys.find(x => state.months[x].inv?.[p.id]);
    return { ...p, at: k, ...(k ? state.months[k].inv[p.id] : { put: 0, val: 0 }) };
  });
  return { items, put: sum(items.map(i => i.put)), val: sum(items.map(i => i.val)) };
}
const latest = () => investments('9999-12');

function split(total, me, partner) {
  const a = round(total * me / (me + partner));
  return [a, round(total - a)];
}

// ---------- piezas de pantalla ----------
const line = (label, value, go, cls = '') => go
  ? `<button class="line" data-go="${go}"><span>${label}</span><strong class="${cls}">${value}</strong></button>`
  : `<div class="line"><span>${label}</span><strong class="${cls}">${value}</strong></div>`;
const card = html => html ? `<div class="card">${html}</div>` : '';
const hero = (label, value, cls = '') => `<div class="hero"><small>${label}</small><strong class="${cls}">${value}</strong></div>`;
const input = (label, name, value, extra = 'inputmode="decimal"') => `<label>${label}<input name="${name}" value="${value}" ${extra}></label>`;
const months = () => `<div class="months"><button class="icon" data-act="prev" aria-label="Mes anterior">‹</button><strong>${monthName(month)}</strong><button class="icon" data-act="next" aria-label="Mes siguiente">›</button></div>`;
const cover = () => {
  const own = localStorage.getItem(COVER);
  return `<img class="cover" alt="" src="${own && own.startsWith('data:image/') ? esc(own) : 'portada.svg'}">`;
};
const chart = values => {
  const max = Math.max(1, ...values);
  return `<svg class="chart" viewBox="0 0 ${values.length * 20} 100" preserveAspectRatio="none">${values.map((v, i) =>
    `<rect x="${i * 20 + 3}" width="14" rx="3" y="${100 - 98 * Math.max(0, v) / max}" height="${98 * Math.max(0, v) / max}"/>`).join('')}</svg>`;
};
const productList = () => card(latest().items.map(p => line(esc(p.name), eur(p.val), 'producto/' + p.id)).join(''));
const newProductForm = `<form id="newProduct" class="card pad">
  ${input('Nombre', 'name', '', 'required')}
  <label>Tipo<select name="type">${TYPES.map(t => `<option>${t}</option>`).join('')}</select></label>
  <div class="row">${input('Aportado (€)', 'put', '')}${input('Vale (€)', 'val', '')}</div>
  <button class="plain">Añadir inversión</button></form>`;
const catInputs = () => state.cats.map(c => `<div class="row">${input('Apartado', 'name_' + c.id, esc(c.name), '')}${input('%', 'pct_' + c.id, field(c.pct))}</div>`).join('');

// ---------- pantallas: [título, contenido] ----------
const screens = {
  inicio() {
    const inv = latest(), account = state.balance?.amount || 0;
    const month0 = [today(), state.start].sort()[1].slice(0, 7);
    const left = ocio(month0).left;
    const backupOld = state.tx.length && (!state.lastBackup || Date.now() - state.lastBackup > 30 * 864e5);
    const groups = TYPES.filter(t => inv.items.some(p => p.type === t))
      .map(t => line(t, eur(sum(inv.items.filter(p => p.type === t).map(p => p.val))), 'tipo/' + TYPES.indexOf(t))).join('');
    return ['Jonathan', `${cover()}
      ${hero('Tienes en total', eur(round(account + inv.val)))}
      ${card(line('Cuenta', eur(account), 'saldo') + groups)}
      <button class="ocio" data-go="ocio"><span>Ocio disponible</span><strong class="${sign(left)}">${eur(left)}</strong></button>
      ${backupOld ? card(line('Haz una copia de seguridad', '', 'copia')) : ''}`];
  },

  saldo() {
    return ['Cuenta', `${hero(state.balance ? 'Saldo a ' + day(state.balance.date) : 'Sin saldo', eur(state.balance?.amount || 0))}
      <form id="balance" class="card pad">${input('Corregir saldo (€)', 'amount', field(state.balance?.amount))}<button class="primary">Guardar</button></form>`];
  },

  tipo(i) {
    const items = latest().items.filter(p => p.type === TYPES[i]);
    return [TYPES[i] || '', `${hero('Total', eur(sum(items.map(p => p.val))))}
      ${card(items.map(p => line(esc(p.name), eur(p.val), 'producto/' + p.id)).join(''))}`];
  },

  ocio() {
    const o = ocio(month);
    return ['Ocio', `${months()}${hero('Disponible', eur(o.left), sign(o.left))}
      ${card(line('De este mes', eur(o.base)) + line('Acumulado', eur(o.carry), '', sign(o.carry)) + line('Gastado', eur(o.used), 'apartado/ocio'))}`];
  },

  gastos() {
    const spentAll = sum(state.cats.filter(c => c.id !== 'ahorro').map(c => spent(month, c.id)));
    const ignored = txOf(month, IGNORE).length;
    return ['Gastos', `${months()}${hero('Gastado', eur(spentAll))}
      ${card(line('Ingresos', eur(monthData(month).income || 0), 'ingreso'))}
      ${card(state.cats.map(c => {
        const b = budget(month, c.id), s = spent(month, c.id);
        return `<button class="line" data-go="apartado/${c.id}"><span>${esc(c.name)}<progress max="${b || 1}" value="${Math.max(0, s)}"></progress></span>
          <strong class="${b && s > b ? 'bad' : ''}">${eur(s)}<span class="label">de ${eur(b)}</span></strong></button>`;
      }).join('') + (ignored ? line('No contados', ignored, 'apartado/' + IGNORE) : ''))}
      <button class="plain" data-go="nuevo">+ Añadir a mano</button>`];
  },

  apartado(id) {
    const c = state.cats.find(x => x.id === id);
    const list = txOf(month, id).sort((a, b) => a.date.localeCompare(b.date));
    return [c ? c.name : 'No contados', `${months()}${hero('Total', eur(c ? spent(month, id) : sum(list.map(t => t.amount))))}
      ${card(list.map(t => line(`${esc(t.concept)}<span class="label">${day(t.date)}</span>`, eur(t.amount), 'mov/' + t.id)).join('')) || '<p class="center label">Sin movimientos</p>'}`];
  },

  mov(id) {
    const t = state.tx.find(x => x.id === id);
    if (!t) return ['Movimiento', ''];
    return ['Movimiento', `${hero(`${esc(t.concept)} · ${day(t.date)}`, eur(t.amount))}
      <form id="move" data-id="${t.id}" class="card pad">
      <label>Apartado<select name="cat"><option value="">Sin clasificar</option>
        ${state.cats.map(c => `<option value="${c.id}" ${t.cat === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
        <option value="${IGNORE}" ${t.cat === IGNORE ? 'selected' : ''}>No contar</option></select></label>
      ${input('Importe que cuenta (€)', 'amount', field(t.amount))}
      <button class="primary">Guardar</button><button type="button" class="danger" data-act="delTx">Borrar</button></form>`];
  },

  ingreso() {
    return ['Ingresos', `${months()}<form id="income" class="card pad">${input('Ingreso neto (€)', 'income', field(monthData(month).income))}<button class="primary">Guardar</button></form>`];
  },

  nuevo() {
    return ['Añadir a mano', `<form id="manual" class="card pad">
      ${input('Concepto', 'concept', '', 'required')}
      ${input('Fecha', 'date', [today(), state.start].sort()[1], 'type="date" required')}
      ${input('Importe (€)', 'amount', '', 'inputmode="decimal" required')}
      <label>Tipo<select name="kind"><option value="-1">Gasto</option><option value="1">Ingreso o devolución</option></select></label>
      <button class="primary">Añadir</button></form>`];
  },

  importar() {
    const list = pending();
    const t = list.find(x => !ui.skipped.has(x.id)) || list[0];
    const picker = `<label class="card pad">Elegir Excel del banco<input type="file" id="bank" accept=".xls,application/vnd.ms-excel" multiple></label>`;
    const found = ui.found ? card(line(`Saldo del Excel<span class="label">${day(ui.found.date)}. Úsalo solo si es tu cuenta</span>`, eur(ui.found.amount))) +
      '<button class="plain" data-act="useBalance">Usar como mi saldo</button>' : '';
    if (!t) return ['Importar', `${picker}${found}<p class="center label">Nada pendiente de clasificar</p>`];
    const suggested = state.rules[ruleKey(t.concept)];
    return ['Importar', `<p class="center label">Quedan ${list.length}</p>
      ${hero(`${esc(t.concept)}<br>${day(t.date)}`, eur(t.amount))}
      ${ui.part ? `<label>Mi parte (€)<input id="part" inputmode="decimal" value="${field(Math.abs(t.amount))}"></label>` : ''}
      <div class="cats" data-id="${t.id}">
        ${state.cats.concat({ id: IGNORE, name: 'No contar' }).map(c => `<button data-cat="${c.id}" class="${suggested === c.id ? 'suggested' : ''}">${esc(c.name)}</button>`).join('')}
      </div>
      <div class="row"><button class="plain" data-act="part">Solo una parte</button><button class="plain" data-act="skip" data-id="${t.id}">Saltar</button></div>
      ${ui.last ? '<button class="plain" data-act="undo">Deshacer el anterior</button>' : ''}
      ${found}${picker}`];
  },

  conjunta() {
    const j = monthData(month).joint || {};
    const total = j.total ?? state.jointTotal;
    const me = j.me ?? monthData(month).income;
    const ready = total > 0 && me > 0 && j.partner > 0;
    const parts = ready ? split(total, me, j.partner) : [];
    return ['Conjunta', `${months()}
      ${ready ? card(line(esc(state.names.me), eur(parts[0])) + line(esc(state.names.partner), eur(parts[1]))) : ''}
      <form id="joint" class="card pad">
        ${input('Total a meter (€)', 'total', field(total))}
        ${input('Sueldo de ' + esc(state.names.me), 'me', field(me))}
        ${input('Sueldo de ' + esc(state.names.partner), 'partner', field(j.partner))}
        <button class="primary">Calcular</button></form>`];
  },

  inversiones() {
    const inv = latest(), gain = round(inv.val - inv.put);
    const end = [today(), state.start].sort()[1].slice(0, 7);
    return ['Inversión', `${hero('Valor actual', eur(inv.val))}
      <p class="center ${sign(gain)}">${gain >= 0 ? '+' : ''}${eur(gain)}</p>
      ${chart([...Array(12)].map((_, i) => investments(addMonths(end, i - 11)).val))}
      ${productList()}
      <button class="plain" data-go="producto-nuevo">+ Añadir inversión</button>`];
  },

  'producto-nuevo': () => ['Nueva inversión', newProductForm],

  producto(id) {
    const p = investments(month).items.find(x => x.id === id);
    if (!p) return ['Inversión', ''];
    const history = Object.keys(state.months).filter(k => state.months[k].inv?.[id]).sort().reverse();
    return [p.name, `${months()}${hero('Vale', eur(p.val))}
      <form id="product" data-id="${id}" class="card pad">
        <div class="row">${input('Aportado (€)', 'put', p.at ? field(p.put) : '')}${input('Vale (€)', 'val', p.at === month ? field(p.val) : '')}</div>
        <button class="primary">Guardar</button></form>
      ${card(history.map(k => line(monthName(k), eur(state.months[k].inv[id].val))).join(''))}
      <button class="danger" data-act="delProduct" data-id="${id}">Eliminar inversión</button>`];
  },

  ajustes() {
    return ['Ajustes', `${card(line('Nombres y apartados', '', 'apartados') + line('Punto de partida', '', 'partida') +
      line('Imagen de portada', '', 'portada') + line('Copia de seguridad', '', 'copia'))}`];
  },

  apartados() {
    return ['Nombres y apartados', `<form id="settings" class="card pad">
      ${input('Tu nombre', 'me', esc(state.names.me), '')}${input('Tu pareja', 'partner', esc(state.names.partner), '')}
      ${catInputs()}<button class="primary">Guardar</button></form>`];
  },

  partida() {
    return ['Punto de partida', `<form id="base" class="card pad">
      ${input('Empiezo el', 'start', state.start, 'type="date" required')}
      ${input('Saldo de tu cuenta (€)', 'amount', field(state.balance?.amount))}
      ${input('Ocio acumulado (€)', 'carry', field(state.carry))}
      <button class="primary">Guardar</button></form>`];
  },

  portada() {
    return ['Portada', `${cover()}
      <label class="card pad">Elegir imagen del móvil<input type="file" id="coverFile" accept="image/*"></label>
      <button class="plain" data-act="noCover">Volver al ninja</button>`];
  },

  copia() {
    return ['Copia de seguridad', `<div class="card pad">
      <label>Contraseña (mínimo 8)<input type="password" id="password" autocomplete="off"></label>
      <button data-act="export" class="primary">Exportar copia</button></div>
      <label class="card pad">Restaurar copia<input type="file" id="restore" accept=".cuentas"></label>
      <p class="center label">Si olvidas la contraseña, la copia no se abre.</p>`];
  },

  // Asistente de la primera vez
  inicial() {
    const steps = {
      1: ['Sobre ti', `<form id="step1" class="card pad">
          ${input('Empiezo el', 'start', state.start, 'type="date" required')}
          ${input('Tu nombre', 'me', esc(state.names.me), '')}${input('Tu pareja', 'partner', esc(state.names.partner), '')}
          ${catInputs()}<button class="primary">Siguiente</button></form>
          <button class="plain" data-go="copia">Tengo una copia</button>`],
      2: ['¿De dónde partes?', `<form id="step2" class="card pad">
          ${input('Saldo de tu cuenta (€)', 'amount', field(state.balance?.amount))}
          ${input('Ocio acumulado (€)', 'carry', field(state.carry))}
          <button class="primary">Siguiente</button></form>`],
      3: ['Tus inversiones', `${productList()}${newProductForm}<button class="primary" data-act="step4">Siguiente</button>`],
      4: ['Cuenta conjunta', `<form id="step4" class="card pad">
          ${input('Lo que soléis meter al mes (€)', 'total', field(state.jointTotal))}
          <button class="primary">Empezar</button></form>`],
    };
    const [title, html] = steps[ui.step];
    return [title, `<p class="center label">Paso ${ui.step} de 4</p>${html}`];
  },
};

function render() {
  const [name, param] = route;
  const [title, html] = (screens[name] || screens.inicio)(param);
  $('#title').textContent = title;
  // Bajo tu nombre: cuándo cambiaste por última vez el dinero que tienes
  if (name === 'inicio' && state.updated) {
    const small = document.createElement('small');
    small.textContent = day(state.updated);
    $('#title').append(small);
  }
  view.innerHTML = html;
  const tabs = ['inicio', 'gastos', 'importar', 'conjunta', 'inversiones'];
  const isTab = tabs.includes(name);
  $('#back').classList.toggle('hidden', isTab || (name === 'inicial' && ui.step === 1));
  $('#gear').classList.toggle('hidden', !state.setup || name === 'ajustes');
  $('#nav').classList.toggle('hidden', !state.setup);
  $('#badge').textContent = pending().length || '';
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
}
// La navegación usa el historial: el botón "atrás" de Android funciona
function go(path, replace) {
  route = path.split('/');
  history[replace ? 'replaceState' : 'pushState'](route, '');
  render();
  scrollTo(0, 0);
}
addEventListener('popstate', e => {
  route = e.state || ['inicio'];
  if (!state.setup && route[0] !== 'copia') route = ['inicial'];
  render();
});

// ---------- importación del banco ----------
function toDate(value) {
  if (typeof value === 'number') return new Date(Date.UTC(1899, 11, 30) + value * 864e5).toISOString().slice(0, 10);
  const m = String(value ?? '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
}

// Parte del concepto que se repite de un mes a otro (sin fechas ni números)
const ruleKey = c => c.toUpperCase().replace(/^COMPRA EN /, '').replace(/\*[A-Z0-9]*\d[A-Z0-9]*/g, '')
  .replace(/\.(ENE|FEB|MAR|ABR|MAY|JUN|JUL|AGO|SEP|OCT|NOV|DIC)\b/g, '').replace(/[\d·]+/g, '').trim();

function readBank(rows) {
  const head = rows.findIndex(r => r && r.some(c => /^fecha$/i.test(String(c).trim())) && r.some(c => /^concepto$/i.test(String(c).trim())));
  if (head < 0) throw new Error('No encuentro las columnas fecha y concepto');
  const titles = Array.from(rows[head], c => String(c ?? '').trim().toLowerCase());
  const col = { date: titles.indexOf('fecha'), concept: titles.indexOf('concepto'),
    amount: titles.findIndex(t => t.startsWith('importe')), balance: titles.indexOf('saldo') };
  if (col.amount < 0) throw new Error('No encuentro la columna importe');
  const list = [], balances = [];
  for (const r of rows.slice(head + 1)) {
    if (!r) continue;
    const date = toDate(r[col.date]), amount = num(r[col.amount]);
    const raw = String(r[col.concept] ?? '').replace(/\s+/g, ' ').trim();
    if (!date || amount === null || !raw) continue;
    const balance = col.balance < 0 ? null : num(r[col.balance]);
    if (balance !== null) balances.push({ date, amount: round(balance) });
    // Los números largos (tarjetas, cuentas) no se guardan
    list.push({ date, amount: round(amount), concept: raw.replace(/\d{8,}(-\d)?/g, '····'), card: CARD_PAYMENT.test(raw) });
  }
  // Saldo más reciente, esté el archivo ordenado de antiguo a nuevo o al revés
  if (balances.length && balances[0].date > balances[balances.length - 1].date) balances.reverse();
  return { list, balance: balances.pop() || null };
}

// Añade solo lo que no estaba (se puede importar el mismo archivo dos veces)
function addBank(list) {
  const keyOf = (t, amount) => `${t.date}|${t.concept}|${amount}`;
  const have = {};
  for (const t of state.tx) have[keyOf(t, t.orig)] = (have[keyOf(t, t.orig)] || 0) + 1;
  let added = 0;
  for (const b of list) {
    if (b.date < state.start) continue;
    const key = keyOf(b, b.amount);
    if (have[key] > 0) { have[key]--; continue; }
    state.tx.push({ id: uid(), month: b.date.slice(0, 7), date: b.date, concept: b.concept, orig: b.amount, amount: b.amount,
      cat: b.card ? IGNORE : '' });
    added++;
  }
  return added;
}

async function importFiles(files) {
  let added = 0;
  ui.found = null;
  for (const file of files) {
    try {
      const { list, balance } = readBank(parseXls(await file.arrayBuffer()));
      added += addBank(list);
      if (balance && balance.date >= state.start && (!ui.found || balance.date > ui.found.date)) ui.found = balance;
    } catch (e) { return toast(`${file.name}: ${e.message}`); }
  }
  save(); render();
  toast(added ? `${added} movimientos nuevos.` : `Nada nuevo desde el ${day(state.start)}.`);
}

// ---------- imagen de portada (se queda en el móvil) ----------
async function setCover(file) {
  try {
    const image = await createImageBitmap(file);
    const scale = Math.min(1, 900 / image.width);
    const canvas = document.createElement('canvas');
    canvas.width = image.width * scale;
    canvas.height = image.height * scale;
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    localStorage.setItem(COVER, canvas.toDataURL('image/jpeg', 0.85));
    render();
  } catch { toast('No se puede usar esa imagen.'); }
}

// ---------- copia de seguridad cifrada ----------
const b64 = bytes => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function cryptoKey(password, salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function encrypt(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await cryptoKey(password, salt),
    new TextEncoder().encode(JSON.stringify(state)));
  return JSON.stringify({ app: 'cuentas-casa', salt: b64(salt), iv: b64(iv), data: b64(new Uint8Array(data)) });
}

async function decrypt(text, password) {
  const file = JSON.parse(text);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(file.iv) },
    await cryptoKey(password, unb64(file.salt)), unb64(file.data));
  const data = JSON.parse(new TextDecoder().decode(plain));
  if (data.v !== 1 || !Array.isArray(data.tx)) throw new Error('Formato desconocido');
  return data;
}

async function exportBackup() {
  const password = $('#password').value;
  if (password.length < 8) return toast('La contraseña necesita al menos 8 caracteres.');
  state.lastBackup = Date.now();
  save();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([await encrypt(password)], { type: 'application/octet-stream' }));
  link.download = `copia-${today()}.cuentas`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  toast('Copia guardada en Descargas.');
}

async function restoreBackup(file) {
  let data;
  try { data = await decrypt(await file.text(), $('#password').value); }
  catch { return toast('Contraseña incorrecta o archivo dañado.'); }
  if (!confirm('Se sustituirán TODOS los datos actuales. ¿Continuar?')) return;
  state = Object.assign(emptyState(), data, { setup: true });
  save();
  go('inicio', true);
  toast('Copia restaurada.');
}

// ---------- eventos ----------
$('#nav').addEventListener('click', e => {
  const button = e.target.closest('button');
  if (button) { ui.part = false; go(button.dataset.tab); }
});
$('#gear').addEventListener('click', () => go('ajustes'));
$('#back').addEventListener('click', () => {
  if (route[0] === 'inicial') { ui.step--; render(); } else history.back();
});

view.addEventListener('click', e => {
  const button = e.target.closest('button');
  if (!button) return;
  const { go: path, act, cat } = button.dataset;
  if (path) return go(path);
  if (!act && !cat) return; // los botones de formulario los trata "submit"
  if (cat) { // clasificar al importar
    const t = state.tx.find(x => x.id === button.parentElement.dataset.id);
    ui.last = { id: t.id, amount: t.amount };
    const part = ui.part ? num($('#part').value) : null;
    if (part !== null) t.amount = round(Math.abs(part) * Math.sign(t.orig));
    t.cat = cat;
    if (cat !== IGNORE) state.rules[ruleKey(t.concept)] = cat;
    ui.part = false;
  } else if (act === 'prev') month = addMonths(month, -1);
  else if (act === 'next') month = addMonths(month, 1);
  else if (act === 'part') ui.part = !ui.part;
  else if (act === 'skip') {
    ui.skipped.add(button.dataset.id);
    if (pending().every(t => ui.skipped.has(t.id))) ui.skipped.clear();
    ui.part = false;
  } else if (act === 'undo') {
    const t = state.tx.find(x => x.id === ui.last.id);
    if (t) { t.cat = ''; t.amount = ui.last.amount; ui.skipped.delete(t.id); }
    ui.last = null;
  } else if (act === 'useBalance') { state.balance = ui.found; state.updated = today(); ui.found = null; toast('Saldo actualizado.'); }
  else if (act === 'delTx') {
    if (!confirm('¿Borrar este movimiento?')) return;
    state.tx = state.tx.filter(t => t.id !== button.closest('form').dataset.id);
    save(); return history.back();
  } else if (act === 'delProduct') {
    if (!confirm('¿Eliminar la inversión y su historial?')) return;
    state.products = state.products.filter(p => p.id !== button.dataset.id);
    state.updated = today();
    for (const m of Object.values(state.months)) delete m.inv?.[button.dataset.id];
    save(); return history.back();
  } else if (act === 'noCover') localStorage.removeItem(COVER);
  else if (act === 'step4') ui.step = 4;
  else if (act === 'export') return exportBackup();
  save(); render();
});

view.addEventListener('change', e => {
  const el = e.target;
  if (el.id === 'bank') importFiles([...el.files]);
  if (el.id === 'restore') restoreBackup(el.files[0]);
  if (el.id === 'coverFile') setCover(el.files[0]);
});

view.addEventListener('submit', e => {
  e.preventDefault();
  const form = e.target, f = Object.fromEntries(new FormData(form));
  const money = name => num(f[name]) ?? 0;
  const saveNames = () => { state.names = { me: f.me.trim() || 'Jonathan', partner: f.partner.trim() || 'Mi pareja' }; };
  const saveCats = () => {
    // Los meses anteriores conservan sus porcentajes
    for (const [k, data] of Object.entries(state.months))
      if (k < month && !data.pcts) data.pcts = Object.fromEntries(state.cats.map(c => [c.id, c.pct]));
    for (const c of state.cats) {
      c.name = f['name_' + c.id].trim() || c.name;
      c.pct = num(f['pct_' + c.id]) ?? c.pct;
    }
    for (const [k, data] of Object.entries(state.months))
      if (k >= month && data.pcts) data.pcts = Object.fromEntries(state.cats.map(c => [c.id, c.pct]));
    const total = sum(state.cats.map(c => c.pct));
    if (total !== 100) toast(`Ojo: los porcentajes suman ${total} %.`);
  };
  // El saldo solo cambia de fecha si cambia la cifra
  const saveBalance = date => {
    const amount = num(f.amount);
    if (amount !== null && amount !== state.balance?.amount) { state.balance = { amount, date }; state.updated = today(); }
  };
  const setStart = () => { state.start = f.start; month = [today(), f.start].sort()[1].slice(0, 7); };
  // Las inversiones de partida se apuntan en el mes anterior al inicio
  const startMonth = () => state.setup ? [today(), state.start].sort()[1].slice(0, 7) : addMonths(state.start.slice(0, 7), -1);
  let back = false;

  if (form.id === 'step1') { setStart(); saveNames(); saveCats(); ui.step = 2; }
  else if (form.id === 'step2') { saveBalance(state.start); state.carry = money('carry'); ui.step = 3; }
  else if (form.id === 'step4') {
    state.jointTotal = num(f.total);
    state.setup = true;
    save();
    return go('inicio', true);
  } else if (form.id === 'newProduct') {
    const id = uid(), data = editMonth(startMonth());
    state.products.push({ id, name: f.name.trim(), type: f.type });
    state.updated = today();
    (data.inv = data.inv || {})[id] = { put: money('put'), val: num(f.val) ?? money('put') };
    back = route[0] === 'producto-nuevo';
  } else if (form.id === 'product') {
    const before = investments(month).items.find(p => p.id === form.dataset.id);
    const put = num(f.put), val = num(f.val) ?? (before.at ? before.val : null);
    if (put === null || val === null) return toast('Rellena las dos cifras.');
    const data = editMonth(month);
    (data.inv = data.inv || {})[form.dataset.id] = { put, val };
    state.updated = today();
    toast('Guardado.');
  } else if (form.id === 'balance') { saveBalance(today()); back = true; }
  else if (form.id === 'income') {
    const data = editMonth(month);
    data.income = money('income');
    data.pcts = data.pcts || Object.fromEntries(state.cats.map(c => [c.id, c.pct]));
    back = true;
  } else if (form.id === 'move') {
    const t = state.tx.find(x => x.id === form.dataset.id);
    t.cat = f.cat;
    t.amount = round(num(f.amount) ?? t.amount);
    if (t.cat && t.cat !== IGNORE) state.rules[ruleKey(t.concept)] = t.cat;
    back = true;
  } else if (form.id === 'manual') {
    if (num(f.amount) === null) return toast('El importe no es un número.');
    const amount = round(Math.abs(num(f.amount))) * Number(f.kind);
    month = f.date.slice(0, 7);
    state.tx.push({ id: uid(), month, date: f.date, concept: f.concept.trim(), orig: amount, amount, cat: '' });
    save();
    return go('importar'); // para elegir apartado
  } else if (form.id === 'joint') {
    editMonth(month).joint = { total: money('total'), me: money('me'), partner: money('partner') };
    state.jointTotal = money('total');
  } else if (form.id === 'settings') { saveNames(); saveCats(); back = true; }
  else if (form.id === 'base') { setStart(); saveBalance(state.start); state.carry = money('carry'); back = true; }
  save();
  if (back) history.back(); else render();
});

go(state.setup ? 'inicio' : 'inicial', true);
navigator.storage?.persist?.();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
