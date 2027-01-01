// 사장님 부가세 계산기 — 화면 로직
// 계산은 engine/vat-calculator.js, 세율·공제율·한도·기한은 data/vat-policy.json 에만 있다.
// 이 파일은 docs/tools/vat-calc/vat-calc-prototype.html 의 화면(입력칸·결과 시트·폭포 그래프·복사)을 옮긴 것이다.

import {
  calcVat, sortWarnings, periodsFor, findPeriod, defaultPeriodId, findBusiness, won, man, krw,
} from '../../../engine/vat-calculator.js?v=20270101';

const POLICY_URL = '../../../data/vat-policy.json?v=20270101';

// ===== GA4 맞춤 이벤트 (assets/js/analytics.js) =====
// analytics.js 미로딩(광고차단 등)에서도 계산기는 정상 동작해야 하므로 항상 try/catch로 감싼다.
const TOOL_ID = 'vat-calc';
function safeTrack(fn) {
  try { fn(); } catch (e) { /* 조용히 무시 */ }
}
let startTracked = false;
function markStart() {
  if (startTracked) return;
  startTracked = true;
  safeTrack(() => window.trackToolStart && window.trackToolStart(TOOL_ID));
}

const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, '0');
const now = new Date();
const TODAY = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

const TYPES = [['g', '일반과세자'], ['s', '간이과세자']];
const MODES = [['easy', '간편 (★만)'], ['full', '상세 (전체)']];

let policy = null;
let F = [];
let st = null;
let last = null;

const isDeemed = (biz) => !!findBusiness(policy, biz).deemedRate;
const isFood = (biz) => findBusiness(policy, biz).deemedLimit === 'restaurant';

function fields() {
  return [
    { h: '매출', t: 'g' },
    { id: 'g1', l: '이번 6개월 과세 매출 합계', u: '부가세 포함', star: 1, t: 'g' },
    { id: 'g2', l: '그중 카드 결제', u: '가게 단말기, 배달 만나서 카드 포함', star: 1, t: 'g' },
    { id: 'g3', l: '그중 현금영수증 발행', u: '홈택스 현금영수증 매출 합계 · 배달앱 「현금매출」은 이미 들어 있어요', star: 1, t: 'g' },
    { id: 'g4', l: '배달·숙박앱 결제 중 「카드매출」', u: '앱 자료의 「카드매출」·「신용카드」 금액, 부가세 포함', t: 'g' },
    { id: 'g5', l: '배달앱 주문 중 만나서 카드 결제', u: '위 카드 결제에 이미 들어 있는 금액', t: 'g' },
    { id: 'g6', l: '배달앱 주문 중 만나서 현금 결제', u: '부가세 포함 · 현금영수증 끊어 준 건은 빼고', t: 'g' },
    { id: 'g7', l: '영수증 없이 받은 돈', u: '현금·계좌이체, 배달앱 자료의 「건별매출」(휴대폰결제·포인트 등)', t: 'g' },
    { id: 'g8', l: '세금계산서를 발행한 매출', u: '공급가액', t: 'g' },
    { id: 'g9', l: '카드로 받고 세금계산서도 발행한 금액', u: '부가세 포함', t: 'g' },
    { h: '매입', t: 'g' },
    { id: 'g10', l: '세금계산서로 받은 매입', u: '공급가액', star: 1, t: 'g' },
    { id: 'g11', l: '사업용 카드·지출증빙 현금영수증 매입', u: '부가세 따로 적힌 것, 부가세 포함', star: 1, t: 'g' },
    { id: 'g12', l: '위 매입 중 접대비', u: '공제 안 됨', t: 'g' },
    { id: 'g13', l: '위 매입 중 업무용 아닌 승용차 비용', u: '공제 안 됨', t: 'g' },
    { id: 'g14', l: '위 매입 중 개인 생활비', u: '공제 안 됨', t: 'g' },
    { h: '면세 원재료 (의제매입)', t: 'g', if: () => isDeemed(st.biz) },
    { id: 'g15', l: '면세 원재료 매입 (계산서·카드·현금영수증 받은 것)', u: '채소·고기·쌀·생선 등', star: 1, t: 'g', if: () => isDeemed(st.biz) },
    { id: 'g16', l: '증빙 없이 산 원재료', u: '시장 현금 구매 등, 참고용', t: 'g', if: () => isDeemed(st.biz) },
    { h: '이미 낸 세금', t: 'g' },
    { id: 'g17', l: '이번 기간 예정고지로 낸 세금', u: '4월·10월 고지서', star: 1, t: 'g' },
    { id: 'g18', l: '올해 1기에 받은 카드 발행 공제액', u: '연 한도 계산용', t: 'g', if: (per) => per.second },
    { id: 'c4', l: `작년 과세 매출(부가세 제외)이 ${krw(policy.cardDeduction.prevYearSalesLimit)}을 넘었나요?`, sel: [['no', '아니오'], ['yes', '예'], ['unk', '모르겠어요']], t: 'g' },
    { h: '매출과 매입 (1년)', t: 's' },
    { id: 's1', l: '올해 매출 합계', u: '부가세 포함 (공급대가)', star: 1, t: 's' },
    { id: 's2', l: '그중 카드·현금영수증 매출', u: '부가세 포함 · 가게 카드·현금영수증 + 배달앱 「카드매출」, 앱의 건별·기타 매출은 빼고', star: 1, t: 's' },
    { id: 's3', l: '부가세가 붙은 매입 (세금계산서·카드·현금영수증)', u: '부가세 포함 · 채소·고기·쌀 등 면세 식재료는 빼고', star: 1, t: 's' },
    { id: 's4', l: '7월 예정부과로 낸 세금', u: '원', t: 's' },
    { h: '적립 플랜', t: '*' },
    { id: 'p1', l: '부가세용으로 이미 모아둔 돈', u: '없으면 0', star: 1, t: '*' },
    { id: 'p2', l: '입력한 매출은?', sel: [['full', '기간 전체 예상'], ['sofar', '지금까지 실적']], t: '*' },
  ];
}

