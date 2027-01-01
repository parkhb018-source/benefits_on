// 근로소득세·4대보험 계산기 — 순수 함수 계산 엔진
// 정책 숫자는 이 파일에 없다. ../data/income-tax-policy.json 과 ../data/withholding-tax-table.json(간이세액표)에서 온다.
// 법/정책이 바뀌면 policy.json만 수정하면 된다.
//
// 실수령액(calcNetSalary): 4대보험(월) → 간이세액표 소득세 → 지방소득세
// 연말정산(year-end-tax-calculator.js)은 이 파일의 근로소득공제·근로소득세액공제·간이세액표 함수를 함께 쓴다.

/**
 * @typedef {Object} NetSalaryInput
 * @property {number} annualGross  연간 총급여 (원)
 * @property {number} dependents   부양가족 수 (본인 포함)
 */

function findBracket(brackets, amount) {
  for (const b of brackets) {
    if (b.max === null || amount <= b.max) return b;
  }
  throw new Error('구간을 찾을 수 없습니다');
}

/**
 * 4대보험(국민연금·건강보험·장기요양보험·고용보험) 월 공제액 계산.
 * @param {number} monthlyWage 월 급여(원)
 * @param {Object} policy data/income-tax-policy.json 의 내용
 * @returns {{ pension: number, health: number, ltCare: number, employment: number }}
 */
export function calcInsurance(monthlyWage, policy) {
  const p = policy.insurance;
  const pension = Math.round(Math.min(monthlyWage, p.pensionCap) * p.pensionRate);
  const health = Math.round(monthlyWage * p.healthRate);
  const ltCare = Math.round(health * p.ltCareRate);
  const employment = Math.round(monthlyWage * p.employmentRate);
  return { pension, health, ltCare, employment };
}

/**
 * 근로소득공제(연간) — 소득세법 제47조. 한도(cap) 적용까지 이 함수 안에서 처리한다.
 * @param {number} annualGross 연간 총급여(원)
 * @param {Object} policy
 * @returns {number}
 */
export function getWageDeduction(annualGross, policy) {
  const b = findBracket(policy.wageDeduction.brackets, annualGross);
  const raw = b.base + (annualGross - b.threshold) * b.rate;
  return Math.min(raw, policy.wageDeduction.cap);
}

/**
 * 근로소득세액공제 한도 — 소득세법 제59조 제2항. 총급여가 늘수록 구간별 최저액까지 줄어든다.
 * @param {number} annualGross 연간 총급여(원)
 * @param {Object} policy
 * @returns {number}
 */
export function getWageCreditCap(annualGross, policy) {
  const b = findBracket(policy.wageIncomeTaxCredit.capBrackets, annualGross);
  return Math.round(Math.max(b.min, b.base - (annualGross - b.threshold) * b.rate));
}

/**
 * 근로소득세액공제 — 산출세액 130만원 이하분 55%, 초과분 30%, 총급여 구간별 한도 적용.
 * @param {number} calculatedTax 산출세액(원)
 * @param {number} annualGross 연간 총급여(원)
 * @param {Object} policy
 * @returns {number}
 */
export function calcWageIncomeTaxCredit(calculatedTax, annualGross, policy) {
  const c = policy.wageIncomeTaxCredit;
  const base = c.lowThreshold * c.lowRate;
  const credit = calculatedTax <= c.lowThreshold
    ? calculatedTax * c.lowRate
    : base + (calculatedTax - c.lowThreshold) * c.highRate;
  return Math.min(credit, getWageCreditCap(annualGross, policy));
}

/**
 * 근로소득 간이세액표(소득세법 시행령 별표 2)에서 월 소득세를 찾는다. 100% 기준, 자녀 공제 없음.
 * @param {number} monthlyWage 월급여(원, 비과세 제외)
 * @param {number} dependents 공제대상가족 수 (본인 포함, 표는 11명까지)
 * @param {Object} table data/withholding-tax-table.json 의 내용
 * @returns {number}
 */
export function lookupWithholdingTax(monthlyWage, dependents, table) {
  const col = 1 + Math.min(Math.max(dependents, 1), 11);
  const rows = table.rows;
  const last = rows[rows.length - 1]; // 월급여가 정확히 10,000천원일 때
  const thousand = monthlyWage / 1000;
  if (thousand < rows[0][0]) return 0;
  if (thousand < last[0]) return rows.find((r) => thousand < r[1])[col];
  if (thousand === last[0]) return last[col];
  const b = table.overTenMillion.find((x) => x.upTo === null || thousand <= x.upTo);
  const tax = last[col] + b.add + (monthlyWage - b.over * 1000) * b.portion * b.rate;
  return Math.floor(Math.round(tax) / 10) * 10; // 10원 미만 버림
}

/**
 * 실수령액 전체 계산 파이프라인 — 4대보험 → 간이세액표 소득세 → 지방소득세.
 * @param {NetSalaryInput} input
 * @param {Object} policy
 * @param {Object} table data/withholding-tax-table.json 의 내용
 * @returns {{
 *   insurance: { pension: number, health: number, ltCare: number, employment: number },
 *   incomeTax: number,
 *   localTax: number,
 *   totalDeduction: number,
 *   netMonthly: number,
 *   netAnnual: number
 * }}
 */
export function calcNetSalary(input, policy, table) {
  const { annualGross, dependents } = input;
  const monthly = annualGross / 12;

  const insurance = calcInsurance(monthly, policy);
  const monthlyInsuranceTotal = insurance.pension + insurance.health + insurance.ltCare + insurance.employment;

  const incomeTax = lookupWithholdingTax(monthly, dependents, table);
  const localTax = Math.round(incomeTax * policy.localIncomeTax.rate);

  const totalDeduction = monthlyInsuranceTotal + incomeTax + localTax;
  const netMonthly = Math.round(monthly - totalDeduction);
  const netAnnual = netMonthly * 12;

  return { insurance, incomeTax, localTax, totalDeduction, netMonthly, netAnnual };
}
