// 실업급여(구직급여) 계산기 — 계산 엔진 (순수 함수, DOM·네트워크 의존 없음)
// 기준 숫자는 전부 data/constants.json 에서 온다.
//   limits = unemployment / unemployment2027 (퇴사 연도별 상한액·최저임금)
//   rules  = unemploymentRules (하한액 비율, 평균임금 환산 일수, 통상임금 환산 시간, 가입기간 판정, 소정급여일수)

/** 하한액 = 최저임금 × 80% × 하루 소정근로시간(최대 8시간) — 고용보험법 제45조 제4항·제46조 */
export function dailyFloorFor(dailyHours, limits, rules) {
  const hours = Math.min(dailyHours, rules.standardDailyHours);
  return Math.round((limits.minWageBase * rules.floorRatePct * hours) / 100);
}

/**
 * 가입기간(개월)만으로 보는 180일 요건 판정.
 * 180일은 보수를 받은 날만 세므로(고용보험법 제41조) 6개월이어도 모자랄 수 있다.
 * @returns {'short'|'check'|'ok'}
 */
export function insuredStatus(insureMonths, rules) {
  if (insureMonths < rules.minMonths) return 'short';
  if (insureMonths < rules.checkUntilMonths) return 'check';
  return 'ok';
}

/** 소정급여일수 — 고용보험법 제50조·별표 1 */
export function benefitDaysFor(insureMonths, over50, rules) {
  const years = Math.floor(insureMonths / 12);
  const table = over50 ? rules.benefitDays.over50 : rules.benefitDays.under50;
  let i = 0;
  while (i < rules.benefitYears.length && years >= rules.benefitYears[i]) i++;
  return table[i];
}

/**
 * 큰 쪽 임금(평균임금·통상임금)의 60% — 고용보험법 제45조 제2항.
 * 하루 skipUpToDailyHours 이하는 주 15시간 미만이라 월 통상임금 × 8 ÷ 209 식이 맞지 않아 비교하지 않는다(ordinarySkipped).
 * monthlyOrdinaryWage 가 없으면 평균임금으로만 계산한다.
 * @param {{ monthlyWage: number, monthlyOrdinaryWage?: number, insureMonths: number, dailyHours: number, over50: boolean }} input 월급은 원, 세전
 */
export function calcUnemployment(input, limits, rules) {
  const { monthlyWage, monthlyOrdinaryWage, insureMonths, dailyHours, over50 } = input;
  const dailyAverage = (monthlyWage * rules.averageMonths) / rules.averageDays;
  const ordinarySkipped = dailyHours <= rules.ordinaryWage.skipUpToDailyHours;
  const dailyOrdinary = monthlyOrdinaryWage && !ordinarySkipped
    ? (monthlyOrdinaryWage * rules.ordinaryWage.dailyHours) / rules.ordinaryWage.monthlyHours
    : null;
  const wageBasis = dailyOrdinary !== null && dailyOrdinary > dailyAverage ? 'ordinary' : 'average';
  const dailyWage = wageBasis === 'ordinary' ? dailyOrdinary : dailyAverage;
  const computed = Math.round((dailyWage * rules.replaceRatePct) / 100);
  const dailyFloor = dailyFloorFor(dailyHours, limits, rules);
  const dailyBenefit = Math.min(limits.dailyCeiling, Math.max(dailyFloor, computed));
  const benefitDays = benefitDaysFor(insureMonths, over50, rules);
  return {
    status: insuredStatus(insureMonths, rules),
    dailyAverage: Math.round(dailyAverage),
    dailyOrdinary: dailyOrdinary === null ? null : Math.round(dailyOrdinary),
    ordinarySkipped,
    wageBasis,
    computed,
    dailyFloor,
    dailyCeiling: limits.dailyCeiling,
    dailyBenefit,
    applied: computed < dailyFloor ? 'floor' : computed > limits.dailyCeiling ? 'ceiling' : 'none',
    benefitDays,
    total: dailyBenefit * benefitDays,
  };
}
