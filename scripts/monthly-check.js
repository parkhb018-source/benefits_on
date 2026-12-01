// scripts/monthly-check.js
// ─────────────────────────────────────────────────────
// 월간 자동 점검(Phase 46). 사이트 파일은 하나도 바꾸지 않고, 결과를 마크다운 보고서 1개로 쓴다.
//   ① 정책 카드 변경 감지     — 정부24 목록 API(serviceList) ↔ data/policies.json
//   ② 자가진단 조건 변경       — supportConditions 를 fetch-conditions.js 함수로 변환 ↔ data/benefit-conditions.json (쓰기 없음)
//   ③ 정부24에서 사라진 정책   — policies.json id 중 목록 API 에 없는 것
//   ④ 그 밖의 공식 링크 생존   — 사이트 페이지·value-sources.json 의 외부 링크
//   ⑤ 오래된 값·글             — value-sources verifiedAt, 정리글 dateModified
//   ⑥ 시행일 달력             — data/effective-dates.json
//   ⑦ 정부24 새 서비스         — ①의 목록 결과에서 최근 35일 안에 등록됐고 policies.json 에 없는 서비스 (추가 후보, 보고만)
//   ①②③⑦은 「정부24 카드」(sourceUrl 이 www.gov.kr …/dtlEx/<카드 id>)만 본다. 그 밖의 카드는
//   「정부24 목록 밖 카드」로 따로 표시하고 링크만 ④에서 확인한다.
//
// 실행: node scripts/monthly-check.js --out <보고서.md> [--only=1,3,5]
//   전체 보고서는 <보고서>-full.md 로 따로 저장한다(이슈 본문 60,000자 제한 대비).
// 키: 환경변수 SUBSIDY_SERVICE_KEY → 없으면 policy-explorer/.env 의 같은 이름 줄.
//   ※ 저장소·Actions 로그·이슈가 공개이므로 요청 URL·키·fetch 예외 객체를 절대 출력하지 않는다.
//     오류는 "작업 이름·번호·상태"만 쓴다.
// Node 20 내장 fetch 만 사용(외부 패키지 없음).

'use strict';

const fs = require('fs');
const path = require('path');
const {
  readEnvKey,
  fetchConditionByServiceId,
  buildConditions,
  buildPeriod,
  isFisheryOnlyLifecycle,
} = require('./fetch-conditions.js');

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data');
const PAGES = path.join(ROOT, 'pages');
const ENV_PATH = path.join(ROOT, 'policy-explorer', '.env');
const SERVICE_LIST_ENDPOINT = 'https://api.odcloud.kr/api/gov24/v3/serviceList';
const SERVICE_LIST_PER_PAGE = 1000;
const API_DELAY_MS = 250;
const LINK_HOST_GAP_MS = 300;
const LINK_TIMEOUT_MS = 15000;
const LINK_HOST_CONCURRENCY = 8;
const BODY_LIMIT = 60000;
const LIST_LIMIT_WHEN_LONG = 50;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const SITE_HOST_RE = /(^|\.)benefitson\.org$/i;
const AD_HOST_RE = /(googlesyndication|doubleclick|googletagmanager|google-analytics|googleadservices|adfit|daumcdn)/i;
const GOV_DTL_RE = /^https?:\/\/www\.gov\.kr\/portal\/rcvfvrSvc\/dtlEx\/([^/?#]+)/i;
const GOV_SIZE_HOST_RE = /^(www\.)?gov\.kr$/i;
// ⑦ — 매월 실행 간격이 최대 31일이라 빈틈 없게 35일로 겹쳐 본다.
const NEW_SERVICE_DAYS = 35;
const NEW_SERVICE_LOCAL_LIST = 20;
// 정부24 소관기관유형 값(2026-12 확인: 중앙행정기관·공공기관·광역시도·시군구·교육청·지방출자_출연기관·지방공기업).
// 아래 지방 유형이 아니면 「중앙부처·공공기관」으로 본다.
const LOCAL_ORG_TYPES = new Set(['광역시도', '시군구', '교육청', '지방출자_출연기관', '지방공기업']);
const SIDO_PREFIXES = [
  ['서울', '서울'], ['부산', '부산'], ['대구', '대구'], ['인천', '인천'], ['광주', '광주'], ['대전', '대전'],
  ['울산', '울산'], ['세종', '세종'], ['경기', '경기'], ['강원', '강원'], ['충청북', '충북'], ['충북', '충북'],
  ['충청남', '충남'], ['충남', '충남'], ['전라북', '전북'], ['전북', '전북'], ['전라남', '전남'], ['전남', '전남'],
  ['경상북', '경북'], ['경북', '경북'], ['경상남', '경남'], ['경남', '경남'], ['제주', '제주'],
];

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/* ── 실행 통계(요청 수는 fetch 를 감싸서 센다 — 재시도 포함) ── */
const stats = { apiCalls: 0, linkRequests: 0, started: Date.now() };
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const u = typeof input === 'string' ? input : input && (input.href || input.url) || '';
  if (String(u).startsWith('https://api.odcloud.kr/')) stats.apiCalls += 1;
  else stats.linkRequests += 1;
  return realFetch(input, init);
};

/* ── 오류를 안전한 짧은 문구로(URL·키가 든 메시지·객체를 내보내지 않는다) ── */
function safeErr(err) {
  if (!err) return '알 수 없는 오류';
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return '시간 초과';
  const msg = String(err.message || '');
  if (/^HTTP \d{3}$/.test(msg)) return msg;
  if (/^(건수 불일치|응답 형식 오류|키 없음)/.test(msg)) return msg;
  const code = errCode(err);
  return '접속 오류' + (code ? ' (' + code + ')' : '');
}
function errCode(err) {
  const code = err && err.cause && typeof err.cause.code === 'string' ? err.cause.code : '';
  return /^[A-Z0-9_]+$/.test(code) ? code : '';
}
/* ④ 일시 접속 오류 — DNS·접속 끊김·시간 초과. 재시도 뒤에도 실패하면 "깨짐 의심"이 아니라 "다음 달 재확인"으로 둔다.
   UND_ERR_* 는 Node 내장 fetch(undici)가 같은 상황(연결·응답 시간 초과, 소켓 끊김)에 쓰는 코드다. */
const TRANSIENT_CODES = new Set([
  'EAI_AGAIN', 'ENOTFOUND', 'ECONNRESET', 'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET',
]);
function isTransientErr(err) {
  if (!err) return false;
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true;
  return TRANSIENT_CODES.has(errCode(err));
}

/* ── 날짜(KST 기준, 시각 무시) ── */
function kstNow() { return new Date(Date.now() + 9 * 3600 * 1000); }
function kstToday() { return kstNow().toISOString().slice(0, 10); }
function kstStamp() { return kstNow().toISOString().slice(0, 16).replace('T', ' '); }
function daysBetween(fromIso, toIso) { return Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 86400000); }
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function isValidIsoDate(s) {
  if (typeof s !== 'string' || !ISO_DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

/* ── 인자 ── */
function parseArgs(argv) {
  const args = { out: null, only: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') args.out = argv[++i];
    else if (a.startsWith('--out=')) args.out = a.slice(6);
    else if (a.startsWith('--only=')) args.only = new Set(a.slice(7).split(',').map((s) => Number(s.trim())).filter(Boolean));
    else if (a === '--only') args.only = new Set(String(argv[++i]).split(',').map((s) => Number(s.trim())).filter(Boolean));
  }
  if (!args.out) throw new Error('--out <보고서.md 경로> 가 필요합니다');
  return args;
}

/* ── 키 ── */
function loadKey() {
  const env = (process.env.SUBSIDY_SERVICE_KEY || '').trim();
  if (env) return env;
  if (fs.existsSync(ENV_PATH)) {
    try { return readEnvKey(ENV_PATH, 'SUBSIDY_SERVICE_KEY'); } catch (_) { return null; }
  }
  return null;
}

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
function cut(s, n = 80) { const t = norm(s); return t.length > n ? t.slice(0, n) + '…' : t; }
function cell(s) { return String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' '); }

/* ── effective-dates.json 형식 검사 (틀리면 종료 코드 1) ── */
function validateEffectiveDates(data) {
  const errors = [];
  if (!data || typeof data !== 'object') return ['최상위가 객체가 아님'];
  if (!data.meta || typeof data.meta.alertDays !== 'number') errors.push('meta.alertDays 가 숫자가 아님');
  if (!Array.isArray(data.items)) return errors.concat('items 가 배열이 아님');
  const seen = new Set();
  data.items.forEach((it, i) => {
    const where = 'items[' + i + ']' + (it && it.id ? ' (' + it.id + ')' : '');
    if (!it || typeof it.id !== 'string' || !it.id) { errors.push(where + ': id 없음'); return; }
    if (seen.has(it.id)) errors.push(where + ': id 중복');
    seen.add(it.id);
    if (!isValidIsoDate(it.date)) errors.push(where + ': date 가 YYYY-MM-DD 가 아님');
    if (typeof it.done !== 'boolean') errors.push(where + ': done 이 boolean 이 아님');
  });
  return errors;
}

/* ── 정부24 목록 API 전체 ── */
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
  const e = new Error('serviceList ' + page + '페이지 실패 (' + safeErr(lastErr) + ')');
  e.safe = true;
  throw e;
}

