// 사장님 4대보험 부담금 계산기 — 계산 엔진 (순수 함수, DOM·네트워크 의존 없음)
// 요율·상하한은 모두 data/employer-insurance-policy.json 에서 받는다(이 파일에 정책 숫자 없음).
// 요율은 만분율 정수(719 = 7.19%)라 계산은 "정수 곱셈 → 10000으로 나눈 뒤 원 미만 버림"으로 한다.
// (3000000 * 0.0719 같은 부동소수점 곱은 215699.99…가 되어 1원이 틀린다)

const BP_DENOMINATOR = 10000; // 만분율 분모
const MONTHS_PER_YEAR = 12;

function yearKey(policy, year) {
  const key = String(year);
  const years = Array.isArray(policy.years) ? policy.years.map(String) : [];
  if (
    years.indexOf(key) === -1 ||
    policy.pension.rateBp[key] === undefined ||
    policy.health.rateBp[key] === undefined ||
    policy.ltCare.ratioToHealthBp[key] === undefined
  ) {
    throw new Error('정의되지 않은 연도: ' + year);
  }
  return key;
}

function toSalary(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

function applyBp(amount, bp) {
  return Math.floor((amount * bp) / BP_DENOMINATOR);
}

export function calcEmployee(input, policy, year) {
  const key = yearKey(policy, year);
  const salary = toSalary(input && input.salary);
  const over60 = !!(input && input.over60);
  const retirementEligible = !!(input && input.retirementEligible);

  const p = policy.pension;
  let pensionBase = 0;
  if (salary > 0) {
    const truncated = Math.floor(salary / p.baseTruncateUnit) * p.baseTruncateUnit;
    pensionBase = Math.min(Math.max(truncated, p.baseLimit.min), p.baseLimit.max);
  }
  const pensionTotal = over60 ? 0 : applyBp(pensionBase, p.rateBp[key]);
  const pension = Math.floor(pensionTotal / p.employerDivisor);

  const healthTotal = applyBp(salary, policy.health.rateBp[key]);
  const health = Math.floor(healthTotal / policy.health.employerDivisor);

  const ltCareTotal = applyBp(healthTotal, policy.ltCare.ratioToHealthBp[key]);
  const ltCare = Math.floor(ltCareTotal / policy.ltCare.employerDivisor);

  const insurance = pension + health + ltCare;
  const retirementReserve = retirementEligible ? Math.floor(salary / policy.retirement.monthlyDivisor) : 0;

  return { pensionBase, pension, health, ltCare, insurance, retirementReserve };
}

export function calcPayroll(employees, policy, year) {
  const list = Array.isArray(employees) ? employees : [];
  const rows = list.map((e) => calcEmployee(e, policy, year));
  if (!list.length) yearKey(policy, year); // 직원이 없어도 연도 검사는 한다
  const monthlyInsurance = rows.reduce((s, r) => s + r.insurance, 0);
  const monthlyRetirement = rows.reduce((s, r) => s + r.retirementReserve, 0);
  return {
    rows,
    monthlyInsurance,
    annualInsurance: monthlyInsurance * MONTHS_PER_YEAR,
    monthlyRetirement,
    annualRetirement: monthlyRetirement * MONTHS_PER_YEAR,
  };
}

export function compareYears(employees, policy, fromYear, toYear) {
  const from = calcPayroll(employees, policy, fromYear);
  const to = calcPayroll(employees, policy, toYear);
  return {
    monthlyDiff: to.monthlyInsurance - from.monthlyInsurance,
    annualDiff: to.annualInsurance - from.annualInsurance,
  };
}
