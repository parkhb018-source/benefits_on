// 사장님 부가세 계산기 — 계산 테스트
// 실행: node engine/vat-calculator.test.js
// 외부 의존성 없음(Node 내장 assert만 사용), 실제 data/vat-policy.json을 그대로 로드한다.
// 오늘 = 2026-12-08 고정. 기대값은 작업 지시서 4절 표(T1~T10, B1~B11)를 그대로 따른다.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { calcVat } from './vat-calculator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const policy = JSON.parse(readFileSync(path.join(__dirname, '..', 'data', 'vat-policy.json'), 'utf-8'));

const TODAY = '2026-12-08';
const G_FIRST = '2026-2';
const S_FIRST = '2026';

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

function run(type, biz, v, period) {
  return calcVat(
    { type, biz, mode: 'full', period: period || (type === 's' ? S_FIRST : G_FIRST), pct: '15', v },
    policy,
    TODAY
  );
}

const T1 = { g1: 110e6, g2: 100e6, g3: 10e6, g10: 30e6, g15: 30e6, g17: 1.5e6 };

test('T1 일반 음식점 전체 흐름', () => {
  assert.equal(run('g', 'rest', T1).fin, 1_592_936);
});
test('T2 의제매입 한도', () => {
  assert.equal(run('g', 'rest', { g1: 66e6, g15: 50e6 }).D, 3_715_596);
});
test('T3 2억 원 초과 8/108', () => {
  assert.equal(run('g', 'rest', { g1: 275e6, g15: 100e6 }).D, 7_407_407);
});
test('T4 카드 공제가 낼 세금에 막힘', () => {
  assert.equal(run('g', 'rest', { g1: 55e6, g2: 55e6, g10: 42e6, g15: 6e6 }).fin, 0);
});
test('T5 간이 음식점 전체 흐름', () => {
  assert.equal(run('s', 'rest', { s1: 80e6, s2: 70e6, s3: 33e6 }).fin, 125_000);
});
test('T6 간이 납부면제', () => {
  assert.equal(run('s', 'rest', { s1: 45e6 }).fin, 0);
});
test('T7 간이 공제가 세액보다 큼', () => {
  assert.equal(run('s', 'rest', { s1: 50e6, s2: 50e6, s3: 30e6 }).fin, 0);
});
test('T8 카드 공제 연 한도 (소매업)', () => {
  assert.equal(run('g', 'retail', { g1: 220e6, g2: 200e6, g10: 100e6, g18: 9e6 }).fin, 9_000_000);
});
test('T9 적립 플랜 매달 (오늘 2026-12-08)', () => {
  assert.equal(run('g', 'rest', T1).plan.monthly, 797_000);
});
test('T10 작년 10억 원 초과', () => {
  assert.equal(run('g', 'rest', { ...T1, c4: 'yes' }).fin, 3_022_936);
});

test('B1 과세표준 2억 원 정확 → 9/109', () => {
  const r = run('g', 'rest', { g1: 220e6, g15: 100e6 });
  assert.equal(r.D, 8_256_880);
  assert.equal(r.fin, 11_743_120);
});
test('B2 과세표준 2억 원 초과 → 8/108', () => {
  const r = run('g', 'rest', { g1: 220_000_011, g15: 100e6 });
  assert.equal(r.D, 7_407_407);
  assert.equal(r.fin, 12_592_594);
});
test('B3 음식점 1억 원 이하 한도율 75%', () => {
  const r = run('g', 'rest', { g1: 110e6, g15: 100e6 });
  assert.equal(r.D, 6_192_660);
  assert.equal(r.fin, 3_807_340);
});
test('B4 2028년 1기 (기본 한도율·카드 1%)', () => {
  const r = run('g', 'rest', { g1: 110e6, g2: 110e6, g15: 100e6 }, '2028-1');
  assert.equal(r.D, 4_128_440);
  assert.equal(r.K, 1_100_000);
  assert.equal(r.fin, 4_771_560);
});
test('B5 떡방앗간·도정업 6/106 + 카드 공제', () => {
  const r = run('g', 'mfgRice', { g1: 110e6, g2: 100e6, g15: 30e6 });
  assert.equal(r.D, 1_698_113);
  assert.equal(r.K, 1_300_000);
  assert.equal(r.fin, 7_001_887);
});
test('B6 과자점 카드 공제 대상 아님', () => {
  const r = run('g', 'mfgBake', { g1: 110e6, g2: 100e6, g15: 30e6 });
  assert.equal(r.K, 0);
  assert.equal(r.fin, 8_301_887);
});
test('B7 그 외 업종 카드 공제 확정 불가', () => {
  const r = run('g', 'other', { g1: 110e6, g2: 100e6, g10: 30e6 });
  assert.equal(r.K, 0);
  assert.equal(r.fin, 7_000_000);
});
test('B8 간이 4,800만 원 미만 → 예정부과 환급', () => {
  assert.equal(run('s', 'rest', { s1: 47_999_999, s4: 100_000 }).fin, -100_000);
});
test('B9 간이 4,800만 원 정확 → 납부', () => {
  assert.equal(run('s', 'rest', { s1: 48e6, s2: 40e6, s3: 10e6 }).fin, 150_000);
});
test('B10 간이 과자점 (부가가치율 20%, 카드 공제 없음)', () => {
  assert.equal(run('s', 'mfgBake', { s1: 80e6, s2: 70e6, s3: 10e6 }).fin, 1_550_000);
});
test('B11 일반 소매업 환급', () => {
  assert.equal(run('g', 'retail', { g1: 11e6, g2: 11e6, g10: 50e6 }).fin, -4_000_000);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