const APPGUIDE = `<details class="appg"><summary>배달앱 부가세 자료, 어느 칸에 넣나요?</summary><div class="scroll"><table><thead><tr><th>앱 자료에 나온 항목</th><th>넣을 칸</th></tr></thead><tbody><tr><td>배민 「카드매출」(카드·배민페이 등 카드로 낸 간편결제)<br>요기요 「온라인 신용카드」<br>쿠팡이츠 「신용카드」(판매−환불)</td><td>배달·숙박앱 결제 중 「카드매출」</td></tr><tr><td>배민 「현금매출」<br>쿠팡이츠 「현금영수증」</td><td>현금영수증 발행 (홈택스 합계에 이미 있어요, 더하지 않기)</td></tr><tr><td>배민 「건별매출」(휴대폰결제·포인트·쿠폰 등)<br>요기요 「온라인 휴대폰결제」「온라인 기타」<br>쿠팡이츠 「기타」</td><td>영수증 없이 받은 돈</td></tr><tr><td>만나서 카드<br>요기요 「현장 신용카드」</td><td>가게 카드 결제 (단말기 매출에 이미 있어요)</td></tr><tr><td>만나서 현금<br>요기요 「현장 현금」</td><td>배달앱 주문 중 만나서 현금 결제 (현금영수증 끊어 준 건은 빼기)</td></tr><tr><td>그 밖의 앱</td><td>카드는 「카드매출」 칸, 현금영수증은 넣지 않기, 나머지는 「영수증 없이 받은 돈」</td></tr></tbody></table></div><p>자료 메뉴: 배민 사장님광장 › 정산·주문 › 부가세 신고자료 · 요기요 사장님사이트 › 정산/세금 › 부가세신고자료 · 쿠팡이츠 Portal › 부가세 신고자료.</p><p>쿠팡이츠는 앱 선결제만 있어 만나서 결제가 없어요. 배민·요기요도 앱 자체 배달은 현장결제가 없고, 가게·배달대행 배달만 만나서 결제가 돼요. 매출은 통장 입금액이 아니라 고객이 결제한 총액 기준이에요.</p></details>`;

const ZERO = () => Object.fromEntries(F.filter((f) => f.id).map((f) => [f.id, f.sel ? f.sel[0][0] : 0]));

// 예시 (입력값만 담고 있다. 기대값 검증은 engine/vat-calculator.test.js)
const T1 = { g1: 110e6, g2: 100e6, g3: 10e6, g10: 30e6, g15: 30e6, g17: 1.5e6 };
const PRESETS = [
  { label: '일반 음식점', type: 'g', biz: 'rest', v: T1 },
  { label: '카드 공제 한도', type: 'g', biz: 'rest', v: { g1: 55e6, g2: 55e6, g10: 42e6, g15: 6e6 } },
  { label: '연 한도', type: 'g', biz: 'retail', v: { g1: 220e6, g2: 200e6, g10: 100e6, g18: 9e6 } },
  { label: '간이 음식점', type: 's', biz: 'rest', v: { s1: 80e6, s3: 33e6, s2: 70e6 } },
  { label: '납부면제', type: 's', biz: 'rest', v: { s1: 45e6 } },
];

