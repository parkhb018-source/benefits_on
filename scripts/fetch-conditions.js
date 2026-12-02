// scripts/fetch-conditions.js
// ─────────────────────────────────────────────────────
// data/policies.json에 있는 서비스ID만 골라 보조금24 v3 supportConditions API를 호출하고
// data/benefit-conditions.json(엔진이 읽는 조건 데이터)으로 저장한다.
//
// 실행(일부 갱신 — 이것만 쓴다):
//   node scripts/fetch-conditions.js --ids=<서비스ID,서비스ID> --dry-run   # 미리보기(파일 안 씀)
//   node scripts/fetch-conditions.js --ids=<서비스ID,서비스ID>             # 그 id만 반영
//   → 고른 id만 정부24 현행 조건 + policies.json 신청기한으로 다시 만들어 그 자리에서 교체한다.
//     다른 id 항목과 meta 는 한 글자도 바꾸지 않는다. 정부24 자료 없음·제외 대상이면 그 id는 그대로 둔다.
// ★ 옵션 없는 전체 실행(node scripts/fetch-conditions.js)은 하지 말 것 — 조건 파일 전체를 덮어쓴다.
// 키는 policy-explorer/.env 의 SUBSIDY_SERVICE_KEY 에서 읽는다(화면에 출력하지 않는다).
// Node 표준 라이브러리만 사용(fetch는 Node 18+ 내장).

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const ENV_PATH = path.join(ROOT, 'policy-explorer', '.env');
const POLICIES_PATH = path.join(ROOT, 'data', 'policies.json');
const OUTPUT_PATH = path.join(ROOT, 'data', 'benefit-conditions.json');
const API_ENDPOINT = 'https://api.odcloud.kr/api/gov24/v3/supportConditions';
const REQUEST_DELAY_MS = 200;

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/** .env를 아주 단순하게 파싱한다(외부 dotenv 의존 없음). */
function readEnvKey(envPath, key) {
  const text = fs.readFileSync(envPath, 'utf-8');
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    if (k === key) return trimmed.slice(eq + 1).trim();
  }
  throw new Error(`${key} 를 ${envPath} 에서 찾을 수 없습니다`);
}

/** policies.json의 id가 곧 서비스ID다(정책선정 CSV 기준 스키마). */
function extractServiceIds(policies) {
  const map = new Map(); // serviceId -> policy.id
  for (const p of policies) {
    if (p.id) map.set(p.id, p.id);
  }
  return map;
}

async function fetchConditionByServiceId(serviceKey, serviceId, tries = 3) {
  const url = new URL(API_ENDPOINT);
  url.searchParams.set('page', '1');
  url.searchParams.set('perPage', '5');
  url.searchParams.set('returnType', 'JSON');
  url.searchParams.set('serviceKey', serviceKey);
  url.searchParams.set('cond[서비스ID::EQ]', serviceId);

  let lastErr;
  for (let i = 1; i <= tries; i++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const json = await res.json();
      const data = Array.isArray(json.data) ? json.data : [];
      return data[0] || null;
    } catch (err) {
      lastErr = err;
      await delay(400 * i);
    }
  }
  throw lastErr;
}

// 생애주기 코드(JA0301~JA0330) 중 농림어촌 코드 — 이것만 Y인 정책은 자가진단에서 제외한다.
const FISHERY_LIFECYCLE_CODES = ['JA0313', 'JA0314', 'JA0315', 'JA0316'];

/** record의 JA03xx 코드가 전부(하나 이상) 농림어촌 코드뿐인지 판단한다. */
function isFisheryOnlyLifecycle(record) {
  const lifeCycleKeys = Object.keys(record).filter((k) => /^JA03\d\d$/.test(k));
  const yesKeys = lifeCycleKeys.filter((k) => record[k] === 'Y');
  return yesKeys.length > 0 && yesKeys.every((k) => FISHERY_LIFECYCLE_CODES.includes(k));
}

const HOUSEHOLD_CODE_MAP = {
  JA0404: '1인가구',
  JA0411: '다자녀가구',
  JA0403: '한부모가정',
  JA0401: '다문화가족',
  JA0412: '무주택세대',
};

