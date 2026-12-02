// 사장님 4대보험 부담금 계산기 — 계산 테스트
// 실행: node engine/employer-insurance-calculator.test.js
// 외부 의존성 없음(Node 내장 assert만 사용), 실제 data/employer-insurance-policy.json을 그대로 로드한다.
// 기대값은 Phase 48 지시문 E절 표를 그대로 따른다.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { calcEmployee, calcPayroll, compareYears } from './employer-insurance-calculator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const policy = JSON.parse(
  readFileSync(path.join(__dirname, '..', 'data', 'employer-insurance-policy.json'), 'utf-8')
);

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

function emp(salary, over60, retirementEligible) {
  return { salary, over60: !!over60, retirementEligible: !!retirementEligible };
}

// E절 표: 2027 국민연금/건강보험/장기요양/합계, 2026 합계
const cases = [
  { name: '3,000,000', input: emp(3_000_000), pension: 150_000, health: 107_850, ltCare: 14_991, total: 272_841, total2026: 264_521 },
  { name: '2,500,000', input: emp(2_500_000), pension: 125_000, health: 89_875, ltCare: 12_492, total: 227_367, total2026: 220_434 },
  { name: '2,000,000', input: emp(2_000_000), pension: 100_000, health: 71_900, ltCare: 9_994, total: 181_894, total2026: 176_347 },
  { name: '300,000 (하한 410,000)', input: emp(300_000), base: 410_000, pension: 20_500, health: 10_785, ltCare: 1_499, total: 32_784, total2026: 31_677 },
  { name: '8,000,000 (상한 6,590,000)', input: emp(8_000_000), base: 6_590_000, pension: 329_500, health: 287_600, ltCare: 39_976, total: 657_076, total2026: 638_415 },
  { name: '3,001,500 (천원 미만 버림)', input: emp(3_001_500), base: 3_001_000, pension: 150_050, health: 107_903, ltCare: 14_998, total: 272_951, total2026: 264_628 },
  { name: '3,000,000 만 60세 이상', input: emp(3_000_000, true), pension: 0, health: 107_850, ltCare: 14_991, total: 122_841 },
  { name: '0', input: emp(0), base: 0, pension: 0, health: 0, ltCare: 0, total: 0, total2026: 0 },
];

for (const c of cases) {
  test('2027 ' + c.name, () => {
    const r = calcEmployee(c.input, policy, 2027);
    if (c.base !== undefined) assert.equal(r.pensionBase, c.base);
    assert.equal(r.pension, c.pension);
    assert.equal(r.health, c.health);
    assert.equal(r.ltCare, c.ltCare);
    assert.equal(r.insurance, c.total);
  });
  if (c.total2026 !== undefined) {
    test('2026 ' + c.name, () => {
      assert.equal(calcEmployee(c.input, policy, 2026).insurance, c.total2026);
    });
  }
}

test('2명(2,500,000 + 2,000,000) 합계', () => {
  const staff = [emp(2_500_000), emp(2_000_000)];
  const p27 = calcPayroll(staff, policy, 2027);
  assert.equal(p27.monthlyInsurance, 409_261);
  assert.equal(p27.annualInsurance, 4_911_132);
  assert.equal(calcPayroll(staff, policy, 2026).monthlyInsurance, 396_781);
});

test('300만 원 1명 2026→2027 비교', () => {
  const d = compareYears([emp(3_000_000)], policy, 2026, 2027);
  assert.equal(d.monthlyDiff, 8_320);
  assert.equal(d.annualDiff, 99_840);
});

test('퇴직금 적립 참고액', () => {
  assert.equal(calcEmployee(emp(3_000_000, false, true), policy, 2027).retirementReserve, 250_000);
  assert.equal(calcEmployee(emp(3_000_000, false, false), policy, 2027).retirementReserve, 0);
  assert.equal(calcEmployee(emp(2_500_000, false, true), policy, 2027).retirementReserve, 208_333);
});

test('퇴직금 적립액은 4대보험 합계에 더하지 않음', () => {
  const r = calcEmployee(emp(3_000_000, false, true), policy, 2027);
  assert.equal(r.insurance, 272_841);
});

test('음수·숫자 아님 → 0', () => {
  assert.equal(calcEmployee(emp(-100), policy, 2027).insurance, 0);
  assert.equal(calcEmployee({ salary: 'abc' }, policy, 2027).insurance, 0);
});

test('없는 연도(2025) → 오류', () => {
  assert.throws(() => calcEmployee(emp(3_000_000), policy, 2025));
  assert.throws(() => calcPayroll([], policy, 2025));
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