const init = () => ({
  type: 'g', biz: 'rest', mode: 'easy', period: defaultPeriodId(policy, 'g', TODAY), pct: '15',
  sample: '', v: ZERO(),
});

const perOf = (s) => findPeriod(policy, s.type, s.period);

function seg(el, list, key) {
  el.innerHTML = list.map(([k, t]) => `<option value="${k}"${st[key] === k ? ' selected' : ''}>${t}</option>`).join('');
  el.onchange = (e) => { markStart(); st[key] = e.target.value; renderAll(); };
}

function renderSetup() {
  seg($('typeSeg'), TYPES, 'type');
  seg($('bizSeg'), policy.businesses.map((b) => [b.id, b.label]), 'biz');
  seg($('modeSeg'), MODES, 'mode');
  const L = periodsFor(policy, st.type);
  if (!L.some((p) => p.id === st.period)) st.period = defaultPeriodId(policy, st.type, TODAY);
  $('period').innerHTML = L.map((p) => `<option value="${p.id}"${p.id === st.period ? ' selected' : ''}>${p.label}</option>`).join('');
  $('pctBox').style.display = st.type === 's' && findBusiness(policy, st.biz).simplifiedPct == null ? 'block' : 'none';
  $('pct').value = st.pct;
}

function renderInputs() {
  const t = st.type;
  const per = perOf(st);
  const show = (f) => (f.t === t || f.t === '*') && (!f.if || f.if(per)) && (st.mode === 'full' || f.star || f.h);
  let h = st.sample ? `<p class="sample">지금 숫자는 예시(${st.sample})입니다.</p>` : '';
  const vis = F.filter(show);
  vis.forEach((f, i) => {
    if (f.h) {
      if (vis[i + 1] && !vis[i + 1].h) h += `<h2>${f.h}</h2>`;
      return;
    }
    const lab = f.l.replace('면세 원재료', isFood(st.biz) ? '면세 식재료' : '면세 원재료');
    h += `<div class="row"><label for="f-${f.id}">${lab}${f.star ? '<span class="star">★</span>' : ''}${f.u ? `<span class="u">${f.u}</span>` : ''}</label>` +
      (f.sel
        ? `<select id="f-${f.id}" data-id="${f.id}">${f.sel.map(([k, x]) => `<option value="${k}"${st.v[f.id] === k ? ' selected' : ''}>${x}</option>`).join('')}</select>`
        : `<input id="f-${f.id}" data-id="${f.id}" inputmode="numeric" autocomplete="off" value="${st.v[f.id] ? won(st.v[f.id]) : ''}" placeholder="0"><div class="hint" id="h-${f.id}">${st.v[f.id] >= 1e4 ? '≈ ' + man(st.v[f.id]) + ' 원' : ''}</div>`) +
      '</div>' + (f.id === 'g9' ? APPGUIDE : '');
  });
  $('inputs').innerHTML = h;
}