// employment 후보: JA0326→직장인, JA0327→취업준비중·무직·기타(같은 코드가 두 값에 대응)
const EMPLOYMENT_CODE_MAP = {
  JA0326: ['직장인'],
  JA0327: ['취업준비중', '무직·기타'],
};

const INCOME_CODE_MAP = {
  JA0201: '중위0-50',
  JA0202: '중위51-75',
  JA0203: '중위76-100',
  JA0204: '중위101-200',
  JA0205: '중위200초과',
};

// ★ 사업자 코드는 이번에 변환하지 않는다. 다음 단계(사장님 자가진단)에서 businessType 조건으로 변환할 매핑만 남겨둔다.
//   JA1101 예비창업자 / JA1102 영업중 / JA1103 폐업예정
//   JA2101 중소기업   / JA2102 중견기업 / JA2103 소상공인
//   → { type: 'businessType', op: 'in', value: [...], required: false } 형태로 변환 예정

/** supportConditions record → 엔진 조건 배열({type,op,value,required}). */
function buildConditions(record) {
  const conditions = [];

  // age — 91%가 채워져 있다. 없으면 조건 자체를 넣지 않는다.
  if (record.JA0110 !== null && record.JA0110 !== undefined && record.JA0111 !== null && record.JA0111 !== undefined) {
    conditions.push({ type: 'age', op: 'between', value: [record.JA0110, record.JA0111], required: true });
  }

  const household = Object.keys(HOUSEHOLD_CODE_MAP)
    .filter((code) => record[code] === 'Y')
    .map((code) => HOUSEHOLD_CODE_MAP[code]);
  if (household.length > 0) {
    conditions.push({ type: 'household', op: 'in', value: [...new Set(household)], required: false });
  }

  const employment = Object.keys(EMPLOYMENT_CODE_MAP)
    .filter((code) => record[code] === 'Y')
    .flatMap((code) => EMPLOYMENT_CODE_MAP[code]);
  if (employment.length > 0) {
    conditions.push({ type: 'employment', op: 'in', value: [...new Set(employment)], required: false });
  }

  const incomeLevel = Object.keys(INCOME_CODE_MAP)
    .filter((code) => record[code] === 'Y')
    .map((code) => INCOME_CODE_MAP[code]);
  if (incomeLevel.length > 0) {
    conditions.push({ type: 'incomeLevel', op: 'in', value: [...new Set(incomeLevel)], required: false });
  }

  return conditions;
}

/** 신청기한 문장에서 실제 마감일(YYYY-MM-DD)을 읽는다. 못 읽으면 null.
 *  엔진(matching-engine.js)은 period.end < 오늘을 글자로 비교하므로 end 에는 날짜나 null 만 넣어야 한다.
 *  규칙: 마지막 '~' 뒤의 첫 날짜. 연도가 없으면(M.D / M월 D일) '~' 앞의 마지막 4자리 연도를 쓴다. */
function parsePeriodEnd(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).replace(/[∼～〜]/g, '~');
  const cut = s.lastIndexOf('~');
  if (cut === -1) return null;
  const before = s.slice(0, cut);
  const after = s.slice(cut + 1);

  const FULL = [
    /(?<!\d)(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/,            // 2026-12-31
    /(?<!\d)(\d{4})(\d{2})(\d{2})(?!\d)/,                   // 20261231
    /(?<!\d)(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})(?!\d)/,     // 2026.12.31(.) / 2026. 12. 31.
    /(?<!\d)(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일/,          // 2026년 12월 31일
  ];
  const YEARLESS = [
    /(?<![\d.])(\d{1,2})\.\s*(\d{1,2})(?!\d)/,              // 12.31 / 12. 31.
    /(?<!\d)(\d{1,2})월\s*(\d{1,2})일/,                      // 12월 31일
  ];
  let best = null; // 가장 앞에 나온 날짜
  for (const re of FULL) {
    const m = after.match(re);
    if (m && (!best || m.index < best.index)) best = { index: m.index, y: m[1], mo: m[2], d: m[3] };
  }
  for (const re of YEARLESS) {
    const m = after.match(re);
    if (m && (!best || m.index < best.index)) best = { index: m.index, y: null, mo: m[1], d: m[2] };
  }
  if (!best) return null;
  if (!best.y) {
    const years = [...before.matchAll(/(?<!\d)((?:19|20)\d{2})(?:\d{4})?(?!\d)/g)];
    if (!years.length) return null;
    best.y = years[years.length - 1][1];
  }
  const y = Number(best.y);
  const mo = Number(best.mo);
  const d = Number(best.d);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null; // 없는 날짜
  return dt.toISOString().slice(0, 10);
}

