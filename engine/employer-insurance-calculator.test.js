// 사장님 4대보험 부담금 계산기 — 계산 테스트
// 실행: node engine/employer-insurance-calculator.test.js
// 외부 의존성 없음(Node 내장 assert만 사용), 실제 data/employer-insurance-policy.json을 그대로 로드한다.
// 국민연금·건강보험·장기요양 기대값은 Phase 48 지시문 E절 표, 고용보험은 2027-01-01 지시문 A-2 예시를 따른다.
// 직원 기본값은 화면 기본 체크와 같다: 고용보험 가입 O, 65세 이후 새로 채용 X.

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
  return { salary, over60: !!over60, retirementEligible: !!retirementEligible, employmentInsured: true, hiredAfter65: false };
}

// 2027 국민연금/건강보험/장기요양/고용보험/합계, 2026 합계
const cases = [
  { name: '3,000,000', input: emp(3_000_000), pension: 150_000, health: 107_850, ltCare: 14_991, employment: 37_500, total: 310_341, total2026: 299_021 },
  { name: '2,500,000', input: emp(2_500_000), pension: 125_000, health: 89_875, ltCare: 12_492, employment: 31_250, total: 258_617, total2026: 249_184 },
  { name: '2,000,000', input: emp(2_000_000), pension: 100_000, health: 71_900, ltCare: 9_994, employment: 25_000, total: 206_894, total2026: 199_347 },
  { name: '300,000 (하한 410,000)', input: emp(300_000), base: 410_000, pension: 20_500, health: 10_785, ltCare: 1_499, employment: 3_750, total: 36_534, total2026: 35_127 },
  { name: '8,000,000 (상한 6,590,000)', input: emp(8_000_000), base: 6_590_000, pension: 329_500, health: 287_600, ltCare: 39_976, employment: 100_000, total: 757_076, total2026: 730_415 },
  { name: '3,001,500 (천원 미만 버림)', input: emp(3_001_500), base: 3_001_000, pension: 150_050, health: 107_903, ltCare: 14_998, employment: 37_518, total: 310_469, total2026: 299_144 },
  { name: '3,000,000 만 60세 이상', input: emp(3_000_000, true), pension: 0, health: 107_850, ltCare: 14_991, employment: 37_500, total: 160_341 },
  { name: '0', input: emp(0), base: 0, pension: 0, health: 0, ltCare: 0, employment: 0, total: 0, total2026: 0 },
];

for (const c of cases) {
  test('2027 ' + c.name, () => {
    const r = calcEmployee(c.input, policy, 2027);
    if (c.base !== undefined) assert.equal(r.pensionBase, c.base);
    assert.equal(r.pension, c.pension);
    assert.equal(r.health, c.health);
    assert.equal(r.ltCare, c.ltCare);
    assert.equal(r.employment, c.employment);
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
  assert.deepEqual(p27.rows.map((r) => r.employment), [31_250, 25_000]);
  assert.equal(p27.monthlyInsurance, 465_511);
  assert.equal(p27.annualInsurance, 5_586_132);
  assert.equal(calcPayroll(staff, policy, 2026).monthlyInsurance, 448_531);
});

test('300만 원 1명 2026→2027 비교', () => {
  const d = compareYears([emp(3_000_000)], policy, 2026, 2027);
  assert.equal(d.monthlyDiff, 11_320);
  assert.equal(d.annualDiff, 135_840);
});

test('퇴직금 적립 참고액', () => {
  assert.equal(calcEmployee(emp(3_000_000, false, true), policy, 2027).retirementReserve, 250_000);
  assert.equal(calcEmployee(emp(3_000_000, false, false), policy, 2027).retirementReserve, 0);
  assert.equal(calcEmployee(emp(2_500_000, false, true), policy, 2027).retirementReserve, 208_333);
});

test('퇴직금 적립액은 4대보험 합계에 더하지 않음', () => {
  const r = calcEmployee(emp(3_000_000, false, true), policy, 2027);
  assert.equal(r.insurance, 310_341);
});

test('고용보험 가입 안 함 → 고용보험료 0원', () => {
  const r = calcEmployee({ ...emp(3_000_000), employmentInsured: false }, policy, 2027);
  assert.equal(r.employment, 0);
  assert.equal(r.insurance, 272_841);
});

test('65세 이후 새로 채용 → 실업급여 보험료만 빼고 고용안정 0.25%는 남김', () => {
  const e = { ...emp(3_000_000), hiredAfter65: true };
  assert.equal(calcEmployee(e, policy, 2027).employment, 7_500);
  assert.equal(calcEmployee(e, policy, 2026).employment, 7_500);
});

test('둘 다 바꾸면(가입 안 함 + 65세 이후) → 0원', () => {
  const e = { ...emp(3_000_000), employmentInsured: false, hiredAfter65: true };
  assert.equal(calcEmployee(e, policy, 2027).employment, 0);
});

test('고용보험 체크 값을 안 넘기면 가입한 것으로 계산', () => {
  assert.equal(calcEmployee({ salary: 3_000_000 }, policy, 2027).employment, 37_500);
});

test('월 80만 원 미만도 자동으로 빼지 않음', () => {
  assert.equal(calcEmployee(emp(790_000), policy, 2027).employment, 7_900 + 1_975);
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
