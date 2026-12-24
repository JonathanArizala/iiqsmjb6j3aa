'use strict';
// Todos los datos viven SOLO en el almacenamiento del navegador de este móvil.
const KEY = 'cuentas-casa-v1';
const IGNORE = 'ignore';
// Movimientos que no son gasto (pago y recarga de la tarjeta): se contarían dos veces
const CARD_PAYMENT = /TARJ\.?\s*CRDTO|PAGO RECIBO \d|ABONO EN TARJETA|TRASPASO A \d{12,}/i;

const emptyState = () => ({
  v: 1,
  cats: [
    { id: 'ahorro', name: 'Inversiones y Ahorro', pct: 35 },
    { id: 'casa', name: 'Gastos de casa', pct: 12 },
    { id: 'indiv', name: 'Gastos individuales', pct: 28 },
    { id: 'transp', name: 'Transporte y Viajes', pct: 10 },
    { id: 'ocio', name: 'Deseos y Ocio', pct: 15 },
  ],
  names: { me: 'Yo', partner: 'Mi pareja' },
  carry: 0,          // ocio acumulado antes del primer mes
  months: {},        // 'AAAA-MM': { income, pcts, joint:{total,me,partner}, inv:{id:{put,val}} }
  tx: [],
  products: [],
  rules: {},         // concepto -> último apartado elegido
  lastBackup: null,
});

let state = load();
let tab = 'resumen';
let month = new Date().toLocaleDateString('sv').slice(0, 7);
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
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const field = n => n === undefined || n === null ? '' : String(n).replace('.', ',');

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
  toast.timer = setTimeout(() => t.classList.remove('show'), 5000);
}

function addMonths(m, n) {
  const [y, mm] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mm - 1 + n, 1)).toISOString().slice(0, 7);
}
const monthName = m => new Date(m + '-15').toLocaleDateString('es-ES', { month: 'short', year: '2-digit' });

// ---------- cálculos ----------
const monthData = m => state.months[m] || {};
const editMonth = () => (state.months[month] = state.months[month] || {});
const pct = (m, id) => monthData(m).pcts?.[id] ?? state.cats.find(c => c.id === id).pct;
const budget = (m, id) => round((monthData(m).income || 0) * pct(m, id) / 100);
// Gasto en positivo; las devoluciones y Bizum recibidos restan
const spent = (m, id) => round(-state.tx.filter(t => t.month === m && t.cat === id).reduce((a, t) => a + t.amount, 0)) || 0;

// Ocio: lo que sobra (o falta) pasa al mes siguiente
function ocio(m) {
  const first = Object.keys(state.months).filter(k => state.months[k].income).sort()[0];
  let carry = state.carry;
  if (first && first < m)
    for (let k = first; k < m; k = addMonths(k, 1)) carry = round(carry + budget(k, 'ocio') - spent(k, 'ocio'));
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
  return { items, put: round(items.reduce((a, i) => a + i.put, 0)), val: round(items.reduce((a, i) => a + i.val, 0)) };
}

function split(total, me, partner) {
  const a = round(total * me / (me + partner));
  return [a, round(total - a)];
}

// ---------- pantallas ----------
const kv = (label, value, cls = '') => `<div class="kv"><span>${label}</span><strong class="${cls}">${value}</strong></div>`;
const sign = n => n < 0 ? 'bad' : '';

