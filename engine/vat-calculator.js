// 사장님 부가세 계산기 — 계산 엔진 (순수 함수, DOM·네트워크 의존 없음)
// docs/tools/vat-calc/vat-calc-prototype.html 의 calc() 를 옮긴 것이다. 계산 순서·원 미만 버림·경고 문구는 시제품과 같아야 한다.
// 세율·공제율·한도·기한 같은 법정 숫자는 모두 data/vat-policy.json 에서 받는다(이 파일에 없음).
// 오늘 날짜는 'YYYY-MM-DD' 문자열로 인자로 받는다.

const fl = Math.floor;

// 입력 칸(숫자). 빠진 칸은 0으로 본다.
const NUM_KEYS = [
  'g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7', 'g8', 'g9', 'g10', 'g11', 'g12', 'g13', 'g14', 'g15', 'g16', 'g17', 'g18',
  's1', 's2', 's3', 's4', 'p1',
];
// '지금까지 실적'을 기간 전체로 늘릴 때 그대로 두는 칸: 이미 낸 세금·받은 공제·모아둔 돈
const FIXED_KEYS = ['g17', 'g18', 's4', 'p1'];
const SUM_CHECK_TOLERANCE = 0.01; // 상세 입력 매출 경로 합계와 총매출의 허용 차이(1%)
const SAVING_UNIT = 1000; // 매달 모을 돈은 천 원 단위 올림
const LEVEL = { r: 0, y: 1, b: 2 };

export const won = (n) => (Math.round(n) + 0).toLocaleString('ko-KR');
export const man = (n) => (n / 10000 + 0).toLocaleString('ko-KR', { maximumFractionDigits: 1 }) + '만';

// 104000000 → '1억 400만 원', 48000000 → '4,800만 원', 1000000000 → '10억 원'
export function krw(n) {
  const eok = fl(n / 1e8);
  const rest = fl((n % 1e8) / 1e4);
  const parts = [];
  if (eok) parts.push(eok.toLocaleString('ko-KR') + '억');
  if (rest || !eok) parts.push(rest.toLocaleString('ko-KR') + '만');
  return parts.join(' ') + ' 원';
}

export function periodsFor(policy, type) {
  return policy.periods[type === 's' ? 'simplified' : 'general'];
}

export function findPeriod(policy, type, id) {
  const list = periodsFor(policy, type);
  return list.find((p) => p.id === id) || list[0];
}

// 오늘 기준 납부기한이 지나지 않은 가장 이른 기간. 모두 지났으면 마지막 기간.
export function defaultPeriodId(policy, type, today) {
  const list = periodsFor(policy, type);
  const p = list.find((x) => x.due >= today);
  return (p || list[list.length - 1]).id;
}

export function findBusiness(policy, id) {
  return policy.businesses.find((b) => b.id === id) || policy.businesses[0];
}

// 간이과세자 업종별 부가가치율(%). 정해지지 않은 업종(그 외 업종)은 사용자가 고른 값.
export function simplifiedPct(policy, bizId, chosenPct) {
  const b = findBusiness(policy, bizId);
  return b.simplifiedPct != null ? b.simplifiedPct : +chosenPct;
}

function cardRule(policy, end) {
  const t = policy.cardDeduction.tiers.find((x) => !x.until || end <= x.until);
  return { rate: t.ratePermille, cap: t.annualCap, until: t.until };
}

function deemedRate(policy, biz, T, end) {
  const r = policy.deemedInput.rates[biz.deemedRate];
  const sp = r.special;
  if (sp && T <= sp.maxTaxBase && end <= sp.until) return [sp.num, sp.den];
  return [r.num, r.den];
}

function deemedLimit(policy, biz, T, end) {
  const L = policy.deemedInput.limit;
  const special = end <= L.specialUntil;
  const steps = special ? L.special[biz.deemedLimit] : L.base;
  return { pct: steps.find((s) => s.upTo == null || T <= s.upTo).pct, special, until: L.specialUntil };
}

