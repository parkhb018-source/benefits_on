// 실수령액 계산기 — 근로소득세액공제 한도·간이세액표·실수령액 테스트
// 실행: node engine/income-tax-calculator.test.js
// 외부 의존성 없음(Node 내장 assert만 사용), 실제 data/*.json을 그대로 로드한다.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { getWageCreditCap, lookupWithholdingTax, calcNetSalary } from './income-tax-calculator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const load = (name) => JSON.parse(readFileSync(path.join(__dirname, '..', 'data', name), 'utf-8'));
const policy = load('income-tax-policy.json');
const table = load('withholding-tax-table.json');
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

for (const [man, cap] of [[3600, 716_000], [4300, 660_000], [7020, 560_000], [12050, 250_000], [13000, 200_000], [3300, 740_000], [7000, 660_000], [12000, 500_000]]) {
  test(`근로소득세액공제 한도: 총급여 ${man.toLocaleString()}만원 → ${cap.toLocaleString()}원`, () => {
    assert.equal(getWageCreditCap(man * MAN, policy), cap);
  });
}

test('간이세액표: 647행, 구간이 끊기지 않고, 열 합계가 원본과 같다', () => {
  const { rows, meta } = table;
  assert.equal(rows.length, meta.checksum.rows);
  assert.equal(rows[0][0], 770);
  for (let i = 1; i < rows.length; i++) assert.equal(rows[i][0], rows[i - 1][1]);
  assert.ok(rows.every((r) => r.length === 13 && r.every(Number.isInteger)));
  meta.checksum.columnSums.forEach((sum, i) => assert.equal(rows.reduce((s, r) => s + r[i + 2], 0), sum, (i + 1) + '명'));
});

test('간이세액표 경계: 770천원 미만 0원, 구간 시작값은 그 구간에 들어간다', () => {
  assert.equal(lookupWithholdingTax(769_999, 1, table), 0);
  const i = table.rows.findIndex((r) => r[0] === 3000);
  assert.equal(lookupWithholdingTax(3_000_000, 1, table), table.rows[i][2]);
  assert.equal(lookupWithholdingTax(2_999_999, 1, table), table.rows[i - 1][2]);
});

test('간이세액표 1,000만원 초과: 구간 경계에서 금액이 이어진다', () => {
  const at10m = lookupWithholdingTax(10_000_000, 1, table);
  assert.equal(at10m, 1_507_400);
  const b = table.overTenMillion;
  for (let i = 1; i < b.length; i++) {
    const p = b[i - 1];
    assert.equal(Math.round(p.add + (p.upTo - p.over) * 1000 * p.portion * p.rate), b[i].add);
  }
  assert.equal(lookupWithholdingTax(12_000_000, 1, table), at10m + 25_000 + 686_000);
});

for (const [name, annualGross, dependents, tax, net] of [
  ['월 200만·1명', 200 * MAN * 12, 1, 19_520, 1_776_634],
  ['월 300만·1명', 300 * MAN * 12, 1, 74_350, 2_615_374],
  ['월 300만·2명', 300 * MAN * 12, 2, 56_850, 2_634_624],
  ['월 500만·1명', 500 * MAN * 12, 1, 335_470, 4_126_248],
  ['연봉 5,000만·1명', 5000 * MAN, 1, 217_320, 3_507_002],
]) {
  test(`${name} → 소득세 ${tax.toLocaleString()}원, 실수령 ${net.toLocaleString()}원`, () => {
    const r = calcNetSalary({ annualGross, dependents }, policy, table);
    assert.deepEqual([r.incomeTax, r.netMonthly], [tax, net]);
  });
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