const screens = {
  resumen() {
    const o = ocio(month), inv = investments(month), gain = round(inv.val - inv.put);
    const expense = round(state.cats.filter(c => c.id !== 'ahorro').reduce((a, c) => a + spent(month, c.id), 0));
    const pending = state.tx.filter(t => t.month === month && !t.cat).length;
    const j = monthData(month).joint;
    const months = [...Array(12)].map((_, i) => addMonths(month, i - 11));
    const history = months.map(m => ({ m, val: investments(m).val }));
    const max = Math.max(1, ...history.map(h => h.val));
    const backupOld = state.tx.length + Object.keys(state.months).length > 0 &&
      (!state.lastBackup || Date.now() - state.lastBackup > 30 * 864e5);
    return `
      ${backupOld ? '<section><p class="bad">Hace tiempo que no haces copia de seguridad.</p><button data-act="backup" class="primary">Ir a la copia</button></section>' : ''}
      <section><h2>Ocio disponible</h2><div class="big ${sign(o.left)}">${eur(o.left)}</div>
        <div class="muted">${eur(o.base)} de este mes, ${eur(o.carry)} acumulado, ${eur(o.used)} gastado</div></section>
      <section><h2>Este mes</h2>
        ${kv('Ingresos', eur(monthData(month).income || 0))}
        ${kv('Gastos (sin ahorro)', eur(expense))}
        ${kv('Ahorro apartado', eur(spent(month, 'ahorro')))}
        ${j?.total && j.me && j.partner ? kv('A la conjunta, ' + esc(state.names.me), eur(split(j.total, j.me, j.partner)[0])) : ''}
        ${pending ? kv('Movimientos sin apartado', pending, 'bad') : ''}</section>
      <section><h2>Ahorro e inversiones</h2><div class="big">${eur(inv.val)}</div>
        <div class="muted">Aportado ${eur(inv.put)}, <span class="${sign(gain)}">diferencia ${eur(gain)}</span></div>
        <svg viewBox="0 0 240 100" preserveAspectRatio="none" role="img" aria-label="Evolución de 12 meses">
          ${history.map((h, i) => `<rect x="${i * 20 + 3}" width="14" y="${100 - 98 * Math.max(0, h.val) / max}" height="${98 * Math.max(0, h.val) / max}"><title>${monthName(h.m)}: ${eur(h.val)}</title></rect>`).join('')}
        </svg></section>
      <section><h2>Mes a mes</h2><table><tr><th>Mes</th><th>Gastos</th><th>Ocio libre</th><th>Invertido</th></tr>
        ${months.slice().reverse().filter(m => state.months[m] || state.tx.some(t => t.month === m)).map(m => `<tr><td>${monthName(m)}</td>
          <td>${eur(round(state.cats.filter(c => c.id !== 'ahorro').reduce((a, c) => a + spent(m, c.id), 0)))}</td>
          <td class="${sign(ocio(m).left)}">${eur(ocio(m).left)}</td><td>${eur(investments(m).val)}</td></tr>`).join('')}
      </table></section>`;
  },

  gastos() {
    const list = state.tx.filter(t => t.month === month).sort((a, b) => !!a.cat - !!b.cat || a.date.localeCompare(b.date));
    const options = t => `<option value="">— Elegir apartado —</option>` +
      state.cats.map(c => `<option value="${c.id}" ${t.cat === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('') +
      `<option value="${IGNORE}" ${t.cat === IGNORE ? 'selected' : ''}>No contar</option>`;
    return `
      <section><label>Ingreso neto del mes (€)<input id="income" inputmode="decimal" value="${field(monthData(month).income)}"></label>
        ${state.cats.map(c => {
          const b = budget(month, c.id), s = spent(month, c.id);
          return `<div class="kv"><span>${esc(c.name)} <span class="muted">${pct(month, c.id)} %</span></span>
            <strong class="${sign(b - s)}">${eur(round(b - s))}</strong></div>
            <div class="muted">${eur(s)} de ${eur(b)}</div><progress max="${b || 1}" value="${Math.max(0, s)}"></progress>`;
        }).join('')}
        <div class="muted">En ocio no se incluye el acumulado; míralo en Resumen.</div></section>
      <section><h2>Importar del banco</h2><input type="file" id="bank" accept=".xls,application/vnd.ms-excel" multiple></section>
      <section><h2>Añadir a mano</h2><form id="manual">
        <label>Concepto<input name="concept" required></label>
        <div class="row"><label>Fecha<input type="date" name="date" required value="${month}-01"></label>
        <label>Importe (€)<input name="amount" inputmode="decimal" required></label></div>
        <label class="row"><span>Es un ingreso o devolución</span><input type="checkbox" name="positive"></label>
        <button class="primary">Añadir</button></form></section>
      <section><h2>Movimientos (${list.length})</h2>
        <div class="muted">Si solo te toca una parte, cambia el importe. Los negativos son gastos.</div>
        ${list.map(t => `<div class="tx ${!t.cat ? 'pending' : t.cat === IGNORE ? 'ignored' : ''}" data-id="${t.id}">
          <div class="kv"><span class="concept">${esc(t.concept)}<br><span class="muted">${t.date.split('-').reverse().join('/')}${t.amount !== t.orig ? ', original ' + eur(t.orig) : ''}</span></span></div>
          <div class="row"><select data-field="cat" aria-label="Apartado">${options(t)}</select>
          <input data-field="amount" inputmode="decimal" aria-label="Importe" value="${field(t.amount)}">
          <button class="danger" data-act="delTx" aria-label="Borrar">✕</button></div></div>`).join('') || '<p class="muted">No hay movimientos este mes.</p>'}
      </section>`;
  },

  conjunta() {
    const j = monthData(month).joint || {};
    const previous = Object.keys(state.months).filter(k => k < month && state.months[k].joint?.total).sort().pop();
    const total = j.total ?? (previous ? state.months[previous].joint.total : undefined);
    const me = j.me ?? monthData(month).income;
    const ready = total > 0 && me > 0 && j.partner > 0;
    const parts = ready ? split(total, me, j.partner) : [];
    return `
      <section><form id="joint">
        <label>Total a meter este mes (€)<input name="total" inputmode="decimal" value="${field(total)}"></label>
        <label>Sueldo de ${esc(state.names.me)} (€)<input name="me" inputmode="decimal" value="${field(me)}"></label>
        <label>Sueldo de ${esc(state.names.partner)} (€)<input name="partner" inputmode="decimal" value="${field(j.partner)}"></label>
        <button class="primary">Calcular y guardar</button></form></section>
      ${ready ? `<section><h2>Cada uno mete</h2>
        ${kv(`${esc(state.names.me)} (${(100 * me / (me + j.partner)).toFixed(1).replace('.', ',')} %)`, eur(parts[0]))}
        ${kv(`${esc(state.names.partner)} (${(100 * j.partner / (me + j.partner)).toFixed(1).replace('.', ',')} %)`, eur(parts[1]))}</section>` : ''}`;
  },

  inversiones() {
    const inv = investments(month);
    return `
      <section><h2>Total</h2><div class="big">${eur(inv.val)}</div>
        <div class="muted">Aportado ${eur(inv.put)}, diferencia ${eur(round(inv.val - inv.put))}</div></section>
      ${inv.items.map(p => `<section><form class="product" data-id="${p.id}">
        <h2>${esc(p.name)} <span class="muted">${esc(p.type)}</span></h2>
        <div class="row"><label>Aportado en total (€)<input name="put" inputmode="decimal" value="${p.at ? field(p.put) : ''}"></label>
        <label>Vale ahora (€)<input name="val" inputmode="decimal" value="${p.at === month ? field(p.val) : ''}" placeholder="${p.at ? field(p.val) : ''}"></label></div>
        <div class="muted">${p.at ? `Diferencia ${eur(round(p.val - p.put))}. Último dato: ${monthName(p.at)}` : 'Sin datos todavía'}</div>
        <div class="row"><button class="primary">Guardar ${monthName(month)}</button>
        <button type="button" class="danger" data-act="delProduct">Eliminar</button></div></form></section>`).join('')}
      <section><h2>Nuevo producto</h2><form id="newProduct">
        <label>Nombre<input name="name" required></label>
        <label>Tipo<select name="type"><option>Fondo indexado</option><option>Cuenta remunerada</option><option>Criptomonedas</option><option>Otro</option></select></label>
        <button class="primary">Añadir</button></form></section>`;
  },

  ajustes() {
    return `
      <section><h2>Copia de seguridad</h2>
        <p class="muted">Se guarda cifrada con tu contraseña. Si la olvidas, la copia no se puede abrir.</p>
        <label>Contraseña (mínimo 8 caracteres)<input type="password" id="password" autocomplete="off"></label>
        <button data-act="export" class="primary">Exportar copia</button>
        <label>Restaurar una copia (usa la contraseña de arriba)<input type="file" id="restore" accept=".cuentas"></label></section>
      <section><form id="settings"><h2>Ajustes</h2>
        <label>Tu nombre<input name="me" value="${esc(state.names.me)}"></label>
        <label>Nombre de tu pareja<input name="partner" value="${esc(state.names.partner)}"></label>
        <label>Ocio acumulado al empezar (€)<input name="carry" inputmode="decimal" value="${field(state.carry)}"></label>
        <h2>Apartados (%)</h2>
        ${state.cats.map(c => `<div class="row"><label>Nombre<input name="name_${c.id}" value="${esc(c.name)}"></label>
          <label>%<input name="pct_${c.id}" inputmode="decimal" value="${field(c.pct)}"></label></div>`).join('')}
        <p class="muted">Los porcentajes se aplican desde el mes que tienes seleccionado. Los meses anteriores no cambian.</p>
        <button class="primary">Guardar ajustes</button></form></section>`;
  },
};

function render() {
  const y = scrollY;
  $('#month').value = month;
  view.innerHTML = screens[tab]();
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  scrollTo(0, y);
}
const go = name => { tab = name; render(); scrollTo(0, 0); };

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
  const col = { date: titles.indexOf('fecha'), concept: titles.indexOf('concepto'), amount: titles.findIndex(t => t.startsWith('importe')) };
  if (col.amount < 0) throw new Error('No encuentro la columna importe');
  const out = [];
  for (const r of rows.slice(head + 1)) {
    if (!r) continue;
    const date = toDate(r[col.date]), amount = num(r[col.amount]);
    const raw = String(r[col.concept] ?? '').replace(/\s+/g, ' ').trim();
    if (!date || amount === null || !raw) continue;
    // Los números largos (tarjetas, cuentas) no se guardan
    out.push({ date, amount: round(amount), concept: raw.replace(/\d{8,}(-\d)?/g, '····'), card: CARD_PAYMENT.test(raw) });
  }
  return out;
}

// Añade solo lo que no estaba (se puede importar el mismo archivo dos veces)
function addBank(list) {
  const keyOf = (t, amount) => `${t.date}|${t.concept}|${amount}`;
  const have = {};
  for (const t of state.tx) have[keyOf(t, t.orig)] = (have[keyOf(t, t.orig)] || 0) + 1;
  let added = 0;
  for (const b of list) {
    const key = keyOf(b, b.amount);
    if (have[key] > 0) { have[key]--; continue; }
    state.tx.push({ id: uid(), month: b.date.slice(0, 7), date: b.date, concept: b.concept, orig: b.amount, amount: b.amount,
      cat: b.card ? IGNORE : state.rules[ruleKey(b.concept)] || '' });
    added++;
  }
  return added;
}

async function importFiles(files) {
  let added = 0, total = 0;
  const months = [];
  for (const file of files) {
    try {
      const list = readBank(parseXls(await file.arrayBuffer()));
      total += list.length;
      added += addBank(list);
      months.push(...list.map(t => t.date.slice(0, 7)));
    } catch (e) { return toast(`${file.name}: ${e.message}`); }
  }
  save();
  if (months.length) month = months.sort().pop();
  render();
  toast(`${added} movimientos nuevos, ${total - added} ya estaban.`);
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
  link.download = `copia-${new Date().toLocaleDateString('sv')}.cuentas`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  toast('Copia exportada en Descargas.');
}

async function restoreBackup(file) {
  let data;
  try { data = await decrypt(await file.text(), $('#password').value); }
  catch { return toast('No se puede abrir: contraseña incorrecta o archivo dañado.'); }
  if (!confirm('Se sustituirán TODOS los datos actuales por los de la copia. ¿Continuar?')) return;
  state = Object.assign(emptyState(), data);
  save();
  go('resumen');
  toast('Copia restaurada.');
}

// ---------- eventos ----------
$('nav').addEventListener('click', e => { if (e.target.dataset.tab) go(e.target.dataset.tab); });
$('#openSettings').addEventListener('click', () => go('ajustes'));
$('#prev').addEventListener('click', () => { month = addMonths(month, -1); render(); });
$('#next').addEventListener('click', () => { month = addMonths(month, 1); render(); });
$('#month').addEventListener('change', e => { if (e.target.value) { month = e.target.value; render(); } });

view.addEventListener('click', e => {
  const act = e.target.dataset.act;
  if (act === 'backup') go('ajustes');
  if (act === 'export') exportBackup();
  if (act === 'delTx' && confirm('¿Borrar este movimiento?')) {
    state.tx = state.tx.filter(t => t.id !== e.target.closest('.tx').dataset.id);
    save(); render();
  }
  if (act === 'delProduct' && confirm('¿Eliminar el producto y todo su historial?')) {
    const id = e.target.closest('form').dataset.id;
    state.products = state.products.filter(p => p.id !== id);
    for (const m of Object.values(state.months)) delete m.inv?.[id];
    save(); render();
  }
});

view.addEventListener('change', e => {
  const el = e.target;
  if (el.id === 'bank') return importFiles([...el.files]);
  if (el.id === 'restore') return restoreBackup(el.files[0]);
  if (el.id === 'income') {
    const data = editMonth();
    data.income = num(el.value) || 0;
    data.pcts = data.pcts || Object.fromEntries(state.cats.map(c => [c.id, c.pct]));
    save(); return render();
  }
  const row = el.closest('.tx');
  if (!row) return;
  const t = state.tx.find(x => x.id === row.dataset.id);
  if (el.dataset.field === 'cat') {
    t.cat = el.value;
    if (t.cat && t.cat !== IGNORE) {
      state.rules[ruleKey(t.concept)] = t.cat;
      // Propone el mismo apartado a los iguales que aún no lo tienen
      for (const other of state.tx) if (!other.cat && ruleKey(other.concept) === ruleKey(t.concept)) other.cat = t.cat;
    }
  } else if (num(el.value) !== null) t.amount = round(num(el.value));
  save(); render();
});

view.addEventListener('submit', e => {
  e.preventDefault();
  const form = e.target, f = Object.fromEntries(new FormData(form));
  if (form.id === 'manual') {
    if (num(f.amount) === null) return toast('El importe no es un número.');
    const amount = round(Math.abs(num(f.amount))) * (f.positive ? 1 : -1);
    month = f.date.slice(0, 7);
    state.tx.push({ id: uid(), month, date: f.date, concept: f.concept.trim(), orig: amount, amount, cat: '' });
  } else if (form.id === 'joint') {
    editMonth().joint = { total: num(f.total) || 0, me: num(f.me) || 0, partner: num(f.partner) || 0 };
  } else if (form.id === 'newProduct') {
    state.products.push({ id: uid(), name: f.name.trim(), type: f.type });
  } else if (form.classList.contains('product')) {
    const before = investments(month).items.find(p => p.id === form.dataset.id);
    const put = num(f.put), val = num(f.val) ?? (before.at ? before.val : null);
    if (put === null || val === null) return toast('Rellena las dos cifras.');
    const data = editMonth();
    (data.inv = data.inv || {})[form.dataset.id] = { put, val };
  } else if (form.id === 'settings') {
    // Congela los porcentajes de los meses anteriores antes de cambiarlos
    for (const [k, data] of Object.entries(state.months))
      if (k < month && !data.pcts) data.pcts = Object.fromEntries(state.cats.map(c => [c.id, c.pct]));
    for (const c of state.cats) {
      c.name = f['name_' + c.id].trim() || c.name;
      c.pct = num(f['pct_' + c.id]) ?? c.pct;
    }
    for (const [k, data] of Object.entries(state.months))
      if (k >= month && data.pcts) data.pcts = Object.fromEntries(state.cats.map(c => [c.id, c.pct]));
    state.names = { me: f.me.trim() || 'Yo', partner: f.partner.trim() || 'Mi pareja' };
    state.carry = num(f.carry) || 0;
  }
  save(); render();
  const sum = round(state.cats.reduce((a, c) => a + c.pct, 0));
  toast(form.id === 'settings' && sum !== 100 ? `Guardado, pero los porcentajes suman ${sum} %.` : 'Guardado.');
});

render();
navigator.storage?.persist?.();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