const dayNum = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 864e5;
};

function normalize(values) {
  const v = { c4: 'no', p2: 'full', ...values };
  NUM_KEYS.forEach((k) => {
    const n = Number(v[k]);
    v[k] = Number.isFinite(n) && n > 0 ? fl(n) : 0;
  });
  return v;
}

// state: { type: 'g'|'s', biz, mode: 'easy'|'full', period, pct, v: { g1.., s1.., p1, c4, p2 } }
export function calcVat(state, policy, today) {
  const type = state.type === 's' ? 's' : 'g';
  const per = findPeriod(policy, type, state.period);
  const biz = findBusiness(policy, state.biz);
  const card = cardRule(policy, per.end);
  const vat = policy.vatRatePct;
  const cardNo = biz.card === 'excluded';
  const cardUnk = biz.card === 'unknown';
  const w = [];
  const v = normalize(state.v);

  let factor = 1;
  if (v.p2 === 'sofar') {
    const d0 = dayNum(per.start);
    const el = dayNum(today) - d0 + 1;
    const tot = dayNum(per.end) - d0 + 1;
    if (el > 0 && el < tot) {
      factor = tot / el;
      NUM_KEYS.forEach((k) => {
        if (FIXED_KEYS.indexOf(k) === -1) v[k] = fl(v[k] * factor);
      });
    }
  }

  let r;
  if (type === 'g') {
    const A = fl((v.g1 * vat) / (100 + vat));
    const T = v.g1 - A;
    const B = fl((v.g10 * vat) / 100) + fl((v.g11 * vat) / (100 + vat));
    const N = Math.min(fl(((v.g12 + v.g13 + v.g14) * vat) / (100 + vat)), fl((v.g11 * vat) / (100 + vat)));
    if (v.g12 + v.g13 + v.g14 > v.g11) w.push(['r', '접대비·승용차·생활비 합계가 카드·현금영수증 매입보다 커요. 그 매입 안에 들어 있는 금액만 넣어 주세요']);
    if (v.g2 + v.g3 + v.g4 > v.g1) w.push(['r', '카드·현금영수증·앱결제 매출이 총매출보다 커요. 총매출에 모든 매출을 넣었는지 확인하세요']);

    let D = 0;
    let dr = null;
    let lim = null;
    let nearBoundary = false;
    if (biz.deemedRate) {
      dr = deemedRate(policy, biz, T, per.end);
      lim = deemedLimit(policy, biz, T, per.end);
      const limAmt = fl((T * lim.pct) / 100);
      D = fl((Math.min(v.g15, limAmt) * dr[0]) / dr[1]);
      const sp = policy.deemedInput.rates[biz.deemedRate].special;
      nearBoundary = !!sp && T >= sp.maxTaxBase - sp.boundaryWarnMargin && T <= sp.maxTaxBase + sp.boundaryWarnMargin;
      if (v.g15 > limAmt) w.push(['b', `원재료 중 ${won(v.g15 - limAmt)}원은 한도(과세표준의 ${lim.pct}%)를 넘어 공제되지 않아요`]);
      if (v.g15 === 0) w.push(['y', '면세 원재료를 산 금액이 없나요? 의제매입 공제를 놓칠 수 있어요']);
      if (v.g16 > 0) w.push(['b', '증빙 없이 산 원재료는 공제가 안 돼요. 계산서·카드·현금영수증을 받으세요']);
      if (nearBoundary) w.push(['y', `공제율이 바뀌는 과세표준 ${krw(sp.maxTaxBase)} 근처예요. 매출 집계가 정확한지 확인하세요`]);
    }

    const P = A - (B - N) - D;
    let E = Math.max(0, v.g2 + v.g3 + v.g4 - v.g9);
    if (v.c4 === 'yes' || cardNo || cardUnk) E = 0;
    const capLeft = Math.max(0, card.cap - (per.second ? v.g18 : 0));
    const raw = fl((E * card.rate) / 1000);
    const K = P > 0 ? Math.min(raw, capLeft, P) : 0;
    const fin = P - K - v.g17;

    if (state.mode === 'full') {
      const sum = v.g2 + v.g3 + v.g4 + v.g6 + v.g7 + fl((v.g8 * (100 + vat)) / 100) - v.g9;
      if (v.g1 && v.g2 + v.g3 + v.g4 <= v.g1 && Math.abs(sum - v.g1) > v.g1 * SUM_CHECK_TOLERANCE && v.g4 + v.g6 + v.g7 + v.g8 + v.g9 > 0) {
        w.unshift(['r', `매출 경로별 합계(${man(sum)}원)가 총매출(${man(v.g1)}원)과 달라요. 빠지거나 두 번 넣은 매출이 없는지 확인하세요`]);
      }
      if (v.g6 + v.g7 === 0) w.push(['b', '현금 매출이 정말 없나요? 영수증 없이 받은 현금도 매출이에요']);
    }
    if (v.g5 > 0) w.unshift(['r', '만나서 카드로 받은 돈은 가게 카드 매출에 이미 들어 있어요. 앱 자료에서 다시 더하지 마세요']);
    if (v.g4 > 0) {
      w.push(['y', '홈택스 배달앱 금액에는 현금영수증 발행분이 섞여 있을 수 있어요. 배달앱 사장님 사이트의 부가세 자료와 맞춰 보세요']);
      w.push(['b', '앱결제분은 홈택스 [신용카드·판매(결제)대행 매출자료]에 잡힌 금액만 카드 공제에 넣으세요']);
    }
    if (v.g9 > 0) w.push(['b', '카드로 받고 세금계산서도 끊은 금액은 카드 공제에서 뺐어요']);
    if (v.g12 + v.g13 + v.g14 > 0) w.push(['b', '접대비·업무용 아닌 승용차·생활비는 매입세액에서 뺐어요']);
    if (v.g11 > 0) w.push(['b', `직전 연도 ${krw(policy.simplified.exemptBelow)} 미만 간이과세자·신규 간이과세자에게 받은 카드전표는 공제 안 돼요`]);
    if (v.c4 === 'unk') w.push(['y', `작년 과세 매출이 ${krw(policy.cardDeduction.prevYearSalesLimit)}을 넘으면 카드 발행 공제를 못 받아요`]);
    if (biz.cardNote && v.g2 + v.g3 + v.g4 > 0) w.push([cardUnk ? 'y' : 'b', biz.cardNote]);
    if (P > 0 && raw > Math.min(capLeft, P) && K === P) w.push(['b', `카드 공제는 낼 세금까지만 받아요. ${won(raw - K)}원은 사라져요`]);
    else if (raw > capLeft && K === capLeft) w.push(['b', `올해 카드 공제 한도 ${man(card.cap)}원을 다 썼어요`]);

    const chk = (c) => (c ? 'chk' : 'ok');
    r = {
      type, A, B, N, D, K, P, fin, sales: v.g1, simple: A - B,
      rows: [
        { l: '매출세액', a: A, b: 'ok' },
        { l: '매입세액 (불공제 뺀 것)', a: -(B - N), b: 'ok' },
        { l: dr ? `의제매입 공제 ${dr[0]}/${dr[1]}` : '의제매입 공제', a: -D, b: chk(v.g15 === 0 || nearBoundary), na: !dr },
        { l: '카드 발행 공제', a: -K, b: chk(v.c4 === 'unk' || cardUnk || v.g4 > 0) },
        { l: '예정고지', a: -v.g17, b: 'ok' },
      ],
      basis: [
        `카드 발행 공제 ${card.rate / 10}% · 연 ${man(card.cap)}원 (${card.until ? `${card.until}까지 우대, ${policy.cardDeduction.statusNote}` : '우대 종료 시 기본값'})`,
        dr ? `의제매입 ${dr[0]}/${dr[1]}, 한도율 ${lim.pct}% (${lim.special ? `${lim.until}까지 특례` : '기본 한도율'})` : '의제매입 해당 없음',
      ],
    };
  } else {
    const S = policy.simplified;
    const pct = simplifiedPct(policy, biz.id, state.pct);
    const A = fl((v.s1 * pct * vat) / 10000);
    let rows;
    let fin;
    let B = 0;
    let K = 0;
    const taxRow = { l: `산출세액 (${pct}% × ${vat}%)`, a: A, b: 'ok' };
    if (v.s2 > v.s1) w.push(['r', '카드·현금영수증 매출이 올해 매출 합계보다 커요. 매출 합계를 확인하세요']);
    if (v.s1 < S.exemptBelow) {
      w.push(['b', `올해 매출이 ${krw(S.exemptBelow)} 미만이라 납부는 면제예요. 신고는 꼭 해야 해요`]);
      fin = -v.s4;
      rows = [taxRow, { l: '납부면제', a: -A, b: 'ok' }, { l: '예정부과', a: -v.s4, b: 'ok' }];
    } else {
      const B0 = fl((v.s3 * S.purchaseDeductionPermille) / 1000);
      const E = cardNo || cardUnk ? 0 : v.s2;
      const K0 = Math.min(fl((E * card.rate) / 1000), card.cap);
      B = Math.min(B0, A);
      K = Math.min(K0, A - B);
      fin = A - B - K - v.s4;
      if (B0 + K0 > A) w.push(['b', `공제가 세액보다 커요. 남는 공제 ${won(B0 + K0 - A)}원은 돌려받지 못해요`]);
      rows = [
        taxRow,
        { l: `매입 공제 (${S.purchaseDeductionPermille / 10}%)`, a: -B, b: 'ok' },
        { l: '카드 발행 공제', a: -K, b: cardUnk ? 'chk' : 'ok' },
        { l: '예정부과', a: -v.s4, b: 'ok' },
      ];
    }
    if (v.s1 >= S.switchToGeneralFrom) w.push(['b', `매출이 ${krw(S.switchToGeneralFrom)} 이상이라 ${S.switchToGeneralWhen}부터 일반과세자로 바뀌어요`]);
    if (biz.cardNote && v.s2 > 0) w.push([cardUnk ? 'y' : 'b', biz.cardNote]);
    r = {
      type, A, B, K, fin, sales: v.s1, simple: A, rows,
      basis: [
        `업종별 부가가치율 ${pct}%, 매입 공제 ${S.purchaseDeductionPermille / 10}%, 카드 발행 공제 ${card.rate / 10}% · 연 ${man(card.cap)}원`,
        `간이과세자는 의제매입 공제 대상이 아니에요 (${S.noDeemedInputSince}부터). 매입 공제 ${S.purchaseDeductionPermille / 10}%도 부가세가 붙은 매입에만 적용돼요`,
      ],
    };
  }

  const [ty, tm] = today.split('-').map(Number);
  const [dy, dm] = per.due.split('-').map(Number);
  let months = (dy - ty) * 12 + dm - tm + 1;
  const past = months < 1;
  months = Math.max(1, months);
  const need = Math.max(0, r.fin - v.p1);
  r.plan = {
    due: per.due, months, past,
    monthly: Math.ceil(need / months / SAVING_UNIT) * SAVING_UNIT,
    need,
    ratio: r.sales ? (r.fin / r.sales) * 100 : 0,
  };
  r.fin += 0;
  r.warn = w;
  r.checkCount = w.filter((x) => x[0] === 'y').length;
  r.factor = factor;
  r.per = per;
  return r;
}

// 화면 표시용: 🔴 → 🟡 → 🔵 순서(같은 등급은 나온 순서 그대로)
export function sortWarnings(warn) {
  return warn.slice().sort((a, b) => LEVEL[a[0]] - LEVEL[b[0]]);
}
