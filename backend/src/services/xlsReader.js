/**
 * A minimal reader for old-style Excel files (.xls: BIFF8 inside an OLE compound file), the
 * format KB Kookmin Card's 과거이용내역 download comes in. Returns the first worksheet as
 * rows of cells (strings and numbers; dates stay Excel serial numbers). Formulas, formats
 * and styles are ignored. No dependency: the format is old and fixed, and a statement only
 * needs text and number cells.
 */

/** The bytes of the named stream ('Workbook', or 'Book' in older files) in an OLE file. */
function oleStream(buf) {
  if (buf.length < 512 || buf.readUInt32LE(0) !== 0xE011CFD0) throw new Error('Not an .xls file');
  const ssz = 1 << buf.readUInt16LE(30);
  const nFat = buf.readUInt32LE(44);
  const dirStart = buf.readInt32LE(48);
  let difStart = buf.readInt32LE(68), nDif = buf.readUInt32LE(72);
  const sector = n => buf.subarray(512 + n * ssz, 512 + (n + 1) * ssz);
  const difat = [];
  for (let i = 0; i < 109; i++) difat.push(buf.readInt32LE(76 + i * 4));
  while (nDif-- > 0 && difStart >= 0) {
    const s = sector(difStart);
    for (let i = 0; i < ssz / 4 - 1; i++) difat.push(s.readInt32LE(i * 4));
    difStart = s.readInt32LE(ssz - 4);
  }
  const fat = [];
  for (const s of difat.slice(0, nFat)) {
    const sec = sector(s);
    for (let i = 0; i < ssz / 4; i++) fat.push(sec.readInt32LE(i * 4));
  }
  const chain = start => {
    const parts = [];
    for (let n = start; n >= 0 && parts.length <= fat.length; n = fat[n]) parts.push(sector(n));
    return Buffer.concat(parts);
  };
  const dir = chain(dirStart);
  for (let i = 0; i + 128 <= dir.length; i += 128) {
    const e = dir.subarray(i, i + 128);
    const nameLen = e.readUInt16LE(64);
    const name = e.subarray(0, Math.max(nameLen - 2, 0)).toString('utf16le');
    if (name === 'Workbook' || name === 'Book') {
      const start = e.readInt32LE(116), size = e.readUInt32LE(120);
      if (size < 4096) throw new Error('Workbook stream too small for this reader');
      return chain(start).subarray(0, size);
    }
  }
  throw new Error('No workbook in this file');
}

function* records(wb) {
  for (let i = 0; i + 4 <= wb.length;) {
    const type = wb.readUInt16LE(i), len = wb.readUInt16LE(i + 2);
    yield [type, wb.subarray(i + 4, i + 4 + len)];
    i += 4 + len;
  }
}

/** An RK number: a compressed double or 30-bit integer, optionally ×100. */
function rk(v) {
  let x;
  if (v & 2) x = v >> 2;
  else {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(0, 0);
    b.writeUInt32LE((v & 0xFFFFFFFC) >>> 0, 4);
    x = b.readDoubleLE(0);
  }
  return v & 1 ? x / 100 : x;
}

/** The shared string table, whose strings may run across CONTINUE records. */
function readSst(first, continues) {
  const chunks = [first.subarray(8), ...continues];
  const unique = first.readUInt32LE(4);
  let ci = 0, pos = 0;
  const out = [];
  const nextChunk = () => { ci++; pos = 0; };
  for (let k = 0; k < unique; k++) {
    if (pos >= chunks[ci].length) nextChunk();
    let cur = chunks[ci];
    const cch = cur.readUInt16LE(pos), flags = cur[pos + 2];
    pos += 3;
    const runs = flags & 8 ? cur.readUInt16LE(pos) : 0; if (flags & 8) pos += 2;
    const ext = flags & 4 ? cur.readUInt32LE(pos) : 0; if (flags & 4) pos += 4;
    let wide = flags & 1, left = cch, s = '';
    while (left > 0) {
      cur = chunks[ci];
      if (pos >= cur.length) { nextChunk(); cur = chunks[ci]; wide = cur[0] & 1; pos = 1; }
      const width = wide ? 2 : 1;
      const take = Math.min(left, Math.floor((cur.length - pos) / width));
      const raw = cur.subarray(pos, pos + take * width);
      s += wide ? raw.toString('utf16le') : raw.toString('latin1');
      pos += raw.length; left -= take;
    }
    let skip = runs * 4 + ext;
    while (skip > 0) {
      const n = Math.min(skip, chunks[ci].length - pos);
      pos += n; skip -= n;
      if (skip > 0) nextChunk();
    }
    out.push(s);
  }
  return out;
}

/** The first worksheet of an .xls file (a Buffer) as rows of cells. */
export function readXls(buf) {
  const recs = [...records(oleStream(buf))];
  let sst = [];
  const at = recs.findIndex(([t]) => t === 0x00FC);
  if (at >= 0) {
    const conts = [];
    for (let i = at + 1; i < recs.length && recs[i][0] === 0x003C; i++) conts.push(recs[i][1]);
    sst = readSst(recs[at][1], conts);
  }
  const cells = new Map();
  let sheet = -1, rows = 0, cols = 0;
  const put = (r, c, v) => { cells.set(`${r},${c}`, v); rows = Math.max(rows, r + 1); cols = Math.max(cols, c + 1); };
  for (const [type, b] of recs) {
    if (type === 0x0809) { sheet++; if (sheet > 1) break; continue; } // BOF: 0 globals, 1 first sheet
    if (sheet !== 1) continue;
    if (type === 0x00FD) put(b.readUInt16LE(0), b.readUInt16LE(2), sst[b.readUInt32LE(6)] ?? '');          // LABELSST
    else if (type === 0x0203) put(b.readUInt16LE(0), b.readUInt16LE(2), b.readDoubleLE(6));                // NUMBER
    else if (type === 0x027E) put(b.readUInt16LE(0), b.readUInt16LE(2), rk(b.readUInt32LE(6)));            // RK
    else if (type === 0x00BD) {                                                                           // MULRK
      const r = b.readUInt16LE(0), c0 = b.readUInt16LE(2), n = (b.length - 6) / 6;
      for (let j = 0; j < n; j++) put(r, c0 + j, rk(b.readUInt32LE(4 + j * 6 + 2)));
    }
  }
  const out = [];
  for (let r = 0; r < rows; r++) {
    const row = [];
    for (let c = 0; c < cols; c++) row.push(cells.get(`${r},${c}`) ?? '');
    out.push(row);
  }
  return out;
}