function renderResult() {
  const r = calcVat(st, policy, TODAY);
  last = r;
  const refund = r.fin < 0;
  // 금액을 하나도 넣지 않은 처음 상태: 0원 결과에 경고·배지·"모을 돈 없음"을 띄우지 않는다
  const empty = !Object.values(st.v).some((v) => typeof v === 'number' && v > 0);
  $('totLab').textContent = refund ? '환급 예상' : `예상 납부액 · ${r.per.label}`;
  $('totBig').textContent = won(Math.abs(r.fin)) + '원';
  $('miniTot').textContent = (refund ? '환급 ' : '') + won(Math.abs(r.fin)) + '원';
  $('totSub').textContent = empty ? '매출과 매입 금액을 넣으면 바로 계산돼요' : (r.sales && r.fin > 0 ? `매출의 ${r.plan.ratio.toFixed(1)}% · ` : '') +
    (r.checkCount ? `확인 필요 ${r.checkCount}건` : '확인 필요 항목 없음') +
    (r.factor > 1 ? ` · 기간 전체로 늘려 잡은 추정치(×${r.factor.toFixed(2)})` : '');
  $('lines').innerHTML = r.rows.map((x) => `<tr class="${x.na ? 'na' : ''}"><td>${x.l}${x.na || empty ? '' : `<span class="badge b-${x.b}">${x.b === 'ok' ? '확인됨' : '확인 필요'}</span>`}</td><td class="num">${x.na ? '해당 없음' : (x.a < 0 ? '−' : '') + won(Math.abs(x.a))}</td></tr>`).join('') +
    `<tr><td><b>${refund ? '환급 예상' : '예상 납부액'}</b></td><td class="num"><b>${won(Math.abs(r.fin))}</b></td></tr>`;

  const mx = Math.max(r.simple, Math.max(0, r.fin), 1);
  $('cmp').innerHTML = [[r.type === 'g' ? '단순 계산' : '공제 전', r.simple, 'var(--tot)'], ['실제 예상', Math.max(0, r.fin), 'var(--red)']]
    .map(([l, a, c]) => `<div class="bar"><span>${l}</span><span class="track"><span class="fill" style="width:${Math.max(0, a) / mx * 100}%;background:${c}"></span></span><span class="num">${man(Math.max(0, a))}원</span></div>`).join('') +
    `<div class="note">${r.type === 'g' ? `단순 계산 = (매출 − 매입) × ${policy.vatRatePct}%. 대부분의 무료 계산기가 여기서 멈춰요.` :`공제 전 = 매출 × 부가가치율 × ${policy.vatRatePct}%`}</div>`;

  const p = r.plan;
  $('plan').innerHTML = empty ? '<b>매달 모을 돈</b><p>금액을 넣으면 신고일까지 매달 얼마를 떼어 두면 되는지 알려 드려요.</p>'
    : r.fin <= 0 ? '<b>모을 돈 없음</b><p>낼 세금이 없을 것으로 보여요.</p>'
    : p.past ? `<b>기한이 지났어요</b><p>${p.due} 납부기한이 지났습니다. 홈택스에서 기한 후 신고를 확인하세요.</p>`
      : p.need === 0 ? '<b>충분히 모았어요</b><p>이미 모은 돈이 예상 납부액보다 많아요.</p>'
        : `<p>매달 모을 돈</p><b class="num">${won(p.monthly)}원 × ${p.months}달</b><p>${p.due}까지 · 매출 100만 원마다 ${won(Math.round(p.ratio * 10000))}원씩 떼어 두면 맞아요</p>`;

  $('checks').innerHTML = empty ? '<li><span class="dot d-b"></span><span>금액을 넣으면 빠지거나 두 번 넣은 매출, 놓친 공제를 여기서 점검해요</span></li>' : sortWarnings(r.warn).map(([l, t]) => `<li><span class="dot d-${l}"></span><span>${t}</span></li>`).join('') ||
    '<li><span class="dot d-b"></span><span>걸리는 점검 항목이 없어요</span></li>';
  $('basis').innerHTML = `<p>기준: ${r.per.label} 규칙 · 확인일 ${policy.meta.verifiedAt}</p>${r.basis.map((b) => `<p>${b}</p>`).join('')}<p>신고를 대신하지 않는 예상액입니다. 실제 신고는 홈택스 자료와 세무사 안내를 기준으로 하세요.</p>`;
  drawFall();
}

function drawFall() {
  const el = $('fig');
  const r = last;
  if (!r) return;
  const W = el.clientWidth;
  const H = el.clientHeight;
  const steps = r.rows.filter((x) => !x.na);
  let run = 0;
  const bars = steps.map((x, i) => {
    const from = i ? run : 0;
    run += x.a;
    return { l: x.l.replace(/ \(.*\)| \d+\/\d+/g, ''), from, to: run, a: x.a, first: !i };
  });
  bars.push({ l: r.fin < 0 ? '환급 예상' : '예상 납부액', from: 0, to: r.fin, a: r.fin, total: 1 });
  const vals = bars.flatMap((b) => [b.from, b.to]);
  const hi = Math.max(...vals, 1);
  const lo = Math.min(...vals, 0);
  const top = 26;
  const bot = H - (W < 520 ? 34 : 30);
  const y = (val) => top + (hi - val) / (hi - lo) * (bot - top);
  const n = bars.length;
  const band = W / n;
  const bw = Math.min(64, band * 0.62);
  const short = W < 640;
  let s = `<line x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}" stroke="var(--ink)" stroke-width="1"/>`;
  bars.forEach((b, i) => {
    const x = i * band + (band - bw) / 2;
    const y1 = y(Math.max(b.from, b.to));
    const y2 = y(Math.min(b.from, b.to));
    const h = Math.max(1, y2 - y1);
    const fill = b.total ? 'var(--red)' : b.first ? 'var(--tot)' : 'var(--slate)';
    s += `<rect x="${x}" y="${y1}" width="${bw}" height="${h}" rx="2" fill="${fill}" opacity="${b.total || b.first ? 1 : 0.75}"><title>${b.l}: ${won(b.a)}원</title></rect>`;
    if (i < n - 1 && !b.total) s += `<line x1="${x + bw}" x2="${(i + 1) * band + (band - bw) / 2}" y1="${y(b.to)}" y2="${y(b.to)}" stroke="var(--rule)"/>`;
    const v = b.a === 0 ? '0' : b.total || b.first ? man(b.a) : (b.a < 0 ? '−' : '+') + man(Math.abs(b.a));
    s += `<text x="${x + bw / 2}" y="${y1 - 7}" text-anchor="middle" font-size="${short ? 11 : 13}" fill="var(--ink)" font-weight="${b.total ? 700 : 400}">${b.a === 0 && !b.total ? '0' : v}</text>`;
    const lab = short ? b.l.replace('발행 ', '').replace('예상 ', '').slice(0, 5) : b.l;
    s += `<text x="${x + bw / 2}" y="${H - 10}" text-anchor="middle" font-size="${short ? 11 : 12.5}" fill="var(--mute)">${lab}</text>`;
  });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true">${s}</svg>`;
}

