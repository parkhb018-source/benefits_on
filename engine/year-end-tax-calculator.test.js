// 연말정산 환급 계산기 — 계산 테스트 (소득세 기준, 오차 10원 이내)
// 실행: node engine/year-end-tax-calculator.test.js
// 외부 의존성 없음(Node 내장 assert만 사용), 실제 data/*.json을 그대로 로드한다.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { calcYearEnd, calcCardDeduction, calcSpecialCredits } from './year-end-tax-calculator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const load = (name) => JSON.parse(readFileSync(path.join(__dirname, '..', 'data', name), 'utf-8'));
const policy = load('year-end-tax-policy.json');
const incomeTax = load('income-tax-policy.json');
const table = load('withholding-tax-table.json');
const MAN = 10000;
const near = (a, b) => assert.ok(Math.abs(a - b) <= 10, `${a} ≠ ${b}`);
const calc = (man, dependents, extra = {}) => {
  const input = { annual: man * MAN, dependents };
  for (const k of Object.keys(extra)) input[k] = /Count$/.test(k) ? extra[k] : extra[k] * MAN;
  return calcYearEnd(input, policy, incomeTax, table);
};

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('PASS: ' + name);
  } catch (err) {
    failed++;
    console.error('FAIL: ' + name);
    console.error('  ' + err.message);
  }
}

// [이름, 연봉(만원), 사람 수, 항목(만원), 결정세액, 환급(+)/추가 납부(−), 방법]
const cases = [
  ['3,600만·1명·공제 없음', 3600, 1, {}, 1_076_761, -184_561, 'itemized'],
  ['3,600만·2명·신용카드 1,200만·보험료 120만', 3600, 2, { creditCard: 1200, insurance: 120 }, 664_261, 17_939, 'itemized'],
  ['2,400만·1명·공제 없음', 2400, 1, {}, 207_769, 26_471, 'standard'],
  ['6,000만·1명·가족 의료비 1,500만', 6000, 1, { medicalOther: 1500 }, 3_017_936, 1_007_704, 'itemized'],
  ['6,000만·1명·본인 의료비 1,500만', 6000, 1, { medicalSelf: 1500 }, 2_087_936, 1_937_704, 'itemized'],
  ['6,000만·1명·기부금 2,000만', 6000, 1, { donation: 2000 }, 1_315_436, 2_710_204, 'itemized'],
  ['6,000만·1명·신용카드 3,000만·체크카드 1,000만', 6000, 1, { creditCard: 3000, checkCard: 1000 }, 3_617_936, 407_704, 'itemized'],
];
for (const [name, man, dep, extra, finalTax, refund, method] of cases) {
  test(`${name} → 결정세액 ${finalTax.toLocaleString()}, ${refund > 0 ? '환급' : '추가 납부'} ${Math.abs(refund).toLocaleString()}`, () => {
    const r = calc(man, dep, extra);
    near(r.finalTax, finalTax);
    near(r.refund, refund);
    assert.equal(r.method, method);
    assert.equal(r.estimated, true);
  });
}

test('이미 낸 소득세를 넣으면 추정하지 않는다 (0원 포함)', () => {
  const r = calc(3600, 1, { paidTax: 100 });
  assert.equal(r.estimated, false);
  assert.equal(r.refund, 1_000_000 - r.finalTax);
  const zero = calc(3600, 1, { paidTax: 0 });
  assert.deepEqual([zero.estimated, zero.refund], [false, -zero.finalTax]);
});

test('카드: 신용카드부터 25%를 채우고, 한도는 7,000만원 이하 300만·초과 250만', () => {
  const c = (annual, creditCard, checkCard) => calcCardDeduction({ annual: annual * MAN, creditCard: creditCard * MAN, checkCard: checkCard * MAN }, policy);
  assert.equal(c(4000, 600, 600), 60 * MAN);   // 25%=1,000만 → 체크카드 200만 × 30%
  assert.equal(c(4000, 1200, 100), 60 * MAN);  // 200만×15% + 100만×30%
  assert.equal(c(4000, 500, 400), 0);
  assert.equal(c(7000, 0, 7000), 300 * MAN);
  assert.equal(c(7001, 0, 7000), 250 * MAN);
});

test('의료비: ②가 3%에 못 미치면 모자란 만큼 ①에서 뺀다', () => {
  const m = (self, other) => Math.round(calcSpecialCredits({ annual: 4000 * MAN, medicalSelf: self * MAN, medicalOther: other * MAN }, 0, policy).medical);
  assert.equal(m(200, 50), 195_000);  // 3%=120만, 모자란 70만 → (200−70)×15%
  assert.equal(m(0, 220), 150_000);
  assert.equal(m(200, 220), 450_000);
});

test('교육비: 본인 한도 없음, 대학생 1명당 900만원, 유치원·초중고 1명당 300만원', () => {
  const e = (x) => Math.round(calcSpecialCredits({ annual: 4000 * MAN, ...x }, 0, policy).education);
  assert.equal(e({ eduSelf: 2000 * MAN }), 300 * MAN);
  assert.equal(e({ eduUniversity: 2000 * MAN, universityCount: 2 }), 270 * MAN);
  assert.equal(e({ eduSchool: 500 * MAN, schoolCount: 1 }), 45 * MAN);
});

test('연봉이 낮으면 결정세액 0원, 음수가 되지 않는다', () => {
  for (const man of [0, 100, 600, 1000]) assert.equal(calc(man, 1).finalTax, 0);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
