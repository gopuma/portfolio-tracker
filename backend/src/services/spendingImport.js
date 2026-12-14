/**
 * Reading card and pay statements into spending items. Pure functions, no database: each
 * parser turns one export format into
 *
 *   { source, source_ref, spent_at: 'YYYY-MM-DD HH:MM:SS', merchant, amount, discount,
 *     kind: 'spend' | 'refund' | 'credit', status: 'ok' | 'cancelled' | 'unbilled',
 *     merchant_type, pay_method, billed_on }
 *
 * Amounts are whole won. `amount` is what left (positive) or came back (negative, for a
 * refund or a points credit); `discount` is the card's instant discount, already off the bill.
 *
 * `source_ref` identifies an item within its source, so importing the same statement twice
 * (or two overlapping ones) stores each item once.
 *
 * Formats:
 *   - hyundai  : Hyundai Card's 이용내역 copied from the web page (two lines per approval)
 *   - naverpay : Naver Pay's 결제내역 copied from the app/web (one field per line)
 *   - kb       : KB Kookmin Card's 과거이용내역 .xls, as rows of cells (see xlsReader.js)
 */

const won = s => {
  const n = Number(String(s ?? '').replace(/[,\s원]/g, ''));
  return Number.isFinite(n) ? Math.round(n) : null;
};
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;

/** Which format a pasted text is in, or null. */
export function detectFormat(text) {
  const s = String(text || '');
  if (/^\s*\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\t| {2,})/m.test(s) && /일시불|할부/.test(s)) return 'hyundai';
  if (/^금액[+-][\d,]+ ?원/m.test(s) && /^시간\d{1,2}:\d{2}/m.test(s)) return 'naverpay';
  return null;
}

/**
 * Hyundai Card: each approval is two lines,
 *   승인일시 | 카드번호 | 승인번호 | 포인트 사용금액 | 매출종류 | 할부기간
 *   취소일자 | 가맹점명 | 승인금액 | 할인금액 | 상품권 사용금액 | 요청방식(업종) | 청구(예정)일
 * Columns are tab-separated (two or more spaces once copied through some apps). A cancel
 * date in the second line's first column marks a cancelled approval (fuel pre-authorisations
 * are the usual case); a line with neither a cancel date nor a billing date was never billed.
 * The card number is not kept.
 */
export function parseHyundai(text) {
  const lines = String(text || '').split(/\r?\n/);
  const split = l => l.split(/\t| {2,}/).map(x => x.trim());
  const items = [];
  for (let i = 0; i < lines.length; i++) {
    const a = split(lines[i]);
    const m = DATETIME.exec(a[0] || '');
    if (!m || i + 1 >= lines.length) continue;
    let b = split(lines[i + 1]);
    i++;
    let cancelled = null;
    if (DATE.test(b[0] || '')) { cancelled = b[0]; b = b.slice(1); } else if (b[0] === '') b = b.slice(1);
    const [merchant, approved, discount, , type = '', billed = ''] = b;
    const amount = won(approved);
    if (!merchant || amount == null) continue;
    const approval = (a[2] || '').trim();
    items.push({
      source: 'hyundai',
      source_ref: approval && !/^0+$/.test(approval) ? approval : `${a[0]}|${merchant}|${amount}`,
      spent_at: `${m[1]} ${m[2]}`,
      merchant,
      amount,
      discount: won(discount) || 0,
      kind: amount < 0 ? 'refund' : 'spend',
      status: cancelled ? 'cancelled' : DATE.test(billed) ? 'ok' : 'unbilled',
      merchant_type: type || null,
      pay_method: (a[4] || '').trim() || null,
      billed_on: DATE.test(billed) ? billed : null,
    });
  }
  return items;
}

const NAVER_METHODS = ['NPay머니카드 사용', '결제 취소', '결제', '충전', '송금', '환불'];

/**
 * Naver Pay: one field per line, newest first, dates without a year:
 *   [날짜]MM.DD.   (only where the day changes)
 *   <merchant or product>
 *   시간HH:MM
 *   결제 | 결제 취소 | NPay머니카드 사용
 *   금액-6,262 원   (minus = paid, plus = refunded)
 *   삭제
 * `year` is the year of the newest item; walking down the list, a month later than the one
 * before means the list crossed into the previous year.
 */
