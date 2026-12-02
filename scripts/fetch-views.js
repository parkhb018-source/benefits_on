// scripts/fetch-views.js
// ─────────────────────────────────────────────────────
// 정부24 목록 API(serviceList)의 「조회수」를 받아 data/policy-views.json 에 저장한다(Phase 46-B).
// build-pages.js 가 이 파일로 메뉴 페이지 정책 카드를 조회수 많은 순으로 정렬한다(화면에 숫자 표시 없음).
//
// 실행:
//   node scripts/fetch-views.js --dry-run   # 미리보기 (파일 안 씀)
//   node scripts/fetch-views.js             # data/policy-views.json 저장
//   → 그다음 node scripts/build-pages.js
// 월 1회(월간 점검 무렵) 실행하고, 결과 파일(data/policy-views.json)과 빌드가 다시 만든 메뉴 페이지만 커밋한다.
//
// 대상은 「정부24 카드」(sourceUrl 이 www.gov.kr …/dtlEx/<카드 id> 이고 그 id 가 카드 id 와 같은 카드 — 월간 점검과 같은 규칙)만.
// 정부24 목록 밖 카드는 조회수를 넣지 않는다(메뉴에서 맨 아래로 간다).
// 안전 장치: 전 페이지를 다 받지 못함 / 대상 중 찾은 비율 95% 미만 / 값 이상 1건 이상 → 쓰지 않고 종료 코드 1.
//
// 키: policy-explorer/.env 의 SUBSIDY_SERVICE_KEY.
//   ※ 키·요청 URL·fetch 예외 객체를 화면·로그·커밋에 절대 출력하지 않는다. 오류 문구에 키가 섞이면 *** 로 가린다.
// Node 내장 fetch 만 사용(외부 패키지 없음).

'use strict';

const fs = require('fs');
const path = require('path');
const { readEnvKey } = require('./fetch-conditions.js'); // 실행 가드 있음 — require 만으로는 API 호출·쓰기 없음

const ROOT = path.join(__dirname, '..');
const ENV_PATH = path.join(ROOT, 'policy-explorer', '.env');
const POLICIES_PATH = path.join(ROOT, 'data', 'policies.json');
const OUTPUT_PATH = path.join(ROOT, 'data', 'policy-views.json');
const SERVICE_LIST_ENDPOINT = 'https://api.odcloud.kr/api/gov24/v3/serviceList';
const SERVICE_LIST_PER_PAGE = 1000;
const API_DELAY_MS = 250;
const VIEWS_FIELD = '조회수';
const MIN_FOUND_RATIO = 0.95;
const RANK_SHIFT_ALERT = 20;
const NOTE = '정부24 목록 API의 누적 조회수. 메뉴 정책 카드 정렬에만 쓴다(화면 표시 없음). ' +
  '정부24 카드만 담고, 정부24 목록 밖 카드는 넣지 않는다. 갱신: node scripts/fetch-views.js (월 1회)';

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/* ── 오류를 안전한 짧은 문구로(URL·키가 든 메시지·객체를 내보내지 않는다) ── */
function safeErr(err) {
  if (!err) return '알 수 없는 오류';
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return '시간 초과';
  const msg = String(err.message || '');
  if (/^HTTP \d{3}$/.test(msg)) return msg;
  if (/^(건수 불일치|응답 형식 오류)/.test(msg)) return msg;
  const code = err && err.cause && typeof err.cause.code === 'string' && /^[A-Z0-9_]+$/.test(err.cause.code) ? err.cause.code : '';
  return '접속 오류' + (code ? ' (' + code + ')' : '');
}

function kstToday() { return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10); }

/* ── 정부24 목록 API 전체 (monthly-check.js 와 같은 방식) ── */
async function fetchServiceListPage(key, page) {
  const url = new URL(SERVICE_LIST_ENDPOINT);
  url.searchParams.set('page', String(page));
  url.searchParams.set('perPage', String(SERVICE_LIST_PER_PAGE));
  url.searchParams.set('returnType', 'JSON');
  url.searchParams.set('serviceKey', key);
  let lastErr;
  for (let i = 1; i <= 3; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      let json;
      try { json = await res.json(); } catch (_) { throw new Error('응답 형식 오류'); }
      if (!json || !Array.isArray(json.data)) throw new Error('응답 형식 오류');
      return json;
    } catch (err) {
      lastErr = err;
      console.log('  serviceList ' + page + '페이지 재시도 ' + i + '/3 (' + safeErr(err) + ')');
      await delay(400 * i);
    }
  }
  throw new Error('serviceList ' + page + '페이지 실패 (' + safeErr(lastErr) + ')');
}

