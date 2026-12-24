// Lector mínimo de Excel antiguo (.xls, BIFF8), el formato que descarga el banco.
// Devuelve la primera hoja como lista de filas: rows[fila][columna] = texto o número.
function parseXls(buffer) {
  const bytes = new Uint8Array(buffer);
  const dv = new DataView(buffer);
  if (bytes.length < 512 || dv.getUint32(0, true) !== 0xE011CFD0) throw new Error('No es un Excel .xls');

  // --- 1. Contenedor OLE2: localizar el flujo "Workbook" ---
  const size = 1 << dv.getUint16(0x1E, true);
  const offset = n => (n + 1) * size;
  const difat = [];
  for (let i = 0; i < 109; i++) difat.push(dv.getUint32(0x4C + i * 4, true));
  let next = dv.getUint32(0x44, true);
  for (let i = 0; i < dv.getUint32(0x48, true); i++) {
    for (let j = 0; j < size / 4 - 1; j++) difat.push(dv.getUint32(offset(next) + j * 4, true));
    next = dv.getUint32(offset(next) + size - 4, true);
  }
  const fat = [];
  for (let i = 0; i < dv.getUint32(0x2C, true); i++)
    for (let j = 0; j < size / 4; j++) fat.push(dv.getUint32(offset(difat[i]) + j * 4, true));

  const join = parts => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let pos = 0;
    for (const p of parts) { out.set(p, pos); pos += p.length; }
    return out;
  };
  const chain = start => {
    const parts = [];
    for (let s = start; s < 0xFFFFFFFA && parts.length <= fat.length; s = fat[s])
      parts.push(bytes.subarray(offset(s), offset(s) + size));
    return join(parts);
  };

  const dir = chain(dv.getUint32(0x30, true));
  const dd = new DataView(dir.buffer);
  let root, book;
  for (let p = 0; p + 128 <= dir.length; p += 128) {
    const len = dd.getUint16(p + 64, true);
    const name = new TextDecoder('utf-16le').decode(dir.subarray(p, p + Math.max(0, len - 2)));
    const entry = { start: dd.getUint32(p + 116, true), size: dd.getUint32(p + 120, true) };
    if (dir[p + 66] === 5) root = entry;
    if (name === 'Workbook' || name === 'Book') book = entry;
  }
  if (!book) throw new Error('Excel sin datos');

  let data;
  if (book.size >= dv.getUint32(0x38, true)) data = chain(book.start).subarray(0, book.size);
  else { // archivos muy pequeños: van en el "mini stream"
    const mini = chain(root.start);
    const table = chain(dv.getUint32(0x3C, true));
    const tv = new DataView(table.buffer);
    const parts = [];
    for (let s = book.start; s < 0xFFFFFFFA; s = tv.getUint32(s * 4, true)) parts.push(mini.subarray(s * 64, s * 64 + 64));
    data = join(parts).subarray(0, book.size);
  }

  // --- 2. Registros BIFF8 ---
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const records = [];
  for (let p = 0; p + 4 <= data.length;) {
    const id = v.getUint16(p, true), len = v.getUint16(p + 2, true);
    records.push({ id, start: p + 4, len });
    p += 4 + len;
  }

  const text = (from, chars, wide) => {
    let s = '';
    for (let i = 0; i < chars; i++) s += String.fromCharCode(wide ? v.getUint16(from + i * 2, true) : data[from + i]);
    return s;
  };

  // Tabla de textos compartidos (puede continuar en varios registros)
  function readSst(index) {
    const chunks = [records[index]];
    while (records[index + chunks.length] && records[index + chunks.length].id === 0x3C) chunks.push(records[index + chunks.length]);
    let c = 0, p = chunks[0].start + 8;
    const end = () => chunks[c].start + chunks[c].len;
    const u8 = () => { if (p >= end()) p = chunks[++c].start; return data[p++]; };
    const u16 = () => u8() | (u8() << 8);
    const u32 = () => (u16() | (u16() << 16)) >>> 0;
    const total = v.getUint32(chunks[0].start + 4, true);
    const list = [];
    for (let i = 0; i < total; i++) {
      let chars = u16();
      const flags = u8();
      let wide = flags & 1;
      const runs = flags & 8 ? u16() : 0;
      const ext = flags & 4 ? u32() : 0;
      let s = '';
      while (chars-- > 0) {
        if (p >= end()) { p = chunks[++c].start; wide = data[p++] & 1; }
        s += String.fromCharCode(wide ? u16() : u8());
      }
      for (let k = 0; k < runs * 4 + ext; k++) u8();
      list.push(s);
    }
    return list;
  }

  const rk = raw => {
    let n;
    if (raw & 2) n = raw >> 2;
    else {
      const d = new DataView(new ArrayBuffer(8));
      d.setUint32(4, (raw & 0xFFFFFFFC) >>> 0, true);
      n = d.getFloat64(0, true);
    }
    return raw & 1 ? n / 100 : n;
  };

  let sst = [], inSheet = false;
  const rows = [];
  const set = (r, c, value) => { (rows[r] = rows[r] || [])[c] = value; };
  for (let i = 0; i < records.length; i++) {
    const { id, start } = records[i];
    if (id === 0x00FC) sst = readSst(i);
    else if (id === 0x0809) inSheet = v.getUint16(start + 2, true) === 0x10;
    else if (id === 0x000A && inSheet) break;
    else if (inSheet) {
      const r = v.getUint16(start, true), c = v.getUint16(start + 2, true);
      if (id === 0x00FD) set(r, c, sst[v.getUint32(start + 6, true)]);
      else if (id === 0x0203) set(r, c, v.getFloat64(start + 6, true));
      else if (id === 0x027E) set(r, c, rk(v.getUint32(start + 6, true)));
      else if (id === 0x00BD) {
        for (let k = 0; k < (records[i].len - 6) / 6; k++) set(r, c + k, rk(v.getUint32(start + 6 + k * 6, true)));
      } else if (id === 0x0204) set(r, c, text(start + 9, v.getUint16(start + 6, true), data[start + 8] & 1));
      else if (id === 0x0006 && v.getUint16(start + 12, true) !== 0xFFFF) set(r, c, v.getFloat64(start + 6, true));
    }
  }
  return rows;
}