function renderAll() {
  renderSetup();
  renderInputs();
  renderResult();
}

function load(t) {
  st.type = t.type;
  st.biz = t.biz;
  st.v = { ...ZERO(), ...t.v };
  st.period = defaultPeriodId(policy, t.type, TODAY);
  st.sample = t.label;
  renderAll();
}

function start() {
  F = fields();
  $('pct').innerHTML = policy.simplified.pctChoices.map((c) => `<option value="${c.pct}">${c.pct}% · ${c.label}</option>`).join('');
  st = init();

  $('inputs').addEventListener('input', (e) => {
    const el = e.target;
    const id = el.dataset.id;
    if (!id) return;
    markStart();
    if (el.tagName === 'SELECT') { st.v[id] = el.value; renderResult(); return; }
    const n = +(el.value.replace(/[^0-9]/g, '') || 0);
    st.v[id] = n;
    if (st.sample) {
      st.sample = '';
      const sp = document.querySelector('.sample');
      if (sp) sp.remove();
    }
    el.value = n ? won(n) : '';
    const hh = $('h-' + id);
    if (hh) hh.textContent = n >= 1e4 ? '≈ ' + man(n) + ' 원' : '';
    renderResult();
  });
  $('inputs').addEventListener('change', (e) => {
    if (e.target.tagName === 'SELECT') { st.v[e.target.dataset.id] = e.target.value; renderResult(); }
  });
  $('period').onchange = (e) => { markStart(); st.period = e.target.value; renderInputs(); renderResult(); };
  $('pct').onchange = (e) => { markStart(); st.pct = e.target.value; renderResult(); };

  $('presetBtns').innerHTML = PRESETS.map((p, i) => `<button type="button" data-i="${i}">${p.label}</button>`).join('');
  $('presetBtns').onclick = (e) => {
    const b = e.target.closest('button');
    if (b) load(PRESETS[+b.dataset.i]);
  };
  $('clearBtn').onclick = () => { st = init(); $('copyMsg').textContent = ''; renderAll(); };
  $('copyBtn').onclick = async () => {
    const r = last;
    const txt = [
      `[사장님 부가세 계산기] ${r.per.label}`,
      ...r.rows.filter((x) => !x.na).map((x) => `${x.l}: ${won(x.a)}원`),
      `${r.fin < 0 ? '환급 예상' : '예상 납부액'}: ${won(Math.abs(r.fin))}원`,
      r.fin > 0 && !r.plan.past ? `매달 모을 돈: ${won(r.plan.monthly)}원 × ${r.plan.months}달 (${r.plan.due}까지)` : '',
      '신고를 대신하지 않는 예상액입니다.',
    ].filter(Boolean).join('\n');
    safeTrack(() => window.trackToolRun && window.trackToolRun(TOOL_ID, { type: st.type, biz: st.biz }));
    try {
      await navigator.clipboard.writeText(txt);
      $('copyMsg').textContent = '복사했어요';
    } catch (e) {
      $('copyMsg').textContent = '복사가 막혀 있어요';
    }
  };

  new ResizeObserver(() => drawFall()).observe($('fig'));
  renderAll();
}

fetch(POLICY_URL)
  .then((res) => {
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  })
  .then((data) => {
    policy = data;
    start();
  })
  .catch(() => {
    $('load-error').hidden = false;
  });