async function fetchServiceList(key) {
  const first = await fetchServiceListPage(key, 1);
  const total = Number(first.totalCount);
  if (!Number.isFinite(total) || total <= 0) throw new Error('응답 형식 오류: totalCount 없음');
  const pages = Math.ceil(total / SERVICE_LIST_PER_PAGE);
  const all = first.data.slice();
  console.log('  serviceList 1/' + pages + ' (' + first.data.length + '건, 전체 ' + total + '건)');
  for (let p = 2; p <= pages; p++) {
    await delay(API_DELAY_MS);
    const j = await fetchServiceListPage(key, p);
    for (const d of j.data) all.push(d);
    console.log('  serviceList ' + p + '/' + pages + ' (' + j.data.length + '건)');
  }
  if (all.length !== total) throw new Error('건수 불일치: 받은 ' + all.length + '건 / totalCount ' + total + '건');
  const map = new Map();
  for (const d of all) if (d && d['서비스ID']) map.set(String(d['서비스ID']), d);
  return { total, pages, map, sampleKeys: all.length ? Object.keys(all[0]) : [] };
}

/* ── 순수 함수 ── */

/* 정부24 카드 = sourceUrl 이 https://www.gov.kr/portal/rcvfvrSvc/dtlEx/<ID> 이고 <ID> 가 카드 id 와 같은 카드(policies.json 순서 유지). */
function pickGov24Cards(policies) {
  return policies.filter((p) => {
    const m = String(p.sourceUrl || '').match(/^https:\/\/www\.gov\.kr\/portal\/rcvfvrSvc\/dtlEx\/([^/?#]+)$/);
    return !!m && m[1] === String(p.id);
  });
}

/* 조회수 값 → 0 이상의 정수. 숫자 문자열(쉼표 포함 가능)도 받는다. 바꿀 수 없거나 음수면 null(「값 이상」). */
function parseViews(raw) {
  let n;
  if (typeof raw === 'number') n = raw;
  else if (typeof raw === 'string' && /^\s*-?[\d,]+\s*$/.test(raw)) n = Number(raw.replace(/[,\s]/g, ''));
  else return null;
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) return null;
  return n;
}

/* 대상 카드마다 목록 응답에서 조회수를 찾는다. views 는 cards 순서(= policies.json 순서). */
function collectViews(cards, serviceMap) {
  const views = {};
  const missing = [];
  const bad = [];
  cards.forEach((p) => {
    const row = serviceMap.get(String(p.id));
    if (!row) { missing.push(p); return; }
    const n = parseViews(row[VIEWS_FIELD]);
    if (n === null) { bad.push({ id: p.id, title: p.title, raw: row[VIEWS_FIELD] }); return; }
    views[p.id] = n;
  });
  return { views, missing, bad };
}

function buildViewsFile(cards, views, fetchedAt) {
  const ordered = {};
  cards.forEach((p) => { if (Object.prototype.hasOwnProperty.call(views, p.id)) ordered[p.id] = views[p.id]; });
  return {
    meta: {
      fetchedAt,
      source: SERVICE_LIST_ENDPOINT,
      field: VIEWS_FIELD,
      note: NOTE,
      targetCount: cards.length,
      foundCount: Object.keys(ordered).length,
    },
    views: ordered,
  };
}

/* id → 순위(1부터, 조회수 많은 순, 같으면 원래 순서) */
function rankMap(views) {
  const ids = Object.keys(views);
  const idx = new Map(ids.map((id, i) => [id, i]));
  ids.sort((a, b) => (views[b] - views[a]) || (idx.get(a) - idx.get(b)));
  return new Map(ids.map((id, i) => [id, i + 1]));
}

/* 두 파일 모두에 있는 카드 중 순위가 threshold 이상 움직인 카드 수 */
function countRankShifts(oldViews, newViews, threshold) {
  const a = rankMap(oldViews);
  const b = rankMap(newViews);
  let n = 0;
  a.forEach((r, id) => { if (b.has(id) && Math.abs(b.get(id) - r) >= threshold) n++; });
  return n;
}

/* ── 실행 ── */
async function main(dryRun) {
  let key;
  try { key = readEnvKey(ENV_PATH, 'SUBSIDY_SERVICE_KEY'); } catch (_) { key = ''; }
  if (!key) {
    console.error('실패: 키 없음 — policy-explorer/.env 의 SUBSIDY_SERVICE_KEY 를 확인하세요. 아무것도 쓰지 않았습니다.');
    return 1;
  }
  const mask = (s) => String(s).split(key).join('***');
  try {
    const policies = JSON.parse(fs.readFileSync(POLICIES_PATH, 'utf8')).policies;
    const cards = pickGov24Cards(policies);
    console.log('정부24 목록 API 받는 중…');
    const list = await fetchServiceList(key);

    console.log('\n응답 1건의 필드: ' + list.sampleKeys.join(', '));
    if (!list.sampleKeys.includes(VIEWS_FIELD)) {
      console.error('\n멈춤: 응답에 「' + VIEWS_FIELD + '」 필드가 없습니다 — 아무것도 쓰지 않았습니다.');
      return 1;
    }

    const { views, missing, bad } = collectViews(cards, list.map);
    const foundCount = Object.keys(views).length;
    const ratio = cards.length ? foundCount / cards.length : 0;
    const zero = Object.keys(views).filter((id) => views[id] === 0).length;
    const byId = new Map(cards.map((p) => [p.id, p]));

    console.log('\n── 요약 ──');
    console.log('대상(정부24 카드): ' + cards.length + ' / 정부24 목록 밖 카드(제외): ' + (policies.length - cards.length));
    console.log('조회수 찾음: ' + foundCount + ' (' + (ratio * 100).toFixed(1) + '%)');
    console.log('목록에 없음: ' + missing.length);
    missing.forEach((p) => console.log('  - ' + p.id + ' ' + p.title));
    console.log('값 이상: ' + bad.length);
    bad.forEach((b) => console.log('  - ' + b.id + ' ' + b.title + ' : ' + JSON.stringify(b.raw)));
    console.log('조회수 0인 카드: ' + zero);
    console.log('상위 10개:');
    Array.from(rankMap(views).entries()).slice(0, 10).forEach(([id, r]) => {
      console.log('  ' + r + '. ' + id + ' ' + byId.get(id).title + ' — ' + views[id].toLocaleString('en-US'));
    });
    if (fs.existsSync(OUTPUT_PATH)) {
      try {
        const old = JSON.parse(fs.readFileSync(OUTPUT_PATH, 'utf8'));
        console.log('기존 파일(' + (old.meta && old.meta.fetchedAt) + ') 대비 순위 ±' + RANK_SHIFT_ALERT + '위 이상 바뀐 카드: ' +
          countRankShifts(old.views || {}, views, RANK_SHIFT_ALERT));
      } catch (e) {
        console.log('기존 파일을 읽을 수 없어 순위 비교를 건너뜀 (' + e.message + ')');
      }
    } else {
      console.log('기존 파일 없음 — 순위 비교 생략');
    }

    const problems = [];
    if (ratio < MIN_FOUND_RATIO) problems.push('찾은 비율 ' + (ratio * 100).toFixed(1) + '% < ' + MIN_FOUND_RATIO * 100 + '%');
    if (bad.length) problems.push('값 이상 ' + bad.length + '건');
    if (problems.length) {
      console.error('\n멈춤: ' + problems.join(', ') + ' — 아무것도 쓰지 않았습니다.');
      return 1;
    }

    if (dryRun) {
      console.log('\n--dry-run: 파일을 쓰지 않았습니다.');
      return 0;
    }
    const out = buildViewsFile(cards, views, kstToday());
    fs.writeFileSync(OUTPUT_PATH, JSON.stringify(out, null, 2) + '\n', 'utf8');
    console.log('\n저장: ' + path.relative(ROOT, OUTPUT_PATH) + ' (' + out.meta.foundCount + '/' + out.meta.targetCount + ', 기준일 ' + out.meta.fetchedAt + ')');
    return 0;
  } catch (err) {
    console.error('\n실패: ' + mask(err && err.message ? err.message : safeErr(err)) + ' — 아무것도 쓰지 않았습니다.');
    return 1;
  }
}

if (require.main === module) {
  const dryRun = process.argv.slice(2).includes('--dry-run');
  main(dryRun).then((code) => { process.exitCode = code; }).catch((err) => {
    console.error('실패: ' + safeErr(err));
    process.exitCode = 1;
  });
}

module.exports = { pickGov24Cards, parseViews, collectViews, buildViewsFile, rankMap, countRankShifts };
