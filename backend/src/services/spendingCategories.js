/**
 * Spending categories and the rules that assign one to an imported item. A rule looks at the
 * merchant name first (it is the most specific thing a statement gives), then at the card
 * company's merchant type (업종: 패스트푸드점, 대형마트, …), then falls back to 'other'.
 * The page can change an item's category; that choice is kept when the statement is
 * imported again (see spending.js).
 */

export const CATEGORIES = [
  'dining', 'cafe', 'groceries', 'shopping', 'health', 'education', 'transport', 'travel',
  'housing', 'utilities', 'bills', 'subscriptions', 'leisure', 'personal', 'other', 'points',
];

// Checked in order: the first match wins.
const BY_MERCHANT = [
  ['points', /포인트리/],
  ['subscriptions', /CLAUDE|ANTHROPIC|GAMMA\.APP|NETFLIX|YOUTUBE|SPOTIFY|CHATGPT|OPENAI/i],
  ['education', /Preply|옴니넷|교보문고|영풍문고|알라딘|예스24|스터디카페/i],
  // Abroad: a Japanese name, or the trip's own bookings.
  ['travel', /[぀-ヿ]|^(SEIYU|7-ELEVEN|SOBAKICHI|SHINMARUNOUCHI\w*|DLCAFE\w*)$|KEIHINKYUKO|에어부산|대한항공|아시아나|제주항공|진에어|호텔스닷컴|Hotels\.com|아고다|마이리얼트립|신라스테이|렌트카|\bJAPAN\b|GINZA|kohisutando/i],
  ['bills', /보험|외교부|세외수입|우정사업본부|우체국|관리단|^\d{4}SMS$|NICE\(제주/],
  ['leisure', /CGV|롯데시네마|메가박스|캐리비안베이|미니언즈|노래|피트니스|헬스/],
  ['personal', /젠틀맨|나이스가이|헤어|미용실|바버/],
  ['transport', /티머니|지하철|^버스|택시|철도|에스알|주유소|주차|하이파킹|아마노|대산기획|카클리닉|모터스|교통 보증금|서울시_현장|충전소/],
  ['health', /의원|약국|치과|병원|안과|안경/],
  ['groceries', /피자치즈|팬피자|북엇|막국수|린트|초콜릿|깜빠뉴|프레드므아|밥상천하|주전부리|동문랜드|트레이더스|(?<!스)마트|홈플러스|더 프레시/],
  ['cafe', /커피|카페|cafe|베이커리|빵|베이글|브레드|파리바게뜨|뚜레쥬르|배스킨|베스킨|스타벅스|폴바셋|잠바주스|얼음왕국|요거트|크리머리|엘라스틴|알베올레|잎과콩|테라로사|투썸|러닝빈|미고|커프|델문도|소스페소|그레인G|재미야미|꽈배기|BAKERY|Patissiere/i],
  ['dining', /맥도날드|펄스맥|버거|쉐이크쉑|김밥|파이브가이즈|삼백집|우동|타코벨|Shrimp O\.G|싱글킹|BHC|치킨|짬뽕|돈까스|샐러드|도시락|더푸드랩|베어스타코|델리치오자|스파게티|고메드갤러리아|MC ?DONALDS|KFC|쿠우쿠우|비스트로/i],
  ['groceries', /씨유|CU\)|GS25|지에스\(?GS|지에스25|세븐일레븐|이마트24|편의점/],
  ['shopping', /애플코리아|아디다스|가야미|스타필드|다이소|휘슬러|하리오|비캔버스|ULANZI|엘라고|클램프|카고컨테이너|앤커|갤럭시|컬럼비아|핸드랩|노브랜드|삼성전자서비스/],
];

const BY_TYPE = [
  ['dining', /패스트푸드|한식|양식|중식|일식|일반음식점|휴게음식점|주점|부동산임대/],
  ['cafe', /커피|제과점|아이스크림/],
  ['groceries', /대형마트|슈퍼마켓|편의점|하나로마트|기타 식품/],
  ['shopping', /백화점|의류|잡화|스포츠용품|가정용품|제조\/도매/],
  ['health', /치과|한의원|약국|안경/],
  ['transport', /주유소|교통기관|철도|차량 정비|주차장/],
  ['travel', /관광호텔|렌트카/],
  ['bills', /보험|공과금|우편요금|용역서비스/],
  ['leisure', /영화관|헬스클럽/],
  ['personal', /미용원|이용원/],
  ['education', /학원|서점/],
];

/** The category for one item: { merchant, merchant_type }. */
export function categorize({ merchant, merchant_type: type }) {
  const name = String(merchant || '');
  for (const [cat, re] of BY_MERCHANT) if (re.test(name)) return cat;
  for (const [cat, re] of BY_TYPE) if (type && re.test(type)) return cat;
  return 'other';
}
