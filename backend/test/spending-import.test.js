/**
 * Reading statements into spending items: the three formats, cancellations, refunds and
 * points credits, and the category rules. Samples are made up in each statement's layout.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { detectFormat, parseNh, parseHyundai, parseNaverPay, parseKbRows } from '../src/services/spendingImport.js';
import { categorize } from '../src/services/spendingCategories.js';

const NH = [
  '승인일시\t카드번호\t승인번호\t포인트 사용금액\t매출종류\t할부기간',
  '취소일자\t가맹점명\t승인금액\t할인금액\t상품권 사용금액\t요청방식\t청구',
  '(예정)일',
  '2026-03-02 08:36:41    1234-56**-****-0000    11110001    0    일시불    ',
  '한국맥도날드(유) 서울역DT점    5,200    0    0    패스트푸드점    2026-03-25',
  '2026-02-27 11:59:03\t1234-56**-****-0000\t11110002\t0\t일시불\t',
  '스타벅스 코리아\t10,500\t1,000\t0\t커피전문점\t2026-03-25',
  '2026-02-07 10:46:17    1234-56**-****-0000    11110003    0    일시불    ',
  '2026-02-07    (주)한빛에너지 셀프주유소    50,000    0    0    주유소    ',
  '2026-03-21 09:44:44    1234-56**-****-0000    11110004    0    일시불    ',
  '튼튼치과의원    990,000    0    0    일반.치과.한의원    ',
].join('\n');

test('nh: two lines per approval; a cancel date or no billing date keeps it out', () => {
  assert.equal(detectFormat(NH), 'nh');
  assert.ok(parseNh(NH).every(x => x.source === 'nh'));
  const [mc, sb, fuel, dental] = parseNh(NH);
  assert.deepEqual(
    { ref: mc.source_ref, at: mc.spent_at, merchant: mc.merchant, amount: mc.amount, status: mc.status, type: mc.merchant_type, billed: mc.billed_on },
    { ref: '11110001', at: '2026-03-02 08:36:41', merchant: '한국맥도날드(유) 서울역DT점', amount: 5200, status: 'ok', type: '패스트푸드점', billed: '2026-03-25' }
  );
  assert.equal(sb.discount, 1000);
  assert.equal(fuel.status, 'cancelled');
  assert.equal(fuel.merchant, '(주)한빛에너지 셀프주유소');
  assert.equal(dental.status, 'unbilled');
  assert.ok(!JSON.stringify(parseNh(NH)).includes('1234-56'), 'no card number is kept');
});

const HYUNDAI = [
  '이용일\t카드번호\t가맹점명\t이용금액\t관계\t할부\t사업자번호',
  '2026.03.04\t1***-****-****-00*\t동네빵집\t8,000\t본인\t\t\t000-00-00000',
  '2026.03.04\t1***-****-****-00*\tZERO 할인형 기본 0.7%할인\t-56\t본인\t\t\t000-00-00000',
  '2026.03.02    1***-****-****-00*    BURGER SHOP                TOKYO    9,100    본인         ',
  '2026.03.02    1***-****-****-00*    ZERO 할인형 기본 0.7%할인    -64    본인         ',
  '2026.03.01    1***-****-****-00*    ACME INC. 123456    460,000    본인         ',
  '2026.03.01    1***-****-****-00*    편의점    2,000    본인         ',
  '2026.03.01    1***-****-****-00*    편의점    2,000    본인         ',
  '2026.02.27    1***-****-****-00*    편의점    -2,000    본인         ',
  '합계        6 건    478,980            ',
].join('\n');

test('hyundai: one line per item; a discount line folds into the purchase above it', () => {
  assert.equal(detectFormat(HYUNDAI), 'hyundai');
  assert.equal(detectFormat(NH), 'nh');
  const items = parseHyundai(HYUNDAI);
  assert.equal(items.length, 6);
  const [bread, burger, acme, cu1, cu2, back] = items;
  assert.deepEqual(
    { ref: bread.source_ref, at: bread.spent_at, merchant: bread.merchant, amount: bread.amount, discount: bread.discount, source: bread.source },
    { ref: '2026-03-04|동네빵집|8000', at: '2026-03-04 00:00:00', merchant: '동네빵집', amount: 8000, discount: 56, source: 'hyundai' }
  );
  assert.equal(burger.merchant, 'BURGER SHOP TOKYO');
  assert.equal(burger.discount, 64);
  assert.equal(acme.merchant, 'ACME INC. 123456');
  assert.equal(acme.amount, 460000);
  assert.notEqual(cu1.source_ref, cu2.source_ref, 'two identical lines on one day are two items');
  assert.equal(back.kind, 'refund');
  assert.equal(items.reduce((s, x) => s + x.amount - x.discount, 0), 478980, 'matches the sheet total');
  assert.ok(!JSON.stringify(items).includes('1***') && !JSON.stringify(items).includes('000-00'), 'no card or business number is kept');
});

const NAVER = `12.14.
콩나물국밥 서울역점
시간12:03
결제
금액-6,262 원
삭제
날짜12.08.
맥도날드
시간17:13
결제 취소
금액+8,800 원
삭제
맥도날드
시간13:56
결제
금액-8,800 원
삭제
날짜01.03.
서울빵집
시간08:28
NPay머니카드 사용
금액-14,600 원
삭제`;

test('naverpay: dates without a year, refunds negative, year steps back across January', () => {
  assert.equal(detectFormat(NAVER), 'naverpay');
  const items = parseNaverPay(NAVER, 2027);
  assert.deepEqual(items.map(x => [x.spent_at, x.merchant, x.amount, x.kind, x.pay_method]), [
    ['2027-12-14 12:03:00', '콩나물국밥 서울역점', 6262, 'spend', '결제'],
    ['2027-12-08 17:13:00', '맥도날드', -8800, 'refund', '결제 취소'],
    ['2027-12-08 13:56:00', '맥도날드', 8800, 'spend', '결제'],
    ['2027-01-03 08:28:00', '서울빵집', 14600, 'spend', 'NPay머니카드 사용'],
  ]);
  // ...and a list that runs from January back into December belongs to two years.
  const across = parseNaverPay('01.02.\nA\n시간10:00\n결제\n금액-1,000 원\n12.30.\nB\n시간10:00\n결제\n금액-2,000 원', 2027);
  assert.deepEqual(across.map(x => x.spent_at.slice(0, 10)), ['2027-01-02', '2026-12-30']);
});

test('naverpay: two identical lines in the same minute are two items', () => {
  const twice = '05.01.\nCU\n시간10:00\n결제\n금액-1,000 원\nCU\n시간10:00\n결제\n금액-1,000 원';
  const items = parseNaverPay(twice, 2026);
  assert.equal(items.length, 2);
  assert.notEqual(items[0].source_ref, items[1].source_ref);
});

test('kb: rows found by their header; points credits are credits, Excel dates read', () => {
  const rows = [
    ['', 'KB국민카드 과거이용내역'],
    ['', '순번', '카드번호', '', '', '청구일', '', '매출일', '승인시간', '취소여부', '할부기간', '청구회차', '', '매출금액', '', '', '할인금액', '승인번호', '가맹점명'],
    ['', 1, '1234-56**-****-0000', '', '', 46048, '', 46035, '', '취소', 0, 0, '', -1709, '', '', 0, '', '포인트리우선결제(이용대금)'],
    ['', 2, '1234-56**-****-0000', '', '', 46078, '', 46043, '12:40:53', '정상', 0, 0, '', 10900, '', '', 0, '12345678', '초록 샐러드도시락'],
    ['', 3, '1234-56**-****-0000', '', '', 46078, '', 46076, '00:00:00', '정상', 0, 0, '', 300000, '', '', 0, '654321', 'Preply'],
  ];
  const [pts, salad, preply] = parseKbRows(rows);
  assert.deepEqual([pts.kind, pts.status, pts.amount, pts.spent_at.slice(0, 10)], ['credit', 'ok', -1709, '2026-01-13']);
  assert.deepEqual([salad.spent_at, salad.source_ref, salad.billed_on], ['2026-01-21 12:40:53', '2026-01-21|12345678', '2026-02-25']);
  assert.equal(preply.amount, 300000);
  assert.equal(parseKbRows([['nothing here']]).length, 0);
});

test('categorize: merchant name first, then the card’s merchant type, then other', () => {
  const c = (merchant, merchant_type = null) => categorize({ merchant, merchant_type });
  assert.equal(c('한국맥도날드(유) 서울역DT점', '패스트푸드점'), 'dining');
  assert.equal(c('맥도날드'), 'dining');
  assert.equal(c('Preply'), 'education');
  assert.equal(c('CLAUDE.AI SUBSCRIPTION'), 'subscriptions');
  assert.equal(c('MEGAドンキ渋谷本店'), 'travel');
  assert.equal(c('(주)티머니 지하철', 'RF교통기관(수수료후취)'), 'transport');
  assert.equal(c('트레이더스 홀세일클럽 서울역점', '대형마트'), 'groceries');
  assert.equal(c('(주)동네마트'), 'groceries');
  assert.equal(c('스마트로(어딘가)'), 'other');                // 스마트 is not a 마트
  assert.equal(c('씨유(CU) 서울역점', '편의점'), 'groceries');
  assert.equal(c('블랑제리 알베올레', '제과점/아이스크림점'), 'cafe');
  assert.equal(c('튼튼화재보험(주)', '손해보험'), 'bills');
  assert.equal(c('포인트리우선결제(이용대금)'), 'points');
  assert.equal(c('어딘가 식당', '한식'), 'dining');        // by type only
  assert.equal(c('네이버페이'), 'other');                    // nothing to go on
});

import { fixedItems, fixedYears, parseFixedRule } from '../src/services/spendingFixed.js';

test('fixed costs: one item a month from the first month, up to the last or to today', () => {
  const rules = [
    { id: 1, label: '월세', category: 'housing', amount: 500000, starts_on: '2026-01', ends_on: null },
    { id: 2, label: '헬스장', category: 'leisure', amount: 50000, starts_on: '2025-11', ends_on: '2026-02' },
  ];
  const y26 = fixedItems(rules, 2026, '2026-12-14');
  assert.equal(y26.filter(x => x.fixed_id === 1).length, 12);
  assert.deepEqual(y26.filter(x => x.fixed_id === 2).map(x => x.spent_at), ['2026-01-01 00:00', '2026-02-01 00:00']);
  assert.deepEqual(fixedItems(rules, 2025, '2026-12-14').map(x => x.id), ['fixed-2-2025-11', 'fixed-2-2025-12']);
  assert.equal(fixedItems(rules, 2026, '2026-03-05').filter(x => x.fixed_id === 1).length, 3, 'never ahead of today');
  assert.deepEqual(fixedYears(rules, '2026-12-14').sort(), [2025, 2026]);
});

test('fixed costs: a rule is checked before it is stored', () => {
  const ok = { label: '월세', category: 'housing', amount: 500000, starts_on: '2026-01' };
  assert.deepEqual(parseFixedRule(ok), ok);
  assert.throws(() => parseFixedRule({ ...ok, amount: 0 }), /amount/);
  assert.throws(() => parseFixedRule({ ...ok, amount: 1.5 }), /amount/);
  assert.throws(() => parseFixedRule({ ...ok, category: 'rent' }), /category/);
  assert.throws(() => parseFixedRule({ ...ok, starts_on: '2026-13' }), /starts_on/);
  assert.throws(() => parseFixedRule({ ...ok, ends_on: '2025-12' }), /before/);
  assert.deepEqual(parseFixedRule({ ends_on: '' }, { partial: true }), { ends_on: null });
});

import { parseSubsidyRule } from '../src/services/spendingSubsidy.js';

test('subsidy rules: a shop-name keyword and a whole percentage from 1 to 100', () => {
  assert.deepEqual(parseSubsidyRule({ keyword: ' Preply ', share_pct: 80 }), { keyword: 'Preply', share_pct: 80 });
  assert.throws(() => parseSubsidyRule({ keyword: '', share_pct: 80 }), /keyword/);
  assert.throws(() => parseSubsidyRule({ keyword: 'x', share_pct: 0 }), /share_pct/);
  assert.throws(() => parseSubsidyRule({ keyword: 'x', share_pct: 101 }), /share_pct/);
  assert.deepEqual(parseSubsidyRule({ share_pct: 50 }, { partial: true }), { share_pct: 50 });
});