async function fetchServiceList(key) {
  const first = await fetchServiceListPage(key, 1);
  const total = Number(first.totalCount);
  const pages = Math.ceil(total / SERVICE_LIST_PER_PAGE);
  const all = first.data.slice();
  console.log('  serviceList 1/' + pages + ' (' + first.data.length + '건, 전체 ' + total + '건)');
  for (let p = 2; p <= pages; p++) {
    await delay(API_DELAY_MS);
    const j = await fetchServiceListPage(key, p);
    for (const d of j.data) all.push(d);
    console.log('  serviceList ' + p + '/' + pages + ' (' + j.data.length + '건)');
  }
  if (all.length !== total) {
    const e = new Error('건수 불일치: 받은 ' + all.length + '건 / totalCount ' + total + '건');
    e.safe = true;
    throw e;
  }
  const map = new Map();
  for (const d of all) if (d && d['서비스ID']) map.set(String(d['서비스ID']), d);
  return { total, pages, map };
}

/* ── ① 카드 변경 감지 ── */
function serviceIdInUrl(u) {
  const s = String(u || '');
  const m = s.match(/dtlEx\/([^/?#]+)/) || s.match(/[?&]svcId=([^&#]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}
function gov24Date(ts) {
  const m = String(ts || '').match(/^(\d{4})(\d{2})(\d{2})/);
  return m ? m[1] + '-' + m[2] + '-' + m[3] : '';
}

/* 정부24 카드 = sourceUrl 이 https://www.gov.kr/portal/rcvfvrSvc/dtlEx/<ID> 이고 <ID> 가 카드 id 와 같은 카드.
   ①②③⑦은 정부24 카드만 본다. 나머지는 「정부24 목록 밖 카드」(링크는 ④에서 확인). */
function isGov24Card(p) {
  const m = String(p.sourceUrl || '').match(/^https:\/\/www\.gov\.kr\/portal\/rcvfvrSvc\/dtlEx\/([^/?#]+)$/);
  return !!m && m[1] === String(p.id);
}

/* 신청기한 비교용: 숫자·공백·'-'·'.'·'~'로만 된 값은 공백·'-'·'.'을 지워 날짜 표기 차이를 없앤다
   (20260101~20261231 = 2026-01-01~2026-12-31). 글자가 섞인 값은 그대로 비교한다. */
function normDeadline(v) {
  const s = norm(v);
  return /^[\d\s.~-]+$/.test(s) ? s.replace(/[\s.-]/g, '') : s;
}

/* 비교 항목: title, deadline, sourceUrl(같은 서비스ID면 같음). summary 는 비교하지 않는다(우리 값과 정부24 목록 요약의 원문이 달라 소음만 생김). */
function check1(policies, list) {
  const A = [];        // 정부24 수정일이 늦고 비교 항목이 다름
  const lateOnly = []; // 정부24 수정일만 늦고 비교 항목은 같음
  const B = [];        // 수정일은 늦지 않은데 비교 항목이 다름
  let matched = 0;
  let urlFormatOnly = 0;
  for (const p of policies) {
    const g = list.map.get(String(p.id));
    if (!g) continue;
    matched += 1;
    const diffs = [];
    if (norm(p.title) !== norm(g['서비스명'])) diffs.push({ field: 'title', ours: p.title, theirs: g['서비스명'] });
    if (normDeadline(p.deadline) !== normDeadline(g['신청기한'])) diffs.push({ field: 'deadline', ours: p.deadline, theirs: g['신청기한'] });
    const ourUrl = norm(p.sourceUrl);
    const theirUrl = norm(g['상세조회URL']);
    if (ourUrl !== theirUrl) {
      const a = serviceIdInUrl(ourUrl);
      if (a && a === serviceIdInUrl(theirUrl)) urlFormatOnly += 1; // 같은 서비스ID를 가리키는 주소 형식 차이
      else diffs.push({ field: 'sourceUrl', ours: p.sourceUrl, theirs: g['상세조회URL'] });
    }
    const modDate = gov24Date(g['수정일시']);
    const later = !p.lastUpdated || (modDate && modDate > p.lastUpdated);
    const row = { id: p.id, title: p.title, modDate, lastUpdated: p.lastUpdated || '(없음)', diffs };
    if (later && diffs.length) A.push(row);
    else if (later) lateOnly.push(row);
    else if (diffs.length) B.push(row);
  }
  const newestFirst = (x, y) => (y.modDate || '').localeCompare(x.modDate || '') || String(x.id).localeCompare(String(y.id));
  A.sort(newestFirst);
  lateOnly.sort(newestFirst);
  return { A, lateOnly, B, matched, total: policies.length, urlFormatOnly };
}

/* ── ② 자가진단 조건 변경 ── */
function canonCond(c) {
  const v = Array.isArray(c.value) ? (c.op === 'in' ? c.value.slice().map(String).sort() : c.value.map(String)) : [String(c.value)];
  return c.type + '|' + c.op + '|' + v.join(',') + '|' + (c.required ? 'R' : 'O');
}
function describeCondDiff(ours, built) {
  const parts = [];
  const byType = (arr) => { const m = new Map(); for (const c of arr || []) m.set(c.type, c); return m; };
  const a = byType(ours.conditions);
  const b = byType(built.conditions);
  const show = (c) => Array.isArray(c.value) ? c.value.join('·') : String(c.value);
  for (const [t, c] of b) {
    if (!a.has(t)) parts.push(t + ' 추가(' + show(c) + ')');
    else if (canonCond(a.get(t)) !== canonCond(c)) parts.push(t + ' ' + show(a.get(t)) + ' → ' + show(c));
  }
  for (const [t, c] of a) if (!b.has(t)) parts.push(t + ' 없어짐(' + show(c) + ')');
  const pa = ours.period || {};
  const pb = built.period || {};
  if (JSON.stringify([pa.raw, pa.start, pa.end, !!pa.always]) !== JSON.stringify([pb.raw, pb.start, pb.end, !!pb.always])) {
    parts.push('period ' + cut(pa.raw, 30) + ' → ' + cut(pb.raw, 30));
  }
  return parts.join('; ');
}

async function check2(key, policies, condFile) {
  const ours = condFile.conditions || {};
  const changed = [];
  const oursOnly = [];
  const gov24Only = [];
  const failed = [];
  let i = 0;
  for (const p of policies) {
    i += 1;
    if (i % 50 === 0) console.log('  supportConditions ' + i + '/' + policies.length);
    let record;
    try {
      record = await fetchConditionByServiceId(key, String(p.id));
    } catch (err) {
      failed.push(p.id + ' (' + safeErr(err) + ')');
      await delay(API_DELAY_MS);
      continue;
    }
    await delay(API_DELAY_MS);
    let built = null;
    let reason = '';
    if (!record) reason = '정부24 조건 자료 없음';
    else if (isFisheryOnlyLifecycle(record)) reason = '농림어업 생애주기뿐(제외 규칙)';
    else {
      const conds = buildConditions(record);
      if (conds.length === 0) reason = '개인 조건 없음(제외 규칙)';
      else built = { conditions: conds, period: buildPeriod(p.deadline) };
    }
    const mine = ours[p.id];
    if (mine && built) {
      const sameConds = JSON.stringify((mine.conditions || []).map(canonCond).sort()) ===
        JSON.stringify(built.conditions.map(canonCond).sort());
      const d = describeCondDiff(mine, built);
      if (!sameConds || d) changed.push({ id: p.id, title: p.title, what: d || '조건 내용 다름' });
    } else if (mine && !built) {
      oursOnly.push({ id: p.id, title: p.title, what: reason });
    } else if (!mine && built) {
      gov24Only.push({ id: p.id, title: p.title, what: built.conditions.map((c) => c.type).join('·') });
    }
  }
  if (failed.length === policies.length) {
    const e = new Error('supportConditions 전부 실패 (' + failed[0].replace(/^\S+ /, '') + ')');
    e.safe = true;
    throw e;
  }
  return { changed, oursOnly, gov24Only, failed };
}

/* ── ④ 링크 생존 ── */
function listSitePages() {
  const files = [];
  for (const f of ['index.html', '404.html']) if (fs.existsSync(path.join(ROOT, f))) files.push(f);
  const notes = readJson(path.join(DATA, 'policy-notes.json'));
  for (const f of fs.readdirSync(PAGES)) {
    if (!f.endsWith('.html')) continue;
    const m = f.match(/^policy-(.+)\.html$/);
    if (m && !Object.prototype.hasOwnProperty.call(notes, m[1])) continue; // C등급 복사 페이지 제외 (build-pages.js isGradeAId 와 같은 기준)
    files.push('pages/' + f);
  }
  const toolsDir = path.join(PAGES, 'tools');
  if (fs.existsSync(toolsDir)) {
    for (const d of fs.readdirSync(toolsDir)) {
      const idx = path.join(toolsDir, d, 'index.html');
      if (fs.existsSync(idx)) files.push('pages/tools/' + d + '/index.html');
    }
  }
  return files;
}

function collectLinks(gov24Ids, offListCards, valueSources) {
  const links = new Map(); // url -> Set(where)
  let excludedCards = 0;
  const add = (url, where) => {
    if (!links.has(url)) links.set(url, new Set());
    links.get(url).add(where);
  };
  const pages = listSitePages();
  const anchorRe = /<a\b[^>]*?\bhref\s*=\s*(["'])(https?:\/\/[^"']+)\1/gi;
  for (const rel of pages) {
    const html = fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    let m;
    while ((m = anchorRe.exec(html))) {
      const url = m[2].replace(/&amp;/g, '&').trim();
      let host;
      try { host = new URL(url).host; } catch (_) { continue; }
      if (SITE_HOST_RE.test(host) || AD_HOST_RE.test(host) || /YOUR-DOMAIN/i.test(host)) continue;
      const dm = url.match(GOV_DTL_RE);
      if (dm && gov24Ids.has(dm[1])) { excludedCards += 1; continue; } // 정부24 카드 링크 — ③에서 확인
      add(url, rel);
    }
  }
  // 정부24 목록 밖 카드의 공식 링크: 메뉴 카드의 「공식 사이트 ↗」로 이미 모였는지 세고, policies.json 출처로도 꼭 넣는다.
  let offListOnPages = 0;
  for (const p of offListCards) {
    const url = norm(p.sourceUrl);
    if (!/^https?:\/\//.test(url)) continue;
    if (links.has(url)) offListOnPages += 1;
    add(url, 'policies.json (' + p.id + ')');
  }
  for (const [gk, g] of Object.entries(valueSources.groups || {})) {
    if (g && g.sourceUrl) add(g.sourceUrl, 'value-sources.json (' + gk + ')');
  }
  return { links, pageCount: pages.length, excludedCards, offListOnPages };
}

function normUrlForCompare(u) {
  try {
    const x = new URL(u);
    return x.host.toLowerCase().replace(/^www\./, '') + x.pathname.replace(/\/+$/, '') + x.search;
  } catch (_) { return u; }
}

async function getOnce(url, wantSize) {
  const res = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(LINK_TIMEOUT_MS),
    headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'Accept-Language': 'ko-KR,ko;q=0.9' },
  });
  let size = null;
  if (wantSize && res.ok) size = (await res.arrayBuffer()).byteLength;
  else if (res.body) { try { await res.body.cancel(); } catch (_) { /* 무시 */ } }
  return { status: res.status, ok: res.ok, finalUrl: res.url, redirected: res.redirected, size };
}

async function checkOneLink(url, govCal) {
  let host = '';
  try { host = new URL(url).host; } catch (_) { /* 위에서 걸러짐 */ }
  const sizeHost = GOV_SIZE_HOST_RE.test(host);
  let r = null;
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      r = await getOnce(url, sizeHost);
      lastErr = null;
      if (r.ok) break;
    } catch (err) {
      r = null;
      lastErr = err;
    }
    if (attempt === 0) await delay(LINK_HOST_GAP_MS);
  }
  if (!r) return { state: isTransientErr(lastErr) ? 'transient' : 'broken', detail: safeErr(lastErr) };
  if (!r.ok) return { state: 'broken', detail: 'HTTP ' + r.status };
  if (sizeHost && govCal.ok && r.size != null && r.size < govCal.threshold) {
    return { state: 'broken', detail: 'gov.kr 빈 페이지 의심 (' + r.size.toLocaleString('en-US') + 'B)' };
  }
  if (r.redirected && normUrlForCompare(r.finalUrl) !== normUrlForCompare(url)) {
    return { state: 'moved', detail: r.finalUrl };
  }
  return { state: 'ok', detail: 'HTTP ' + r.status };
}

async function calibrateGovKr(policies) {
  const good = policies.find((p) => GOV_DTL_RE.test(p.sourceUrl || ''));
  const out = { ok: false, normalSize: null, missingSize: null, threshold: null, normalId: good ? good.id : null };
  if (!good) return out;
  try {
    const a = await getOnce(good.sourceUrl.match(GOV_DTL_RE)[0], true);
    await delay(LINK_HOST_GAP_MS);
    const b = await getOnce('https://www.gov.kr/portal/rcvfvrSvc/dtlEx/000000000000', true);
    out.normalSize = a.size;
    out.missingSize = b.size;
    if (a.ok && b.ok && a.size && b.size) {
      out.threshold = b.size * 3;
      out.ok = a.size > out.threshold * 2; // 두 크기가 충분히 떨어져 있을 때만 크기 판정을 쓴다
    }
  } catch (err) {
    out.error = safeErr(err);
  }
  return out;
}

async function check4(gov24Cards, offListCards, valueSources) {
  const gov24Ids = new Set(gov24Cards.map((p) => String(p.id)));
  const { links, pageCount, excludedCards, offListOnPages } = collectLinks(gov24Ids, offListCards, valueSources);
  const govCal = await calibrateGovKr(gov24Cards);
  const byHost = new Map();
  for (const url of links.keys()) {
    let host = '';
    try { host = new URL(url).host.toLowerCase(); } catch (_) { continue; }
    if (!byHost.has(host)) byHost.set(host, []);
    byHost.get(host).push(url);
  }
  const results = new Map();
  const hosts = [...byHost.keys()];
  let done = 0;
  async function worker() {
    while (hosts.length) {
      const h = hosts.shift();
      for (const url of byHost.get(h)) {
        results.set(url, await checkOneLink(url, govCal));
        done += 1;
        if (done % 50 === 0) console.log('  링크 ' + done + '/' + links.size);
        await delay(LINK_HOST_GAP_MS);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(LINK_HOST_CONCURRENCY, hosts.length) }, worker));
  const broken = [];
  const transient = [];
  const moved = [];
  for (const [url, r] of results) {
    const where = [...links.get(url)];
    const row = { url, detail: r.detail, where };
    if (r.state === 'broken') broken.push(row);
    else if (r.state === 'transient') transient.push(row);
    else if (r.state === 'moved') moved.push(row);
  }
  const byUrl = (a, b) => a.url.localeCompare(b.url);
  broken.sort(byUrl);
  transient.sort(byUrl);
  moved.sort(byUrl);
  const offListResults = offListCards.map((p) => ({ id: p.id, url: norm(p.sourceUrl), result: results.get(norm(p.sourceUrl)) || null }));
  return {
    checked: results.size, broken, transient, moved, govCal, pageCount, excludedCards, hostCount: byHost.size,
    offListOnPages, offListCount: offListCards.length, offListResults,
  };
}

/* ── ⑤ 오래된 값·글 ── */
/* 날짜 없음(null)이 가장 오래된 것으로 맨 앞, 그다음 날짜 오름차순 */
function cmpNullFirst(a, b) {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return a.localeCompare(b);
}
function check5(valueSources, today) {
  const staleDays = (valueSources.meta && valueSources.meta.staleDays) || 180;
  const values = [];
  for (const [k, g] of Object.entries(valueSources.groups || {})) {
    if (!g) continue;
    if (!g.verifiedAt) values.push({ key: k, label: g.label || '', verifiedAt: null, age: null });
    else {
      const age = daysBetween(g.verifiedAt, today);
      if (age > staleDays) values.push({ key: k, label: g.label || '', verifiedAt: g.verifiedAt, age });
    }
  }
  values.sort((a, b) => cmpNullFirst(a.verifiedAt, b.verifiedAt) || a.key.localeCompare(b.key));
  const articles = [];
  for (const f of fs.readdirSync(PAGES)) {
    if (!/^article-.+\.html$/.test(f)) continue;
    const html = fs.readFileSync(path.join(PAGES, f), 'utf8');
    const dm = html.match(/"dateModified"\s*:\s*"(\d{4}-\d{2}-\d{2})/); // build-pages.js readArticleMeta 와 같은 방법
    const h1 = html.match(/<h1 class="article-h1">([\s\S]*?)<\/h1>/);
    const title = h1 ? h1[1].replace(/<br\s*\/?>/g, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : '';
    const slug = f.replace(/\.html$/, '');
    if (!dm) { articles.push({ slug, title, dateModified: null, age: null }); continue; }
    const age = daysBetween(dm[1], today);
    if (age > staleDays) articles.push({ slug, title, dateModified: dm[1], age });
  }
  articles.sort((a, b) => cmpNullFirst(a.dateModified, b.dateModified) || a.slug.localeCompare(b.slug));
  return { staleDays, values, articles };
}

/* ── ⑥ 시행일 달력 ── */
function check6(ed, today) {
  const alertDays = ed.meta.alertDays;
  const soon = [];
  const past = [];
  for (const it of ed.items) {
    if (it.done) continue;
    const left = daysBetween(today, it.date);
    const row = { ...it, left };
    if (left < 0) past.push(row);
    else if (left <= alertDays) soon.push(row);
  }
  const byDate = (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id);
  soon.sort(byDate);
  past.sort(byDate);
  return { alertDays, soon, past };
}

/* ── ⑦ 정부24 새 서비스 (①의 목록 재사용, API 추가 호출 없음) ── */
function parseGovDate(v) {
  const s = String(v == null ? '' : v).trim();
  const m = s.match(/^(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?$/) || s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return null;
  const date = m[1] + '-' + m[2] + '-' + m[3];
  if (!isValidIsoDate(date)) return null;
  return { date, text: date + (m[4] ? ' ' + m[4] + ':' + (m[5] || '00') : '') , sortKey: m.slice(1, 7).map((x) => x || '00').join('') };
}
function sidoOf(orgName) {
  // 기관명에서 가장 앞에 나오는 시도 이름으로 정한다 ("재단법인강원인재원" → 강원, "경기도 광주시" → 경기).
  const s = norm(orgName);
  let best = null;
  for (const [p, name] of SIDO_PREFIXES) {
    const i = s.indexOf(p);
    if (i !== -1 && (!best || i < best.i)) best = { i, name };
  }
  return best ? best.name : '기타';
}
/* 상세조회URL 은 길어서 80자로 자르면 열 수 없으므로, 보이는 글자만 짧게 하고 주소 전체는 링크로 남긴다. */
function urlCell(u) {
  const s = norm(u);
  if (!/^https?:\/\//.test(s)) return cell(cut(s));
  let host = '';
  try { host = new URL(s).host; } catch (_) { return cell(cut(s)); }
  return '[' + host + ' 열기](' + s.replace(/\)/g, '%29').replace(/\|/g, '%7C') + ')';
}

function check7(list, policyIds, today) {
  const central = [];
  const local = [];
  let parseFailed = 0;
  for (const [id, g] of list.map) {
    if (policyIds.has(id)) continue;
    const d = parseGovDate(g['등록일시']);
    if (!d) { parseFailed += 1; continue; }
    if (daysBetween(d.date, today) > NEW_SERVICE_DAYS) continue;
    const row = {
      id, name: g['서비스명'] || '', org: g['소관기관명'] || '', orgType: g['소관기관유형'] || '',
      reg: d.text, sortKey: d.sortKey, field: g['서비스분야'] || '', url: g['상세조회URL'] || '',
    };
    if (LOCAL_ORG_TYPES.has(row.orgType)) local.push(row);
    else central.push(row);
  }
  const newest = (a, b) => b.sortKey.localeCompare(a.sortKey) || a.id.localeCompare(b.id);
  central.sort(newest);
  local.sort(newest);
  const bySido = new Map();
  for (const r of local) { const s = sidoOf(r.org); bySido.set(s, (bySido.get(s) || 0) + 1); }
  const sidoCounts = [...bySido.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return { days: NEW_SERVICE_DAYS, central, local, sidoCounts, parseFailed };
}

/* ── 보고서 ── */
function limitList(arr, limit) { return arr.length > limit ? arr.slice(0, limit) : arr; }
function moreLine(arr, limit) { return arr.length > limit ? '\n_… 외 ' + (arr.length - limit) + '건 (전체는 실행 기록의 첨부 파일 참고)_\n' : ''; }
function whereText(where) { return where.length > 5 ? where.slice(0, 5).join(', ') + ' 외 ' + (where.length - 5) + '곳' : where.join(', '); }

function render(ctx, limit, isFull) {
  const { R, today, location, args, elapsedSec } = ctx;
  const L = [];
  const ym = today.slice(0, 7);
  L.push('# 월간 점검 ' + ym + ' (실행: ' + ctx.stamp + ' KST, 실행 위치: ' + location + ')');
  L.push('');
  if (args.only) L.push('> 일부 점검만 실행: ' + [...args.only].sort().join(', ') + '\n');
  L.push('## 요약');
  L.push('');
  L.push('| 점검 | 결과 |');
  L.push('|---|---|');
  const line = (n, name, fn) => {
    const r = R[n];
    const text = !r ? '실행 안 함' : r.error ? '실패: ' + r.error : fn(r.data);
    L.push('| ' + name + ' | ' + cell(text) + ' |');
  };
  line(1, '① 정책 카드 변경', (d) => 'A ' + d.A.length + '건 · 수정일만 늦음 ' + d.lateOnly.length + '건 · B ' + d.B.length + '건 (정부24 카드 ' + d.total + '개 중 매칭 ' + d.matched + ')');
  line(2, '② 자가진단 조건', (d) => '바뀐 것 ' + d.changed.length + '건 · 우리 파일에만 ' + d.oursOnly.length + '건 · 정부24에만 ' + d.gov24Only.length + '건' + (d.failed.length ? ' · 조회 실패 ' + d.failed.length + '건' : ''));
  line(3, '③ 정부24에서 사라진 정책', (d) => d.length + '건');
  line(4, '④ 공식 링크 생존', (d) => '확인 ' + d.checked + '개 · 깨짐 의심 ' + d.broken.length + '건 · 일시 접속 오류 ' + d.transient.length + '건 · 주소 바뀜 ' + d.moved.length + '건');
  line(5, '⑤ 오래된 값·글', (d) => '값 그룹 ' + d.values.length + '건 · 정리글 ' + d.articles.length + '건 (' + d.staleDays + '일 기준)');
  line(6, '⑥ 시행일 달력', (d) => '다가옴 ' + d.soon.length + '건 · 지남 ' + d.past.length + '건');
  line(7, '⑦ 정부24 새 서비스', (d) => '새 서비스 ' + (d.central.length + d.local.length) + '건 (중앙 ' + d.central.length + ' / 지자체 ' + d.local.length + '), 날짜 파싱 실패 ' + d.parseFailed);
  L.push('');

  /* 🔴 조치 필요 */
  L.push('## 🔴 조치 필요');
  L.push('');
  let any = false;
  if (R[3] && !R[3].error && R[3].data.length) {
    any = true;
    L.push('### ③ 정부24 목록에 없는 정책 (카드 링크가 죽었을 수 있음) — ' + R[3].data.length + '건');
    L.push('');
    L.push('| 정책 id | 제목 | 카드 링크 |');
    L.push('|---|---|---|');
    for (const p of limitList(R[3].data, limit)) L.push('| ' + cell(p.id) + ' | ' + cell(cut(p.title)) + ' | ' + cell(p.sourceUrl || '') + ' |');
    L.push(moreLine(R[3].data, limit));
  }
  if (R[4] && !R[4].error && R[4].data.broken.length) {
    any = true;
    const b = R[4].data.broken;
    L.push('### ④ 깨짐 의심 링크 — ' + b.length + '건 (확정 아님, 직접 열어 확인)');
    L.push('');
    L.push('| 링크 | 상태 | 있는 곳 |');
    L.push('|---|---|---|');
    for (const r of limitList(b, limit)) L.push('| ' + cell(r.url) + ' | ' + cell(r.detail) + ' | ' + cell(whereText(r.where)) + ' |');
    L.push(moreLine(b, limit));
  }
  if (R[6] && !R[6].error && R[6].data.past.length) {
    any = true;
    const p = R[6].data.past;
    L.push('### ⑥ 날짜가 지났는데 done=false — ' + p.length + '건');
    L.push('');
    L.push('| 날짜 | 지난 날 | 항목 | 확인할 것 |');
    L.push('|---|---|---|---|');
    for (const it of limitList(p, limit)) L.push('| ' + it.date + ' | ' + (-it.left) + '일 | ' + cell(it.title) + ' (`' + it.id + '`) | ' + cell(it.check || '') + ' |');
    L.push(moreLine(p, limit));
  }
  if (!any) L.push('없음');
  L.push('');

  /* 🟡 확인 필요 */
  L.push('## 🟡 확인 필요');
  L.push('');
  any = false;
  if (R[1] && !R[1].error && R[1].data.A.length) {
    any = true;
    const A = R[1].data.A;
    L.push('### ① A. 정부24가 우리 기준일 뒤에 고쳤고 제목·신청기한·링크가 다른 정책 — ' + A.length + '건');
    L.push('');
    L.push('| 정책 id | 제목 | 정부24 수정일 | 우리 기준일 | 달라진 항목 (지금 → 정부24) |');
    L.push('|---|---|---|---|---|');
    for (const r of limitList(A, limit)) {
      const d = r.diffs.map((x) => '**' + x.field + '**: ' + cut(x.ours) + ' → ' + cut(x.theirs)).join('<br>');
      L.push('| ' + cell(r.id) + ' | ' + cell(cut(r.title, 40)) + ' | ' + r.modDate + ' | ' + r.lastUpdated + ' | ' + cell(d) + ' |');
    }
    L.push(moreLine(A, limit));
  }
  if (R[2] && !R[2].error && R[2].data.changed.length) {
    any = true;
    const c = R[2].data.changed;
    L.push('### ② 자가진단 조건이 바뀐 정책 — ' + c.length + '건 (benefit-conditions.json 은 고치지 않음)');
    L.push('');
    L.push('| 정책 id | 제목 | 무엇이 달라졌나 (지금 → 정부24) |');
    L.push('|---|---|---|');
    for (const r of limitList(c, limit)) L.push('| ' + cell(r.id) + ' | ' + cell(cut(r.title, 40)) + ' | ' + cell(cut(r.what, 160)) + ' |');
    L.push(moreLine(c, limit));
  }
  if (R[6] && !R[6].error && R[6].data.soon.length) {
    any = true;
    const s = R[6].data.soon;
    L.push('### ⑥ ' + R[6].data.alertDays + '일 안에 다가온 날짜 — ' + s.length + '건');
    L.push('');
    L.push('| 날짜 | 남은 날 | 항목 | 확인할 것 |');
    L.push('|---|---|---|---|');
    for (const it of limitList(s, limit)) L.push('| ' + it.date + ' | ' + (it.left === 0 ? '오늘' : it.left + '일') + ' | ' + cell(it.title) + ' (`' + it.id + '`) | ' + cell(it.check || '') + ' |');
    L.push(moreLine(s, limit));
  }
  if (!any) L.push('없음');
  L.push('');

  /* ⚪ 참고 */
  L.push('## ⚪ 참고');
  L.push('');
  any = false;
  if (R[1] && !R[1].error && R[1].data.B.length) {
    any = true;
    const B = R[1].data.B;
    L.push('### ① B. 정부24 수정일은 그대로인데 값이 다른 정책 — ' + B.length + '건 (손으로 고쳤을 수 있음)');
    L.push('');
    L.push('| 정책 id | 제목 | 달라진 항목 (지금 → 정부24) |');
    L.push('|---|---|---|');
    for (const r of limitList(B, limit)) {
      const d = r.diffs.map((x) => '**' + x.field + '**: ' + cut(x.ours) + ' → ' + cut(x.theirs)).join('<br>');
      L.push('| ' + cell(r.id) + ' | ' + cell(cut(r.title, 40)) + ' | ' + cell(d) + ' |');
    }
    L.push(moreLine(B, limit));
  }
  if (R[1] && !R[1].error && R[1].data.lateOnly.length) {
    any = true;
    const lo = R[1].data.lateOnly;
    if (!isFull) {
      L.push('- ① 정부24 수정일만 늦고 제목·신청기한·링크는 같은 정책: ' + lo.length + '건 (목록은 전체 보고서 파일 report-full.md 에만)');
      L.push('');
    } else {
      L.push('### ① 정부24 수정일만 늦고 제목·신청기한·링크는 같은 정책 — ' + lo.length + '건');
      L.push('');
      L.push('| 정책 id | 제목 | 정부24 수정일 | 우리 기준일 |');
      L.push('|---|---|---|---|');
      for (const r of lo) L.push('| ' + cell(r.id) + ' | ' + cell(cut(r.title, 40)) + ' | ' + r.modDate + ' | ' + r.lastUpdated + ' |');
      L.push('');
    }
  }
  if (R[1] && !R[1].error && R[1].data.urlFormatOnly) {
    any = true;
    L.push('- ① sourceUrl: ' + R[1].data.urlFormatOnly + '건은 정부24 상세조회URL과 주소 형식만 다르고 같은 서비스ID를 가리켜 "같음"으로 봤습니다.');
    L.push('');
  }
  if (R[2] && !R[2].error) {
    const d = R[2].data;
    if (d.oursOnly.length) {
      any = true;
      L.push('### ② 우리 파일에만 있는 조건 — ' + d.oursOnly.length + '건');
      L.push('');
      L.push('| 정책 id | 제목 | 정부24 쪽 상태 |');
      L.push('|---|---|---|');
      for (const r of limitList(d.oursOnly, limit)) L.push('| ' + cell(r.id) + ' | ' + cell(cut(r.title, 40)) + ' | ' + cell(r.what) + ' |');
      L.push(moreLine(d.oursOnly, limit));
    }
    if (d.gov24Only.length) {
      any = true;
      L.push('### ② 정부24에만 생긴 조건 — ' + d.gov24Only.length + '건');
      L.push('');
      L.push('| 정책 id | 제목 | 조건 종류 |');
      L.push('|---|---|---|');
      for (const r of limitList(d.gov24Only, limit)) L.push('| ' + cell(r.id) + ' | ' + cell(cut(r.title, 40)) + ' | ' + cell(r.what) + ' |');
      L.push(moreLine(d.gov24Only, limit));
    }
  }
  if (R[4] && !R[4].error && R[4].data.moved.length) {
    any = true;
    const m = R[4].data.moved;
    L.push('### ④ 다른 주소로 넘어가는 링크 — ' + m.length + '건');
    L.push('');
    L.push('| 링크 | 넘어간 주소 | 있는 곳 |');
    L.push('|---|---|---|');
    for (const r of limitList(m, limit)) L.push('| ' + cell(r.url) + ' | ' + cell(r.detail) + ' | ' + cell(whereText(r.where)) + ' |');
    L.push(moreLine(m, limit));
  }
  if (R[4] && !R[4].error && R[4].data.transient.length) {
    any = true;
    const t = R[4].data.transient;
    L.push('### ④ 일시 접속 오류 — ' + t.length + '건 (DNS·접속 끊김·시간 초과, 다음 달 재확인)');
    L.push('');
    L.push('| 링크 | 상태 | 있는 곳 |');
    L.push('|---|---|---|');
    for (const r of limitList(t, limit)) L.push('| ' + cell(r.url) + ' | ' + cell(r.detail) + ' | ' + cell(whereText(r.where)) + ' |');
    L.push(moreLine(t, limit));
  }
  if (R[5] && !R[5].error) {
    const d = R[5].data;
    if (d.values.length) {
      any = true;
      L.push('### ⑤ 확인일이 없거나 ' + d.staleDays + '일 넘은 값 그룹 — ' + d.values.length + '건 (오래된 순)');
      L.push('');
      L.push('| 그룹 키 | 이름 | verifiedAt |');
      L.push('|---|---|---|');
      for (const r of limitList(d.values, limit)) L.push('| `' + r.key + '` | ' + cell(r.label) + ' | ' + (r.verifiedAt ? r.verifiedAt + ' (' + r.age + '일)' : '없음') + ' |');
      L.push(moreLine(d.values, limit));
    }
    if (d.articles.length) {
      any = true;
      L.push('### ⑤ ' + d.staleDays + '일 넘게 고치지 않은 정리글 — ' + d.articles.length + '건 (오래된 순)');
      L.push('');
      L.push('| 정리글 | 제목 | dateModified |');
      L.push('|---|---|---|');
      for (const r of limitList(d.articles, limit)) L.push('| ' + r.slug + ' | ' + cell(cut(r.title, 50)) + ' | ' + (r.dateModified ? r.dateModified + ' (' + r.age + '일)' : '못 찾음') + ' |');
      L.push(moreLine(d.articles, limit));
    }
  }
  if (R.offList && R.offList.length) {
    any = true;
    const ol = R.offList;
    const linkRes = new Map(((R[4] && !R[4].error && R[4].data.offListResults) || []).map((x) => [x.id, x.result]));
    L.push('### 정부24 목록 밖 카드 — ' + ol.length + '건 (①②③⑦ 대상 아님, 링크는 ④에서 확인)');
    L.push('');
    L.push('| 정책 id | 제목 | sourceUrl | ④ 결과 | benefit-conditions | 비고 |');
    L.push('|---|---|---|---|---|---|');
    for (const r of limitList(ol, limit)) {
      const lr = linkRes.get(r.id);
      const lrText = !R[4] ? '실행 안 함' : R[4].error ? '실패' : !lr ? '확인 안 됨' :
        lr.state === 'ok' ? '정상 (' + lr.detail + ')' : lr.state === 'moved' ? '주소 바뀜' : lr.state === 'transient' ? '일시 접속 오류' : '깨짐 의심 (' + lr.detail + ')';
      L.push('| ' + cell(r.id) + ' | ' + cell(cut(r.title, 40)) + ' | ' + cell(r.sourceUrl) + ' | ' + cell(lrText) + ' | ' +
        (r.hasConditions ? '있음' : '없음') + ' | ' + (r.hasConditions ? '자가진단 조건을 정부24에서 갱신할 수 없음' : '') + ' |');
    }
    L.push(moreLine(ol, limit));
  }
  if (R[7] && !R[7].error) {
    const d = R[7].data;
    any = true;
    L.push('### ⑦ 정부24 새 서비스 — 최근 ' + d.days + '일 안에 등록, 우리 카드에 없음 (추가 후보, 정책 파일에는 넣지 않음)');
    L.push('');
    L.push('#### 중앙부처·공공기관 — ' + d.central.length + '건 (최신순)');
    L.push('');
    if (d.central.length) {
      L.push('| 서비스ID | 서비스명 | 소관기관명 | 등록일시 | 서비스분야 | 상세조회URL |');
      L.push('|---|---|---|---|---|---|');
      for (const r of limitList(d.central, limit)) {
        L.push('| ' + cell(r.id) + ' | ' + cell(cut(r.name)) + ' | ' + cell(cut(r.org)) + ' | ' + r.reg + ' | ' + cell(cut(r.field)) + ' | ' + urlCell(r.url) + ' |');
      }
      L.push(moreLine(d.central, limit));
    } else L.push('없음\n');
    L.push('#### 지자체 — ' + d.local.length + '건');
    L.push('');
    if (d.local.length) {
      L.push('| 시도 | 건수 |');
      L.push('|---|---|');
      for (const [s, n] of d.sidoCounts) L.push('| ' + s + ' | ' + n + ' |');
      L.push('');
      const n = Math.min(NEW_SERVICE_LOCAL_LIST, limit);
      L.push('최신 ' + Math.min(n, d.local.length) + '건:');
      L.push('');
      L.push('| 서비스ID | 서비스명 | 소관기관명 | 등록일시 | 서비스분야 | 상세조회URL |');
      L.push('|---|---|---|---|---|---|');
      for (const r of d.local.slice(0, n)) {
        L.push('| ' + cell(r.id) + ' | ' + cell(cut(r.name)) + ' | ' + cell(cut(r.org)) + ' | ' + r.reg + ' | ' + cell(cut(r.field)) + ' | ' + urlCell(r.url) + ' |');
      }
      L.push('');
    } else L.push('없음\n');
  }
  if (!any) L.push('없음');
  L.push('');

  /* 실행 정보 */
  L.push('## 실행 정보');
  L.push('');
  L.push('- 정부24 API 호출: ' + stats.apiCalls + '회 (재시도 포함' + (R.listInfo ? ', 목록 ' + R.listInfo.pages + '페이지 × ' + SERVICE_LIST_PER_PAGE + '건, 목록 전체 ' + R.listInfo.total + '건' : '') + ')');
  if (R[2] && !R[2].error && R[2].data.failed.length) L.push('- ② 조회 실패: ' + R[2].data.failed.join(', '));
  if (R[4] && !R[4].error) {
    const d = R[4].data;
    L.push('- 링크 확인: ' + d.checked + '개 (페이지 ' + d.pageCount + '개 + value-sources, host ' + d.hostCount + '곳, 요청 ' + stats.linkRequests + '회, 정부24 카드 링크 ' + d.excludedCards + '곳은 ③에서 확인, 정부24 목록 밖 카드 링크 ' + d.offListCount + '개 포함 — 그중 ' + d.offListOnPages + '개는 사이트 페이지에서도 수집됨)');
    const c = d.govCal;
    L.push('- gov.kr 크기 판정: 정상 페이지(' + (c.normalId || '-') + ') ' + (c.normalSize != null ? c.normalSize.toLocaleString('en-US') + 'B' : '못 받음') +
      ', 없는 ID ' + (c.missingSize != null ? c.missingSize.toLocaleString('en-US') + 'B' : '못 받음') +
      (c.ok ? ' → 기준 ' + c.threshold.toLocaleString('en-US') + 'B 미만이면 깨짐 의심' : ' → 크기 판정 못 함(상태 코드로만 판정)' + (c.error ? ' (' + c.error + ')' : '')));
  }
  L.push('- 걸린 시간: ' + elapsedSec + '초');
  if (ctx.truncated) L.push('- 본문이 ' + BODY_LIMIT.toLocaleString('en-US') + '자를 넘어 목록마다 앞 ' + LIST_LIMIT_WHEN_LONG + '건만 실었습니다. 전체는 실행 기록의 첨부 파일 참고.');
  L.push('');
  return L.join('\n');
}

/* ── 실행 ── */
async function run() {
  const args = parseArgs(process.argv.slice(2));
  const want = (n) => !args.only || args.only.has(n);
  const today = kstToday();
  const stamp = kstStamp();
  const location = process.env.GITHUB_ACTIONS === 'true' ? 'GitHub Actions' : '로컬';
  const key = loadKey();
  const policies = readJson(path.join(DATA, 'policies.json')).policies || [];
  const gov24Cards = policies.filter(isGov24Card);
  const offListCards = policies.filter((p) => !isGov24Card(p));
  const R = {};
  let exitCode = 0;
  const condIds = (() => { try { return readJson(path.join(DATA, 'benefit-conditions.json')).conditions || {}; } catch (_) { return {}; } })();
  R.offList = offListCards.map((p) => ({
    id: p.id, title: p.title, sourceUrl: p.sourceUrl || '',
    hasConditions: Object.prototype.hasOwnProperty.call(condIds, p.id),
  }));

  // ⑥ 파일 형식 검사는 항상 한다 (틀리면 종료 코드 1).
  let ed = null;
  let edErrors = [];
  try { ed = readJson(path.join(DATA, 'effective-dates.json')); edErrors = validateEffectiveDates(ed); }
  catch (_) { edErrors = ['JSON 을 읽지 못함']; }
  if (edErrors.length) { exitCode = 1; console.log('effective-dates.json 형식 오류: ' + edErrors.join(' / ')); }

  const step = async (n, name, fn) => {
    if (!want(n)) return;
    console.log(name + ' …');
    try { R[n] = { data: await fn() }; console.log(name + ' 완료'); }
    catch (err) {
      const msg = err && err.safe ? err.message : safeErr(err);
      R[n] = { error: msg };
      console.log(name + ' 실패: ' + msg);
    }
  };

  // ①·③ 은 목록 API 한 번을 같이 쓴다.
  let listPromise = null;
  const getList = () => {
    if (!listPromise) {
      listPromise = (async () => {
        if (!key) { const e = new Error('키 없음 (SUBSIDY_SERVICE_KEY)'); e.safe = true; throw e; }
        const l = await fetchServiceList(key);
        R.listInfo = { total: l.total, pages: l.pages };
        return l;
      })();
    }
    return listPromise;
  };

  // ①②③⑦ 은 정부24 카드만 본다.
  await step(1, '① 정책 카드 변경 감지', async () => check1(gov24Cards, await getList()));
  await step(3, '③ 사라진 정책', async () => {
    const l = await getList();
    return gov24Cards.filter((p) => !l.map.has(String(p.id))).map((p) => ({ id: p.id, title: p.title, sourceUrl: p.sourceUrl }));
  });
  await step(2, '② 자가진단 조건 변경', async () => {
    if (!key) { const e = new Error('키 없음 (SUBSIDY_SERVICE_KEY)'); e.safe = true; throw e; }
    return check2(key, gov24Cards, readJson(path.join(DATA, 'benefit-conditions.json')));
  });
  await step(4, '④ 공식 링크 생존', async () => check4(gov24Cards, offListCards, readJson(path.join(DATA, 'value-sources.json'))));
  await step(5, '⑤ 오래된 값·글', async () => check5(readJson(path.join(DATA, 'value-sources.json')), today));
  await step(6, '⑥ 시행일 달력', async () => {
    if (edErrors.length) { const e = new Error('effective-dates.json 형식 오류: ' + edErrors.join(' / ')); e.safe = true; throw e; }
    return check6(ed, today);
  });
  await step(7, '⑦ 정부24 새 서비스', async () => {
    let l;
    try { l = await getList(); } catch (_) { const e = new Error('① 목록 수집 실패'); e.safe = true; throw e; }
    return check7(l, new Set(gov24Cards.map((p) => String(p.id))), today);
  });

  const ran = [1, 2, 3, 4, 5, 6, 7].filter(want);
  if (ran.length && ran.every((n) => R[n] && R[n].error)) exitCode = 1;

  const ctx = { R, today, stamp, location, args, elapsedSec: Math.round((Date.now() - stats.started) / 1000) };
  // 전체 보고서(report-full.md)에는 모든 목록을, 이슈 본문에는 「수정일만 늦음」을 건수 1줄로만 쓴다.
  const full = render(ctx, Infinity, true);
  let body = render(ctx, Infinity, false);
  if (body.length > BODY_LIMIT) {
    ctx.truncated = true;
    body = render(ctx, LIST_LIMIT_WHEN_LONG, false);
  }

  // 안전장치: 혹시라도 키가 섞였으면 가린다(원문·URL 인코딩 두 형태).
  const redact = (text) => {
    if (!key) return text;
    let t = text;
    const forms = new Set([key, encodeURIComponent(key), new URLSearchParams({ k: key }).toString().slice(2)]);
    for (const f of forms) if (f) t = t.split(f).join('[가림]');
    return t;
  };

  const outPath = path.resolve(args.out);
  const fullPath = outPath.replace(/(\.md)?$/i, '-full.md');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, redact(body), 'utf8');
  fs.writeFileSync(fullPath, redact(full), 'utf8');
  console.log('보고서: ' + path.basename(outPath) + ' (' + body.length + '자), 전체: ' + path.basename(fullPath) + ' (' + full.length + '자)');
  console.log('API 호출 ' + stats.apiCalls + '회, 링크 요청 ' + stats.linkRequests + '회, ' + ctx.elapsedSec + '초');
  process.exitCode = exitCode;
}

run().catch((err) => {
  console.error('점검 실행 실패: ' + (err && err.message && !/https?:\/\//.test(err.message) ? err.message : safeErr(err)));
  process.exit(1);
});
