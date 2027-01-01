// 실업급여 계산기 — 계산 테스트
// 실행: node engine/unemployment-calculator.test.js
// 외부 의존성 없음(Node 내장 assert만 사용), 실제 data/constants.json을 그대로 로드한다.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { calcUnemployment, dailyFloorFor, insuredStatus, benefitDaysFor } from './unemployment-calculator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const c = JSON.parse(readFileSync(path.join(__dirname, '..', 'data', 'constants.json'), 'utf-8'));
const rules = c.unemploymentRules;
const MAN = 10000;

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

const calc2027 = (man, insureMonths, dailyHours, over50 = false) =>
  calcUnemployment({ monthlyWage: man * MAN, insureMonths, dailyHours, over50 }, c.unemployment2027, rules);

test('120만원·12개월·4시간 → 일 34,240원, 150일, 5,136,000원', () => {
  const r = calc2027(120, 12, 4);
  assert.deepEqual([r.dailyBenefit, r.benefitDays, r.total], [34_240, 150, 5_136_000]);
});

test('300만원·24개월·8시간 → 일 68,480원', () => {
  assert.equal(calc2027(300, 24, 8).dailyBenefit, 68_480);
});

test('350만원·24개월·8시간 → 계산액 68,478원, 일 68,480원(하한액)', () => {
  const r = calc2027(350, 24, 8);
  assert.deepEqual([r.computed, r.dailyBenefit, r.applied], [68_478, 68_480, 'floor']);
});

test('400만원·60개월·8시간·50~59세 → 일 70,568원(상한액), 240일', () => {
  const r = calc2027(400, 60, 8, true);
  assert.deepEqual([r.dailyBenefit, r.benefitDays, r.applied], [70_568, 240, 'ceiling']);
});

test('8시간 하한액은 연도별 dailyFloor 와 같다', () => {
  assert.equal(dailyFloorFor(8, c.unemployment, rules), c.unemployment.dailyFloor);
  assert.equal(dailyFloorFor(8, c.unemployment2027, rules), c.unemployment2027.dailyFloor);
});

test('2026년 퇴사도 선택한 시간으로 하한액 계산: 4시간 → 33,024원', () => {
  assert.equal(dailyFloorFor(4, c.unemployment, rules), 33_024);
});

test('가입기간 판정: 5개월 부족, 6·7개월 확인 필요, 8개월 통과', () => {
  assert.deepEqual([5, 6, 7, 8].map((m) => insuredStatus(m, rules)), ['short', 'check', 'check', 'ok']);
});

test('소정급여일수 경계(50세 미만 / 50세 이상)', () => {
  const months = [11, 12, 35, 36, 59, 60, 119, 120];
  assert.deepEqual(months.map((m) => benefitDaysFor(m, false, rules)), [120, 150, 150, 180, 180, 210, 210, 240]);
  assert.deepEqual(months.map((m) => benefitDaysFor(m, true, rules)), [120, 180, 180, 210, 210, 240, 240, 270]);
});

// 통상임금 비교 — 고용보험법 제45조 제2항. 하루 통상임금 = 월 통상임금 × 8 ÷ 209
const ordinary2027 = (man, ordinaryMan, dailyHours) =>
  calcUnemployment(
    { monthlyWage: man * MAN, monthlyOrdinaryWage: ordinaryMan === null ? undefined : ordinaryMan * MAN, insureMonths: 24, dailyHours, over50: false },
    c.unemployment2027, rules
  );
const ordinaryCases = [
  [300, null, 8, 58_696, 68_480, 'floor', 'average'],
  [250, 250, 8, 57_416, 68_480, 'floor', 'ordinary'],
  [300, 300, 8, 68_900, 68_900, 'none', 'ordinary'],
  [400, 300, 8, 78_261, 70_568, 'ceiling', 'average'],
  [400, 400, 8, 91_866, 70_568, 'ceiling', 'ordinary'],
  [120, 120, 4, 27_560, 34_240, 'floor', 'ordinary'],
];
for (const [man, ordinaryMan, hours, computed, daily, applied, basis] of ordinaryCases) {
  test(`통상임금_월급 ${man}만·통상임금 ${ordinaryMan ?? '비움'}·${hours}시간 → 60% ${computed}원, 일 ${daily}원`, () => {
    const r = ordinary2027(man, ordinaryMan, hours);
    assert.deepEqual([r.computed, r.dailyBenefit, r.applied, r.wageBasis], [computed, daily, applied, basis]);
  });
}

test('통상임금_300만원·24개월·35세 → 150일, 10,335,000원', () => {
  const r = ordinary2027(300, 300, 8);
  assert.deepEqual([r.benefitDays, r.total], [150, 10_335_000]);
});

test('통상임금_하루 2시간 이하는 비교하지 않고, 3시간부터 비교한다', () => {
  const two = ordinary2027(60, 60, 2);
  const three = ordinary2027(90, 90, 3);
  assert.deepEqual([two.ordinarySkipped, two.dailyOrdinary, two.wageBasis], [true, null, 'average']);
  assert.deepEqual([three.ordinarySkipped, three.wageBasis], [false, 'ordinary']);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
