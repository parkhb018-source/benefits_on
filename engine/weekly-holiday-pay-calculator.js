// 주휴수당 계산기 — 계산 엔진 (순수 함수, DOM·네트워크 의존 없음)
// 기준 숫자(15시간·40시간·8시간·4.345주·1.2배·3년)는 data/constants.json 의 weeklyHolidayPay 를 rules 로 받는다.
// 근무시간은 0.5시간 단위로 받아 분(정수)으로 계산하고, 금액은 마지막에 한 번만 Math.round 한다.
// (최저임금 계산기와 같은 반올림 방식 → 같은 조건이면 두 계산기의 월 금액이 같다)

const MIN_PER_HOUR = 60;
const DAY_MS = 86400000;

function toWage(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// 시간 → 분. 0 이상, 0.5시간(30분) 단위로 반올림.
function toMinutes(hours) {
  const n = Number(hours);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 2) * 30;
}

// 평균 주 소정근로시간 = sumMin / count (분). 나눗셈을 금액 계산 끝까지 미뤄 소수 오차를 줄인다.
function weekFromMinutes(sumMin, count, wage, rules) {
  const full = rules.fullTimeWeeklyHours;
  const den = full * MIN_PER_HOUR * count;                 // 분자 ÷ den = 시간
  const eligible = sumMin >= rules.minWeeklyHours * MIN_PER_HOUR * count;
  const basisNum = sumMin * full;
  const holidayNum = eligible ? sumMin * rules.holidayHoursPerFullWeek : 0;
  const totalNum = basisNum + holidayNum;
  const monthlyHours = Math.round((totalNum * rules.weeksPerMonth) / den);
  return {
    basisHours: basisNum / den,
    eligible,
    holidayHours: holidayNum / den,
    holidayPay: Math.round((holidayNum * wage) / den),
    weeklyPay: Math.round((totalNum * wage) / den),
    monthlyHours,
    monthlyPay: Math.round(monthlyHours * wage),
  };
}

// 요일별(월~일 7칸) 근무시간으로 한 주 주휴수당 계산.
// 하루 8시간·주 40시간을 넘는 시간은 연장근로로 빼고 소정근로시간만 본다.
export function calcWeek({ dailyHours, hourlyWage }, rules) {
  const wage = toWage(hourlyWage);
  const dayCap = rules.fullTimeDailyHours * MIN_PER_HOUR;
  const weekCap = rules.fullTimeWeeklyHours * MIN_PER_HOUR;
  let scheduled = 0;
  let overtime = 0;
  (Array.isArray(dailyHours) ? dailyHours : []).slice(0, 7).forEach((h) => {
    const m = toMinutes(h);
    scheduled += Math.min(m, dayCap);
    overtime += Math.max(m - dayCap, 0);
  });
  const basisMin = Math.min(scheduled, weekCap);
  overtime += scheduled - basisMin;

  const r = weekFromMinutes(basisMin, 1, wage, rules);
  return {
    basisHours: r.basisHours,
    overtimeHours: overtime / MIN_PER_HOUR,
    eligible: r.eligible,
    holidayHours: r.holidayHours,
    holidayPay: r.holidayPay,
    weeklyPay: r.weeklyPay,
    monthlyPay: r.monthlyPay,
    ownerHourlyCost: r.eligible ? Math.round(wage * rules.includedMultiplier) : wage,
  };
}

// 주마다 근무시간이 다를 때: 1~4주 주간 합계의 평균으로 판단(4주 미만이면 그 기간 평균).
export function calcFourWeek({ weeklyHours, hourlyWage }, rules) {
  const wage = toWage(hourlyWage);
  const weekCap = rules.fullTimeWeeklyHours * MIN_PER_HOUR;
  const list = (Array.isArray(weeklyHours) ? weeklyHours : []).slice(0, 4);
  const count = list.length || 1;
  const sumMin = list.reduce((s, h) => s + Math.min(toMinutes(h), weekCap), 0);
  const r = weekFromMinutes(sumMin, count, wage, rules);
  return {
    avgHours: r.basisHours,
    eligible: r.eligible,
    holidayHours: r.holidayHours,
    holidayPay: r.holidayPay,
    weeklyPay: r.weeklyPay,
    monthlyPay: r.monthlyPay,
    ownerHourlyCost: r.eligible ? Math.round(wage * rules.includedMultiplier) : wage,
  };
}

// "주휴수당 포함" 시급이 최저시급 × 1.2 이상인지 확인.
export function checkIncludedWage({ receivedHourly, minWage }, rules) {
  const received = toWage(receivedHourly);
  const threshold = Math.round(toWage(minWage) * rules.includedMultiplier);
  return {
    threshold,
    ok: received >= threshold,
    diff: threshold - received,
    percent: threshold > 0 ? Math.floor((received / threshold) * 100) : 0,
    baseEquivalent: Math.round(received / rules.includedMultiplier),
  };
}

function parseDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, m, d] = s.split('-').map(Number);
  const t = Date.UTC(y, m - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) return null;
  return t;
}

// 오늘에서 claimYears년 전 같은 날(2월 29일이면 2월 28일).
function yearsBefore(t, years) {
  const d = new Date(t);
  const y = d.getUTCFullYear() - years;
  const m = d.getUTCMonth();
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return Date.UTC(y, m, Math.min(d.getUTCDate(), lastDay));
}

// 못 받은 주휴수당: 근무 기간을 시작일부터 7일씩 끊어 센 주 수 × 한 주 주휴수당.
// 주의 마지막 날이 "오늘 기준 3년 전 같은 날" 이후인 주만 청구 가능 주로 본다.
export function calcUnpaid({ start, end, today, absentWeeks, holidayPay }, rules) {
  const s = parseDate(start);
  const e = parseDate(end);
  const now = parseDate(today);
  const pay = toWage(holidayPay);
  const absent = Math.max(Math.floor(Number(absentWeeks) || 0), 0);
  let weeks = 0;
  let withinWeeks = 0;
  if (s !== null && e !== null && now !== null && e >= s) {
    weeks = Math.floor(((e - s) / DAY_MS + 1) / 7);
    const cutoff = yearsBefore(now, rules.claimYears);
    for (let k = 0; k < weeks; k++) {
      if (s + (7 * k + 6) * DAY_MS >= cutoff) withinWeeks++;
    }
  }
  const claimableWeeks = Math.max(withinWeeks - absent, 0);
  return {
    weeks,
    withinWeeks,
    expiredWeeks: weeks - withinWeeks,
    claimableWeeks,
    amount: claimableWeeks * pay,
  };
}
