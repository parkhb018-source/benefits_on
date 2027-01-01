// 최저임금 월급 계산기 — 계산 테스트
// 실행: node engine/minimum-wage-calculator.test.js
// 외부 의존성 없음(Node 내장 assert만 사용), 실제 data/constants.json을 그대로 로드한다.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { calcMonthlyWage } from './minimum-wage-calculator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const c = JSON.parse(readFileSync(path.join(__dirname, '..', 'data', 'constants.json'), 'utf-8'));
const calc = (dailyHours, workDays, hourlyWage = c.minimumWage2027.hourlyRate) =>
  calcMonthlyWage({ dailyHours, workDays, hourlyWage }, c.weeklyHolidayPay, c.overtimePay);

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

test('2027년 8시간×6일 → 5명 미만 2,600,100원 / 5명 이상 2,792,700원', () => {
  const r = calc(8, 6);
  assert.deepEqual([r.regularHours, r.overtimeHours, r.holidayHours], [40, 8, 8]);
  assert.deepEqual([r.under5.monthlyPay, r.from5.monthlyPay], [2_600_100, 2_792_700]);
});

test('2027년 7시간×6일 → 5명 미만 2,321,900원 / 5명 이상 2,375,400원', () => {
  const r = calc(7, 6);
  assert.equal(r.overtimeHours, 2);
  assert.deepEqual([r.under5.monthlyPay, r.from5.monthlyPay], [2_321_900, 2_375_400]);
});

test('2027년 8시간×5일 → 2,236,300원 (둘이 같음)', () => {
  const r = calc(8, 5);
  assert.equal(r.overtimeHours, 0);
  assert.deepEqual([r.under5.monthlyPay, r.from5.monthlyPay], [2_236_300, 2_236_300]);
});

test('주 40시간 이하는 예전 계산식과 같다 (4~8시간 × 1~6일)', () => {
  for (const wage of [c.minimumWage.hourlyRate, c.minimumWage2027.hourlyRate, 12_345]) {
    for (let h = 4; h <= 8; h++) for (let d = 1; d <= 6; d++) {
      const weekly = h * d;
      if (weekly > 40) continue;
      const holiday = weekly >= 15 ? Math.min((weekly / 40) * 8, 8) : 0;
      const before = Math.round(Math.round((weekly + holiday) * 4.345) * wage);
      const r = calc(h, d, wage);
      assert.equal(r.under5.monthlyPay, before, `${h}시간×${d}일`);
      assert.equal(r.from5.monthlyPay, before, `${h}시간×${d}일`);
    }
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
