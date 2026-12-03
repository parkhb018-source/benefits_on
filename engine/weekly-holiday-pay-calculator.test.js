// 주휴수당 계산기 — 계산 테스트
// 실행: node engine/weekly-holiday-pay-calculator.test.js
// 외부 의존성 없음(Node 내장 assert만 사용), 실제 data/constants.json을 그대로 로드한다.
// 기대값은 Phase 49 지시문 D절 표를 그대로 따른다.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { calcWeek, calcFourWeek, checkIncludedWage, calcUnpaid } from './weekly-holiday-pay-calculator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const constants = JSON.parse(
  readFileSync(path.join(__dirname, '..', 'data', 'constants.json'), 'utf-8')
);
const rules = constants.weeklyHolidayPay;
const WAGE = { 2026: constants.minimumWage.hourlyRate, 2027: constants.minimumWage2027.hourlyRate };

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

test('최저시급 2026 = 10,320 / 2027 = 10,700', () => {
  assert.equal(WAGE[2026], 10_320);
  assert.equal(WAGE[2027], 10_700);
});

// D절 calcWeek 표: [basis, 연장, 주휴시간], 2026 [주휴수당, 주급, 월], 2027 [주휴수당, 주급, 월]
const weekCases = [
  { days: [4, 4, 0, 4, 4, 0, 0], basis: 16, ot: 0, hol: 3.2, y2026: [33_024, 198_144, 856_560], y2027: [34_240, 205_440, 888_100] },
  { days: [4, 4, 4, 4, 4, 0, 0], basis: 20, ot: 0, hol: 4, y2026: [41_280, 247_680, 1_073_280], y2027: [42_800, 256_800, 1_112_800] },
  { days: [3, 3, 3, 3, 3, 0, 0], basis: 15, ot: 0, hol: 3, y2026: [30_960, 185_760, 804_960], y2027: [32_100, 192_600, 834_600] },
  { days: [7, 7, 0, 0, 0, 0, 0], basis: 14, ot: 0, hol: 0, y2026: [0, 144_480, 629_520], y2027: [0, 149_800, 652_700] },
  { days: [4, 4, 4, 4, 4, 10, 0], basis: 28, ot: 2, hol: 5.6, y2026: [57_792, 346_752, 1_506_720], y2027: [59_920, 359_520, 1_562_200] },
  { days: [10, 10, 10, 10, 10, 0, 0], basis: 40, ot: 10, hol: 8, y2026: [82_560, 495_360, 2_156_880], y2027: [85_600, 513_600, 2_236_300] },
];

for (const c of weekCases) {
  for (const year of [2026, 2027]) {
    test('calcWeek ' + c.days.join(',') + ' ' + year, () => {
      const r = calcWeek({ dailyHours: c.days, hourlyWage: WAGE[year] }, rules);
      assert.equal(r.basisHours, c.basis);
      assert.equal(r.overtimeHours, c.ot);
      assert.equal(r.holidayHours, c.hol);
      assert.equal(r.eligible, c.basis >= 15);
      const [pay, weekly, monthly] = c['y' + year];
      assert.equal(r.holidayPay, pay);
      assert.equal(r.weeklyPay, weekly);
      assert.equal(r.monthlyPay, monthly);
    });
  }
}

test('최저임금 계산기와 같은 값: 15시간 2027 월 834,600 / 40시간 2027 월 2,236,300', () => {
  assert.equal(calcWeek({ dailyHours: [3, 3, 3, 3, 3, 0, 0], hourlyWage: 10_700 }, rules).monthlyPay, 834_600);
  assert.equal(calcWeek({ dailyHours: [8, 8, 8, 8, 8, 0, 0], hourlyWage: 10_700 }, rules).monthlyPay, 2_236_300);
  assert.equal(constants.minimumWage2027.monthlyStandard209, 2_236_300);
});

test('사장님 참고 시간당 인건비', () => {
  assert.equal(calcWeek({ dailyHours: [4, 4, 4, 4, 4, 0, 0], hourlyWage: 10_320 }, rules).ownerHourlyCost, 12_384);
  assert.equal(calcWeek({ dailyHours: [7, 7, 0, 0, 0, 0, 0], hourlyWage: 10_320 }, rules).ownerHourlyCost, 10_320);
});

test('0.5시간 단위 반올림·음수·숫자 아님', () => {
  assert.equal(calcWeek({ dailyHours: [4.4, 4.3, 0, 0, 0, 0, 0], hourlyWage: 10_000 }, rules).basisHours, 9);
  assert.equal(calcWeek({ dailyHours: [-3, 'abc', 4, 0, 0, 0, 0], hourlyWage: 10_000 }, rules).basisHours, 4);
});

