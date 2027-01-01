// 최저임금 월급 계산기 — 계산 엔진 (순수 함수, DOM·네트워크 의존 없음)
// 기준 숫자는 data/constants.json 의 weeklyHolidayPay(주휴 요건·40시간·4.345주)와 overtimePay(연장수당 배율)를 받는다.

/**
 * 주 40시간을 넘는 시간은 연장근로로 나눠, 직원 5명 미만(1배)·5명 이상(1.5배) 두 가지로 계산한다.
 * 연장시간이 없으면 두 결과는 같다.
 * @param {{ dailyHours: number, workDays: number, hourlyWage: number }} input
 */
export function calcMonthlyWage({ dailyHours, workDays, hourlyWage }, rules, overtime) {
  const weeklyHours = dailyHours * workDays;
  const regularHours = Math.min(weeklyHours, rules.fullTimeWeeklyHours);
  const overtimeHours = weeklyHours - regularHours;
  const hasHoliday = weeklyHours >= rules.minWeeklyHours;
  const holidayHours = hasHoliday ? (regularHours / rules.fullTimeWeeklyHours) * rules.holidayHoursPerFullWeek : 0;

  function result(multiplier) {
    const paidWeekly = regularHours + holidayHours + overtimeHours * multiplier;
    const monthlyHours = Math.round(paidWeekly * rules.weeksPerMonth);
    const monthlyPay = Math.round(monthlyHours * hourlyWage);
    return { monthlyHours, monthlyPay, weeklyPay: Math.round(paidWeekly * hourlyWage), annualPay: monthlyPay * 12 };
  }

  return {
    weeklyHours, regularHours, overtimeHours, hasHoliday, holidayHours,
    under5: result(overtime.under5Multiplier),
    from5: result(overtime.from5Multiplier),
  };
}