export function parseNaverPay(text, year) {
  const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const items = [];
  const seen = new Map();
  let y = year, lastMonth = null, date = null, merchant = null, time = null, method = null;
  for (const line of lines) {
    let m;
    if ((m = /^(?:날짜)?(\d{1,2})\.(\d{1,2})\.$/.exec(line))) {
      const mo = Number(m[1]);
      if (lastMonth != null && mo > lastMonth) y -= 1;
      lastMonth = mo;
      date = `${y}-${String(mo).padStart(2, '0')}-${String(Number(m[2])).padStart(2, '0')}`;
      merchant = time = method = null;
    } else if ((m = /^시간(\d{1,2}):(\d{2})$/.exec(line))) {
      time = `${String(Number(m[1])).padStart(2, '0')}:${m[2]}:00`;
    } else if (NAVER_METHODS.includes(line)) {
      method = line;
    } else if ((m = /^금액([+-])([\d,]+) ?원$/.exec(line))) {
      if (!date || !merchant) continue;
      const amount = (m[1] === '-' ? 1 : -1) * won(m[2]);
      const at = `${date} ${time || '00:00:00'}`;
      const base = `${at}|${merchant}|${amount}`;
      const n = (seen.get(base) || 0) + 1; // two identical lines in one minute are two items
      seen.set(base, n);
      items.push({
        source: 'naverpay',
        source_ref: n > 1 ? `${base}|${n}` : base,
        spent_at: at,
        merchant,
        amount,
        discount: 0,
        kind: amount < 0 ? 'refund' : 'spend',
        status: 'ok',
        merchant_type: null,
        pay_method: method,
        billed_on: null,
      });
      merchant = time = method = null;
    } else if (line === '삭제') {
      // the app's delete button
    } else {
      merchant = line;
    }
  }
  return items;
}

const excelDate = v => {
  if (typeof v === 'number') return new Date(Date.UTC(1899, 11, 30) + v * 86_400_000).toISOString().slice(0, 10);
  const s = String(v || '').trim();
  return DATE.test(s) ? s : null;
};

/**
 * KB Kookmin Card 과거이용내역: the sheet's rows (arrays of cells). The header row names the
 * columns (순번, 카드번호, 청구일, 매출일, 승인시간, 취소여부, 매출금액, 할인금액, 승인번호,
 * 가맹점명); data rows follow it. 포인트리우선결제 rows are points paid toward the bill: a
 * credit, not a refund of anything bought. The card number is not kept.
 */
export function parseKbRows(rows) {
  const header = rows.findIndex(r => r.some(c => String(c).trim() === '순번') && r.some(c => String(c).includes('가맹점명')));
  if (header < 0) return [];
  const col = name => rows[header].findIndex(c => String(c).replace(/\s/g, '') === name);
  const c = {
    no: col('순번'), billed: col('청구일'), date: col('매출일'), time: col('승인시간'), cancel: col('취소여부'),
    amount: col('매출금액'), discount: col('할인금액'), approval: col('승인번호'), merchant: col('가맹점명'),
  };
  const items = [];
  for (const r of rows.slice(header + 1)) {
    if (!/^\d+$/.test(String(r[c.no] ?? '').trim())) continue;
    const date = excelDate(r[c.date]);
    const amount = won(r[c.amount]);
    const merchant = String(r[c.merchant] || '').trim();
    if (!date || amount == null || !merchant) continue;
    const time = /^\d{2}:\d{2}:\d{2}$/.test(String(r[c.time] || '').trim()) ? String(r[c.time]).trim() : '00:00:00';
    const approval = String(r[c.approval] ?? '').trim();
    const points = /포인트리/.test(merchant);
    items.push({
      source: 'kb',
      source_ref: approval && !/^0+$/.test(approval) ? `${date}|${approval}` : `${date} ${time}|${merchant}|${amount}`,
      spent_at: `${date} ${time}`,
      merchant,
      amount,
      discount: won(r[c.discount]) || 0,
      kind: points ? 'credit' : amount < 0 ? 'refund' : 'spend',
      // KB marks points credits 취소 too; only a real purchase marked 취소 is a cancellation.
      status: !points && String(r[c.cancel] || '').trim() === '취소' ? 'cancelled' : 'ok',
      merchant_type: null,
      pay_method: null,
      billed_on: excelDate(r[c.billed]),
    });
  }
  return items;
}
