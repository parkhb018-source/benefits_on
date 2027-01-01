// 연말정산 환급 계산기 — 순수 함수 계산 엔진
// 정책 숫자는 이 파일에 없다.
//   policy   = data/year-end-tax-policy.json (2026년 보험료율, 카드·특별세액공제, 표준세액공제)
//   incomeTax = data/income-tax-policy.json (근로소득공제·기본공제·세율·근로소득세액공제)
//   table    = data/withholding-tax-table.json (이미 낸 소득세를 모를 때 간이세액표로 추정)
//
// 계산 흐름: 소득공제 → 산출세액 → 세액공제. "항목별"과 "표준세액공제" 두 방법을 모두 계산해 세금이 적은 쪽을 쓴다.

import { getWageDeduction, calcWageIncomeTaxCredit, lookupWithholdingTax } from './income-tax-calculator.js?v=20270101';

/**
 * @typedef {Object} YearEndInput  금액은 모두 연간, 원
 * @property {number} annual           총급여
 * @property {number} dependents       기본공제 대상 수 (본인 포함)
 * @property {number} [creditCard]     신용카드
 * @property {number} [checkCard]      체크카드·현금영수증
 * @property {number} [medicalSelf]    의료비: 본인·65세 이상·6세 이하·장애인 등
 * @property {number} [medicalOther]   의료비: 그 밖의 가족
 * @property {number} [eduSelf]        교육비: 본인
 * @property {number} [eduUniversity]  교육비: 대학생 가족 합계
 * @property {number} [universityCount]
 * @property {number} [eduSchool]      교육비: 유치원·초중고 합계
 * @property {number} [schoolCount]
 * @property {number} [insurance]      보장성보험료
 * @property {number} [donation]       기부금
 * @property {number|null} [paidTax]   이미 낸 소득세(지방소득세 제외). null이면 간이세액표로 추정
 */

// 과세표준은 원 미만이 나올 수 있어 반올림하지 않고, 마지막 결정세액에서만 원 미만을 버린다.
function progressiveTax(taxable, incomeTax) {
  const b = incomeTax.incomeTaxBrackets.find((x) => x.max === null || taxable <= x.max);
  return taxable * b.rate - b.progressiveDeduction;
}

/** 2026년에 근로자가 낸 4대보험료(연간) */
export function calcAnnualInsurance(annual, policy) {
  const p = policy.insurance2026;
  const monthly = annual / 12;
  const pension = p.pensionCaps.reduce((s, c) => s + Math.min(monthly, c.cap) * p.pensionRate * c.months, 0);
  const health = annual * p.healthRate;
  return { pension, healthAndEmployment: health + health * p.ltCareRate + annual * p.employmentRate };
}

/** 카드 소득공제 — 조세특례제한법 제126조의2. 총급여 25%는 신용카드부터 채운다. */
export function calcCardDeduction({ annual, creditCard = 0, checkCard = 0 }, policy) {
  const c = policy.card;
  const minSpend = annual * c.minSpendRate;
  const creditOver = Math.max(0, creditCard - minSpend);
  const checkOver = Math.max(0, checkCard - Math.max(0, minSpend - creditCard));
  const limit = c.limits.find((l) => l.max === null || annual <= l.max).cap;
  return Math.min(creditOver * c.creditRate + checkOver * c.checkRate, limit);
}

/** 보험료·의료비·교육비·기부금 세액공제 — 소득세법 제59조의4 */
export function calcSpecialCredits(input, earnedIncome, policy) {
  const { annual, medicalSelf = 0, medicalOther = 0, eduSelf = 0, eduUniversity = 0, universityCount = 0,
    eduSchool = 0, schoolCount = 0, insurance = 0, donation = 0 } = input;
  const sc = policy.specialCredits;
  const m = sc.medical;
  const threshold = annual * m.thresholdRate;
  const other = Math.min(Math.max(0, medicalOther - threshold), m.otherFamilyCap);
  const self = Math.max(0, medicalSelf - Math.max(0, threshold - medicalOther));

  const e = sc.education;
  const eduBase = eduSelf + Math.min(eduUniversity, universityCount * e.universityCapPerPerson)
    + Math.min(eduSchool, schoolCount * e.schoolCapPerPerson);

  const d = sc.donation;
  const recognized = Math.min(donation, earnedIncome * d.incomeLimitRate);

  return {
    insurance: Math.min(insurance, sc.insurancePremium.cap) * sc.insurancePremium.rate,
    medical: (self + other) * m.rate,
    education: eduBase * e.rate,
    donation: Math.min(recognized, d.tierLimit) * d.rate + Math.max(0, recognized - d.tierLimit) * d.highRate,
  };
}

/** @param {YearEndInput} input */
export function calcYearEnd(input, policy, incomeTax, table) {
  const { annual, dependents } = input;
  const wageDeduction = Math.min(annual, getWageDeduction(annual, incomeTax));
  const earnedIncome = annual - wageDeduction;
  const basicDeduction = dependents * incomeTax.basicDeductionPerPerson;
  const { pension, healthAndEmployment } = calcAnnualInsurance(annual, policy);
  const cardDeduction = calcCardDeduction(input, policy);
  const credits = calcSpecialCredits(input, earnedIncome, policy);
  const creditSum = credits.insurance + credits.medical + credits.education + credits.donation;

  function settle(insuranceDeduction, specialCredit) {
    const taxable = Math.max(0, earnedIncome - basicDeduction - pension - insuranceDeduction - cardDeduction);
    const calculatedTax = progressiveTax(taxable, incomeTax);
    const wageCredit = calcWageIncomeTaxCredit(calculatedTax, annual, incomeTax);
    return { taxable, calculatedTax, wageCredit, specialCredit, finalTax: Math.floor(Math.max(0, calculatedTax - wageCredit - specialCredit)) };
  }
  const itemized = settle(healthAndEmployment, creditSum);
  const standard = settle(0, policy.specialCredits.standardTaxCredit);
  const method = standard.finalTax < itemized.finalTax ? 'standard' : 'itemized';
  const chosen = method === 'standard' ? standard : itemized;

  const estimated = input.paidTax === null || input.paidTax === undefined;
  const paidTax = estimated ? lookupWithholdingTax(annual / 12, dependents, table) * 12 : input.paidTax;
  const refund = paidTax - chosen.finalTax;

  return {
    wageDeduction, earnedIncome, basicDeduction, pension, healthAndEmployment, cardDeduction, credits,
    itemized, standard, method, ...chosen,
    paidTax, estimated, refund,
    refundWithLocal: refund + Math.round(refund * incomeTax.localIncomeTax.rate),
  };
}
