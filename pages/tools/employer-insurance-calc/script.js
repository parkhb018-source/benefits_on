// 사장님 4대보험 부담금 계산기 — 화면 로직
// 계산은 engine/employer-insurance-calculator.js, 요율·상하한은 data/employer-insurance-policy.json 에만 있다.
// 이 파일은 직원 행 관리 · 입력 정리 · 결과 표시 · GA 이벤트만 담당한다.

import { calcPayroll, compareYears } from '../../../engine/employer-insurance-calculator.js?v=20270101';

const POLICY_URL = '../../../data/employer-insurance-policy.json?v=20270101';
const MAX_ROWS = 30;

// ===== GA4 맞춤 이벤트 (assets/js/analytics.js) =====
// analytics.js 미로딩(광고차단 등)에서도 계산기는 정상 동작해야 하므로 항상 try/catch로 감싼다.
const TOOL_ID = 'employer-insurance-calc';
function safeTrack(fn) {
  try { fn(); } catch (e) { /* 조용히 무시 */ }
}
let startTracked = false;

const $ = (id) => document.getElementById(id);
const list = $('employee-list');
const template = $('employee-template');
const addBtn = $('add-btn');
const calcBtn = $('calc-btn');

let policy = null;

function won(n) {
  return n.toLocaleString('ko-KR') + '원';
}

function num(n) {
  return n.toLocaleString('ko-KR');
}

function signedWon(n) {
  return (n >= 0 ? '+' : '−') + Math.abs(n).toLocaleString('ko-KR') + '원';
}

// 2500000 → "= 250만 원", 3001500 → "= 300만 1,500원"
function manText(n) {
  if (!n) return '';
  const man = Math.floor(n / 10000);
  const rest = n % 10000;
  if (!man) return '= ' + rest.toLocaleString('ko-KR') + '원';
  if (!rest) return '= ' + man.toLocaleString('ko-KR') + '만 원';
  return '= ' + man.toLocaleString('ko-KR') + '만 ' + rest.toLocaleString('ko-KR') + '원';
}

function readSalary(input) {
  const digits = String(input.value || '').replace(/[^0-9]/g, '');
  return digits ? parseInt(digits, 10) : 0;
}

function rows() {
  return Array.from(list.querySelectorAll('.employee-row'));
}

function refreshRows() {
  const all = rows();
  all.forEach((row, i) => {
    row.querySelector('.employee-title').textContent = '직원 ' + (i + 1);
    row.querySelector('.del-btn').hidden = all.length === 1;
  });
  const full = all.length >= MAX_ROWS;
  addBtn.disabled = full;
  $('add-limit').hidden = !full;
}

function addRow() {
  if (rows().length >= MAX_ROWS) return;
  list.appendChild(template.content.cloneNode(true));
  refreshRows();
}

function employees() {
  return rows().map((row) => ({
    salary: readSalary(row.querySelector('.salary-input')),
    over60: row.querySelector('.over60-input').checked,
    retirementEligible: row.querySelector('.retire-input').checked,
    employmentInsured: row.querySelector('.employment-input').checked,
    hiredAfter65: row.querySelector('.after65-input').checked,
  }));
}

function render() {
  const years = policy.years;
  const fromYear = years[0];
  const toYear = years[years.length - 1];
  const staff = employees();
  const payroll = calcPayroll(staff, policy, toYear);
  const diff = compareYears(staff, policy, fromYear, toYear);

  $('sum-total-label').textContent = toYear + '년 사장님 부담 합계';
  $('sum-total-month').textContent = won(payroll.monthlyInsurance);
  $('sum-total-year').textContent = won(payroll.annualInsurance);
  $('sum-diff-label').textContent = fromYear + '년보다';
  $('sum-diff-month').textContent = signedWon(diff.monthlyDiff);
  $('sum-diff-year').textContent = signedWon(diff.annualDiff);
  $('sum-ret-month').textContent = won(payroll.monthlyRetirement);
  $('sum-ret-year').textContent = won(payroll.annualRetirement);
  $('table-heading').textContent = '직원별 사장님 부담 (' + toYear + '년, 단위: 원)';

  const body = $('result-body');
  body.textContent = '';
  const foot = { pension: 0, health: 0, ltCare: 0, employment: 0 };
  payroll.rows.forEach((r, i) => {
    foot.pension += r.pension;
    foot.health += r.health;
    foot.ltCare += r.ltCare;
    foot.employment += r.employment;
    const tr = document.createElement('tr');
    ['직원 ' + (i + 1), num(r.pension), num(r.health), num(r.ltCare), num(r.employment), num(r.insurance)].forEach((text) => {
      const td = document.createElement('td');
      td.textContent = text;
      tr.appendChild(td);
    });
    body.appendChild(tr);
  });
  $('foot-pension').textContent = num(foot.pension);
  $('foot-health').textContent = num(foot.health);
  $('foot-ltcare').textContent = num(foot.ltCare);
  $('foot-employment').textContent = num(foot.employment);
  $('foot-total').textContent = num(payroll.monthlyInsurance);

  $('result-panel').hidden = false;
  return staff.length;
}

function reset() {
  list.textContent = '';
  addRow();
  $('result-panel').hidden = true;
}

list.addEventListener('input', (e) => {
  if (!startTracked) {
    startTracked = true;
    safeTrack(() => window.trackToolStart && window.trackToolStart(TOOL_ID));
  }
  const t = e.target;
  if (t.classList.contains('salary-input')) {
    const n = readSalary(t);
    const formatted = n ? n.toLocaleString('ko-KR') : '';
    if (t.value !== formatted) t.value = formatted;
    const row = t.closest('.employee-row');
    row.querySelector('.salary-man').textContent = manText(n);
    row.querySelector('.low-pay-note').hidden = !(policy && n > 0 && n < policy.employment.lowPayThreshold);
  }
});

list.addEventListener('click', (e) => {
  const btn = e.target.closest('.del-btn');
  if (!btn || rows().length <= 1) return;
  btn.closest('.employee-row').remove();
  refreshRows();
});

addBtn.addEventListener('click', addRow);

calcBtn.addEventListener('click', () => {
  if (!policy) return;
  const count = render();
  safeTrack(() => window.trackToolRun && window.trackToolRun(TOOL_ID, { employees: count }));
});

$('reset-btn').addEventListener('click', reset);

addRow();
calcBtn.disabled = true;

fetch(POLICY_URL)
  .then((res) => {
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  })
  .then((data) => {
    policy = data;
    calcBtn.disabled = false;
  })
  .catch(() => {
    $('load-error').hidden = false;
    calcBtn.disabled = true;
  });