/** policies.json의 deadline → 신청기간 객체. end 는 실제 마감일(YYYY-MM-DD) 또는 null. */
function buildPeriod(deadline) {
  if (!deadline) return { raw: '예산 소진시까지', start: null, end: null, always: true };
  return { raw: deadline, start: null, end: parsePeriodEnd(deadline), always: false };
}

async function main() {
  const serviceKey = readEnvKey(ENV_PATH, 'SUBSIDY_SERVICE_KEY');
  const policiesData = JSON.parse(fs.readFileSync(POLICIES_PATH, 'utf-8'));
  const policies = policiesData.policies || [];
  const serviceIdToPolicyId = extractServiceIds(policies);
  const policyById = new Map(policies.map((p) => [p.id, p]));

  console.log(`대상 서비스ID ${serviceIdToPolicyId.size}건 조회 시작`);

  const conditions = {};
  let excluded = 0;
  let notFound = 0;
  let i = 0;

  for (const [serviceId, policyId] of serviceIdToPolicyId) {
    i += 1;
    process.stdout.write(`  · [${i}/${serviceIdToPolicyId.size}] ${policyId} … `);
    let record;
    try {
      record = await fetchConditionByServiceId(serviceKey, serviceId);
    } catch (err) {
      console.log(`실패(${err.message})`);
      continue;
    }

    if (!record) {
      notFound += 1;
      console.log('API에 없음');
      await delay(REQUEST_DELAY_MS);
      continue;
    }

    if (isFisheryOnlyLifecycle(record)) {
      excluded += 1;
      console.log('제외(농림어축 생애주기뿐)');
      await delay(REQUEST_DELAY_MS);
      continue;
    }

    const builtConditions = buildConditions(record);
    // 조건이 하나도 없으면(사업자 대상 등 개인 조건 코드가 전부 비어있음) 판정 근거가 없다 —
    // "판정 불가"를 "누구나 가능"으로 잘못 읽으면 안 되므로 저장하지 않는다(자가진단 결과에서 제외).
    if (builtConditions.length === 0) {
      excluded += 1;
      console.log('제외(개인 조건 없음 — 사업자 대상 등)');
      await delay(REQUEST_DELAY_MS);
      continue;
    }

    const policy = policyById.get(policyId);
    conditions[policyId] = {
      serviceId,
      conditions: builtConditions,
      period: buildPeriod(policy && policy.deadline),
    };
    console.log('완료');
    await delay(REQUEST_DELAY_MS);
  }

  const output = {
    meta: {
      lastUpdated: new Date().toISOString().slice(0, 10),
      source: API_ENDPOINT,
    },
    conditions,
  };

  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(output, null, 2) + '\n', 'utf-8');
  console.log(
    `\n완료: ${Object.keys(conditions).length}건 저장, 제외 ${excluded}건, API 미존재 ${notFound}건 → ${path.relative(ROOT, OUTPUT_PATH)}`
  );
}

/* ── 일부 갱신(--ids) ─────────────────────────────────── */

/** 명령줄 인자 → { ids, dryRun }. 인자가 하나도 없으면 null(전체 실행). 잘못된 인자는 오류. */
function parseArgs(argv) {
  if (argv.length === 0) return null;
  let ids = null;
  let dryRun = false;
  for (const arg of argv) {
    if (arg === '--dry-run') dryRun = true;
    else if (arg === '--ids' || arg.startsWith('--ids=')) {
      ids = [...new Set(arg.slice('--ids='.length).split(',').map((s) => s.trim()).filter(Boolean))];
    } else throw new Error(`알 수 없는 인자: ${arg} (사용법: --ids=<id,id> [--dry-run])`);
  }
  if (!ids || ids.length === 0) throw new Error('--ids=<id,id> 가 비어 있습니다 (옵션 없는 전체 실행은 하지 마세요)');
  return { ids, dryRun };
}