test('calcFourWeek [20,10,20,14] 2027 → 평균 16, 주휴 3.2시간 34,240 / 주급 205,440', () => {
  const r = calcFourWeek({ weeklyHours: [20, 10, 20, 14], hourlyWage: 10_700 }, rules);
  assert.equal(r.avgHours, 16);
  assert.equal(r.eligible, true);
  assert.equal(r.holidayHours, 3.2);
  assert.equal(r.holidayPay, 34_240);
  assert.equal(r.weeklyPay, 205_440);
});

test('calcFourWeek [14,14,16,14] 2027 → 평균 14.5, 미발생, 주급 155,150', () => {
  const r = calcFourWeek({ weeklyHours: [14, 14, 16, 14], hourlyWage: 10_700 }, rules);
  assert.equal(r.avgHours, 14.5);
  assert.equal(r.eligible, false);
  assert.equal(r.holidayPay, 0);
  assert.equal(r.weeklyPay, 155_150);
});

test('checkIncludedWage 12,000 + 2026 → 기준 12,384, 미달 384, 96%, 환산 10,000', () => {
  const r = checkIncludedWage({ receivedHourly: 12_000, minWage: 10_320 }, rules);
  assert.equal(r.threshold, 12_384);
  assert.equal(r.threshold, constants.weeklyHolidayPay.includedHourly2026);
  assert.equal(r.ok, false);
  assert.equal(r.diff, 384);
  assert.equal(r.percent, 96);
  assert.equal(r.baseEquivalent, 10_000);
});

test('checkIncludedWage 12,000 + 2027 → 기준 12,840, 미달 840, 93%', () => {
  const r = checkIncludedWage({ receivedHourly: 12_000, minWage: 10_700 }, rules);
  assert.equal(r.threshold, 12_840);
  assert.equal(r.threshold, constants.weeklyHolidayPay.includedHourly2027);
  assert.equal(r.ok, false);
  assert.equal(r.diff, 840);
  assert.equal(r.percent, 93);
});

test('checkIncludedWage 12,840 + 2027 → 충족', () => {
  const r = checkIncludedWage({ receivedHourly: 12_840, minWage: 10_700 }, rules);
  assert.equal(r.ok, true);
  assert.equal(r.percent, 100);
});

// D절 calcUnpaid 표 (today = 2026-12-03)
const unpaidCases = [
  { start: '2022-12-05', end: '2026-11-29', absent: 0, weeks: 208, within: 157, expired: 51, claimable: 157, amount: 6_480_960 },
  { start: '2026-03-02', end: '2026-11-29', absent: 0, weeks: 39, within: 39, expired: 0, claimable: 39, amount: 1_609_920 },
  { start: '2026-03-02', end: '2026-11-29', absent: 2, weeks: 39, within: 39, expired: 0, claimable: 37, amount: 1_527_360 },
  { start: '2026-11-23', end: '2026-11-28', absent: 0, weeks: 0, within: 0, expired: 0, claimable: 0, amount: 0 },
];

for (const c of unpaidCases) {
  test('calcUnpaid ' + c.start + ' ~ ' + c.end + ' 결근 ' + c.absent, () => {
    const r = calcUnpaid({ start: c.start, end: c.end, today: '2026-12-03', absentWeeks: c.absent, holidayPay: 41_280 }, rules);
    assert.equal(r.weeks, c.weeks);
    assert.equal(r.withinWeeks, c.within);
    assert.equal(r.expiredWeeks, c.expired);
    assert.equal(r.claimableWeeks, c.claimable);
    assert.equal(r.amount, c.amount);
  });
}

test('calcUnpaid 종료일이 시작일보다 앞 → 0', () => {
  const r = calcUnpaid({ start: '2026-11-29', end: '2026-03-02', today: '2026-12-03', absentWeeks: 0, holidayPay: 41_280 }, rules);
  assert.equal(r.weeks, 0);
  assert.equal(r.amount, 0);
});

test('calcUnpaid 오늘이 2월 29일 → 3년 전 2월 28일이 기준', () => {
  // 2025-02-22(토) ~ 2025-02-28(금) 한 주: 마지막 날 2025-02-28 >= 기준 2025-02-28 → 청구 가능
  const r = calcUnpaid({ start: '2025-02-22', end: '2025-02-28', today: '2028-02-29', absentWeeks: 0, holidayPay: 1 }, rules);
  assert.equal(r.withinWeeks, 1);
  const r2 = calcUnpaid({ start: '2025-02-21', end: '2025-02-27', today: '2028-02-29', absentWeeks: 0, holidayPay: 1 }, rules);
  assert.equal(r2.withinWeeks, 0);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