/** 기존 파일 객체 + { id: 새 항목 } → 새 파일 객체. 기존 id는 그 자리 교체, 없던 id는 맨 뒤. meta 등 나머지는 그대로. */
function mergeConditionEntries(currentFile, newEntriesById) {
  const current = currentFile.conditions || {};
  const conditions = {};
  for (const id of Object.keys(current)) {
    conditions[id] = Object.prototype.hasOwnProperty.call(newEntriesById, id) ? newEntriesById[id] : current[id];
  }
  for (const id of Object.keys(newEntriesById)) {
    if (!Object.prototype.hasOwnProperty.call(current, id)) conditions[id] = newEntriesById[id];
  }
  return { ...currentFile, conditions };
}

/** 쓰기 전 검사: 대상 밖 id·meta·키 순서가 그대로인지. 문제 목록(빈 배열이면 통과)을 돌려준다. */
function checkOnlyTargetsChanged(before, after, targetIds) {
  const problems = [];
  const targets = new Set(targetIds);
  const topBefore = Object.keys(before);
  const topAfter = Object.keys(after);
  if (JSON.stringify(topBefore) !== JSON.stringify(topAfter)) problems.push('최상위 키가 바뀜');
  for (const k of topBefore) {
    if (k !== 'conditions' && JSON.stringify(before[k]) !== JSON.stringify(after[k])) problems.push(`${k} 가 바뀜`);
  }
  const b = before.conditions || {};
  const a = after.conditions || {};
  const keysB = Object.keys(b);
  const keysA = Object.keys(a);
  if (JSON.stringify(keysA.slice(0, keysB.length)) !== JSON.stringify(keysB)) problems.push('기존 id 순서가 바뀜');
  const added = keysA.slice(keysB.length);
  if (added.some((id) => !targets.has(id))) problems.push('대상 밖 id가 추가됨');
  if (keysA.length !== keysB.length + added.length) problems.push('항목 수가 맞지 않음');
  for (const id of keysB) {
    if (!targets.has(id) && JSON.stringify(b[id]) !== JSON.stringify(a[id])) problems.push(`대상 밖 ${id} 가 바뀜`);
  }
  return problems;
}

/** 항목 하나의 바뀌기 전 → 뒤를 사람이 읽을 줄 목록으로. 바뀐 게 없으면 빈 배열. */
function describeEntryChange(oldEntry, newEntry) {
  const show = (c) => (c ? (Array.isArray(c.value) ? c.value.join('·') : JSON.stringify(c.value)) : '(없음)');
  if (!oldEntry) {
    return ['새 항목'].concat(newEntry.conditions.map((c) => `${c.type}: ${show(c)}`), [`period.raw: "${newEntry.period.raw}"`]);
  }
  if (JSON.stringify(oldEntry) === JSON.stringify(newEntry)) return [];
  const lines = [];
  if (oldEntry.serviceId !== newEntry.serviceId) lines.push(`serviceId: ${oldEntry.serviceId} → ${newEntry.serviceId}`);
  const types = [...new Set(oldEntry.conditions.map((c) => c.type).concat(newEntry.conditions.map((c) => c.type)))];
  for (const type of types) {
    const o = oldEntry.conditions.find((c) => c.type === type);
    const n = newEntry.conditions.find((c) => c.type === type);
    if (JSON.stringify(o) === JSON.stringify(n)) continue;
    let line = `${type}: ${show(o)} → ${show(n)}`;
    if (o && n && Array.isArray(o.value) && Array.isArray(n.value) && type !== 'age') {
      const plus = n.value.filter((v) => !o.value.includes(v));
      const minus = o.value.filter((v) => !n.value.includes(v));
      line += ` (${plus.length ? '+' + plus.join('·') : ''}${plus.length && minus.length ? ' ' : ''}${minus.length ? '-' + minus.join('·') : ''})`;
    }
    if (o && n && (o.op !== n.op || o.required !== n.required)) line += ` [op ${o.op}→${n.op}, required ${o.required}→${n.required}]`;
    lines.push(line);
  }
  for (const k of ['raw', 'start', 'end', 'always']) {
    const o = oldEntry.period ? oldEntry.period[k] : undefined;
    const n = newEntry.period ? newEntry.period[k] : undefined;
    if (o !== n) lines.push(`period.${k}: ${JSON.stringify(o)} → ${JSON.stringify(n)}`);
  }
  return lines;
}

async function mainIds({ ids, dryRun }) {
  const policies = JSON.parse(fs.readFileSync(POLICIES_PATH, 'utf-8')).policies || [];
  const policyById = new Map(policies.map((p) => [p.id, p]));
  const missing = ids.filter((id) => !policyById.has(id));
  if (missing.length) throw new Error(`policies.json 에 없는 id: ${missing.join(', ')} — 아무것도 쓰지 않았습니다`);

  const text = fs.readFileSync(OUTPUT_PATH, 'utf-8');
  const before = JSON.parse(text);
  const current = before.conditions || {};
  const serviceKey = readEnvKey(ENV_PATH, 'SUBSIDY_SERVICE_KEY');

  console.log(`대상 ${ids.length}건${dryRun ? ' (미리보기 — 파일 안 씀)' : ''}`);
  const newEntries = {};
  const count = { changed: 0, same: 0, skipped: 0, failed: 0 };

  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const policy = policyById.get(id);
    const label = `[${i + 1}/${ids.length}] ${id} ${policy.title || ''}`;
    if (i > 0) await delay(REQUEST_DELAY_MS);
    let record;
    try {
      record = await fetchConditionByServiceId(serviceKey, id);
    } catch (err) {
      count.failed += 1;
      console.log(`· ${label} — 실패(${String(err.message).split(serviceKey).join('***')}), 그대로 둠`);
      continue;
    }
    let skipReason = null;
    let built = null;
    if (!record) skipReason = '정부24 자료 없음';
    else if (isFisheryOnlyLifecycle(record)) skipReason = '제외 대상(농림어축 생애주기뿐)';
    else {
      built = buildConditions(record);
      if (built.length === 0) skipReason = '개인 조건 없음(사업자 대상 등)';
    }
    if (skipReason) {
      count.skipped += 1;
      console.log(`· ${label} — 건너뜀: ${skipReason}${current[id] ? ' (기존 항목 그대로 둠)' : ''}`);
      continue;
    }
    const entry = { serviceId: id, conditions: built, period: buildPeriod(policy.deadline) };
    const lines = describeEntryChange(current[id], entry);
    if (lines.length === 0) {
      count.same += 1;
      console.log(`· ${label} — 변경 없음`);
      continue;
    }
    count.changed += 1;
    newEntries[id] = entry;
    console.log(`· ${label} — 바뀜`);
    lines.forEach((l) => console.log(`    ${l}`));
  }

  const summary = `바뀜 ${count.changed} · 변경 없음 ${count.same} · 건너뜀 ${count.skipped} · 실패 ${count.failed}`;
  if (dryRun || count.changed === 0) {
    console.log(`\n${summary}${dryRun ? ' (미리보기 — 파일 안 씀)' : ' (쓸 내용 없음)'}`);
    return count;
  }

  const after = mergeConditionEntries(before, newEntries);
  const problems = checkOnlyTargetsChanged(before, after, Object.keys(newEntries));
  if (problems.length) throw new Error(`쓰기 전 검사 실패 — 쓰지 않았습니다: ${problems.join(', ')}`);
  const eol = text.includes('\r\n') ? '\r\n' : '\n'; // 작업 복사본의 줄끝을 그대로 둔다(저장소에는 LF로 들어감)
  fs.writeFileSync(OUTPUT_PATH, (JSON.stringify(after, null, 2) + '\n').split('\n').join(eol), 'utf-8');
  console.log(`\n${summary} → ${path.relative(ROOT, OUTPUT_PATH)}`);
  return count;
}

if (require.main === module) {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error('실패:', err.message);
    process.exit(1);
  }
  const run = args ? mainIds(args).then((count) => { if (count.failed) process.exitCode = 1; }) : main();
  run.catch((err) => {
    console.error('실패:', err.message);
    process.exit(1);
  });
}

module.exports = {
  readEnvKey, fetchConditionByServiceId, buildConditions, buildPeriod, parsePeriodEnd, isFisheryOnlyLifecycle,
  parseArgs, mergeConditionEntries, checkOnlyTargetsChanged, describeEntryChange,
};
