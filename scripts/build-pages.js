#!/usr/bin/env node
/*
 * scripts/build-pages.js
 *
 * data/policies.json / data/menu-assignment.json / data/home-cards.json 을 읽어
 * 메뉴 페이지(pages/*.html — 메뉴 목록은 menu-assignment.json meta.menus)와 홈(index.html)의
 * AUTOGEN 마커 사이를 정적 카드 HTML 로 다시 생성한다.
 *
 * GitHub Actions(.github/workflows/build-pages.yml)가 data/*.json push 시 자동 실행하고,
 * GitHub UI 의 "Run workflow"(workflow_dispatch)로 수동 실행도 가능하다.
 *
 * - 빌드 시점에 HTML 로 구워낸다. 클라이언트 사이드 렌더링을 도입하지 않는다.
 * - 마커 바깥(canonical, 광고코드, 헤더/푸터 등)은 절대 건드리지 않는다.
 * - Node.js 표준 라이브러리만 사용.
 *
 * 마커:
 *   pages/*.html : <!-- AUTOGEN:POLICY_CARDS:START --> ... <!-- AUTOGEN:POLICY_CARDS:END -->
 *                  <!-- AUTOGEN:GUIDE_CARDS:START --> ... <!-- AUTOGEN:GUIDE_CARDS:END -->   ("[메뉴] 지원, 자세히 알아보기" 정리글 목록)
 *   index.html   : <!-- AUTOGEN:RECENT_UPDATES:START --> ... <!-- AUTOGEN:RECENT_UPDATES:END -->   (data/updates.json 최신 3건)
 *                  <!-- AUTOGEN:RECENT_ARTICLES:START --> ... <!-- AUTOGEN:RECENT_ARTICLES:END --> (최근 정리글 5개)
 *   pages/articles.html : <!-- AUTOGEN:ARTICLES_HUB:START --> ... <!-- AUTOGEN:ARTICLES_HUB:END --> (정리글 모음)
 *   pages/calc-*.html : <!-- AUTOGEN:CALC_BASIS:START --> ... <!-- AUTOGEN:CALC_BASIS:END -->   (data/value-sources.json)
 *   pages/updates.html : <!-- AUTOGEN:UPDATES_LIST:START --> ... <!-- AUTOGEN:UPDATES_LIST:END --> (data/updates.json)
 *   pages/article-*.html : <!-- AUTOGEN:RELATED_POLICIES:START --> ... <!-- AUTOGEN:RELATED_POLICIES:END --> ("관련 지원 정책", 최대 3개)
 *
 * 정책 카드 링크(renderPolicyCard): A등급 상세(policy-notes.json 에 있는 id) → "자세히 보기 →" + "공식 사이트 ↗",
 * 정리글(detailUrl=article-*) → "정리글 보기 →" + "공식 사이트 ↗", 그 밖 → "공식 사이트에서 확인 ↗"
 * (+ data/policy-article-links.json 에 정리글이 있으면 "정리글 보기 →"). 복사형(C등급) 정책 페이지로는 어디서도 링크하지 않는다.
 *
 * 정리글 목록의 유일한 기준: menu-assignment.json 의 articles(slug·menu) + 글 HTML 의 제목(<h1 class="article-h1">)·날짜.
 * 글의 보이는 날짜("업데이트 <strong>YYYY.MM.DD</strong>")와 JSON-LD dateModified 가 다르면 빌드 실패.
 * sitemap.xml 의 정리글 lastmod 는 그 글의 dateModified 로 맞추고, 빠진 글은 자동으로 추가한다.
 * rss.xml 은 정리글 + updates.json(scope content)의 계산기·도구 페이지로 통째로 다시 만든다(syncRss).
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const PAGES_DIR = path.join(ROOT, 'pages');

/* 정책·글 → 메뉴 배정은 data/menu-assignment.json 이 유일한 기준이다(policies.json 의 category 는 쓰지 않음).
   메뉴 페이지 파일명은 그 파일 meta.menus 의 slug + '.html'. kind="policy" 메뉴만 카드를 생성하고,
   kind="tool"(계산기·소상공인)은 도구 전용 탭이라 아래 TOOL_TAB_ALLOW 가드만 적용한다. */
const MENU_ASSIGNMENT_FILE = 'menu-assignment.json';

/* 메뉴 페이지 "자세히 알아보기" 목록: 글이 ARTICLE_LIST_MAX 개 이하면 전부 보이고,
   넘으면 최근 ARTICLE_LIST_SHOWN 개 + "정리글 모음에서 전체 보기 →" 링크. */
const ARTICLE_LIST_MAX = 10;
const ARTICLE_LIST_SHOWN = 8;
/* 홈 "최근 정리글"·"최근 업데이트" 개수 */
const HOME_RECENT_ARTICLES = 5;
const HOME_RECENT_UPDATES = 3;
/* 정리글 하단 "관련 지원 정책" 최대 개수 */
const RELATED_POLICIES_MAX = 3;
/* 정책 → 관련 정리글 매핑(detailUrl 이 없는 정책만). 형식 { "<정책 id>": "article-<이름>" } */
const POLICY_ARTICLE_LINKS_FILE = 'policy-article-links.json';
/* 카드·관련 정책의 외부 링크는 공식 기관 주소만 허용한다: .go.kr 로 끝나는 도메인 + 정부24(www.gov.kr).
   (gov.kr 은 .go.kr 로 끝나지 않으므로 따로 적는다.) */
const OFFICIAL_URL_RE = /^https:\/\/(?:[a-z0-9-]+\.)*(?:go\.kr|gov\.kr)(\/|$)/i;

/* 정책 목록 대상 필터 — data/benefit-conditions.json 의 공식 나이 조건(type:"age", value:[시작, 끝])으로 분류한다.
   규칙 숫자는 여기 한 곳에서만 바꾼다. 한 정책이 여러 대상에 걸릴 수 있고, 나이 조건이 없으면 어느 대상에도 안 걸린다.
   (옛 category 는 정책 선정 할당량 라벨이라 대상 분류에 쓰지 않는다.) */
const TARGET_FILTERS = [
  { key: 'youth', label: '청년', match: (s, e) => s >= 13 && s <= 25 && e <= 45 },
  { key: 'kids', label: '영유아·아동', match: (s, e) => e <= 12 },
  { key: 'senior', label: '노년', match: (s, e) => s >= 55 },
];

/* 정책 id → 대상 key 배열 (benefit-conditions.json 은 읽기만) */
function loadPolicyTargets() {
  const data = readJson('benefit-conditions.json');
  const conds = data.conditions || {};
  const out = {};
  Object.keys(conds).forEach((id) => {
    const age = (conds[id].conditions || []).find((c) => c.type === 'age' && Array.isArray(c.value));
    if (!age) return;
    const [s, e] = age.value;
    out[id] = TARGET_FILTERS.filter((f) => f.match(s, e)).map((f) => f.key);
  });
  return out;
}

/* 자가진단 신청기간(benefit-conditions.json period) ↔ 카드 신청기한(policies.json deadline) 비교 — 경고 전용, 읽기만.
   카드 기한만 고치고 조건 파일을 안 고치는 누락을 바로 보이게 한다. 맞추는 법: fetch-conditions.js --ids=... */
function warnPeriodDrift(policies) {
  const { buildPeriod } = require('./fetch-conditions.js'); // 실행 가드 있음 — require 만으로는 API 호출·쓰기 없음
  const conds = readJson('benefit-conditions.json').conditions || {};
  const byId = new Map(policies.map((p) => [p.id, p]));
  const drift = [];
  const noCard = [];
  const ids = Object.keys(conds);
  ids.forEach((id) => {
    const p = byId.get(id);
    if (!p) { noCard.push(id); return; }
    const want = buildPeriod(p.deadline);
    const have = conds[id].period || {};
    if (['raw', 'start', 'end', 'always'].some((k) => have[k] !== want[k])) drift.push({ id, title: p.title, have: have.raw, want: want.raw });
  });
  if (!drift.length && !noCard.length) {
    console.log('[build-pages] 자가진단 신청기간 ↔ 카드 신청기한 일치 (' + ids.length + '건 검사)');
    return;
  }
  if (drift.length) {
    console.warn('[build-pages] 경고: 자가진단 신청기간이 카드 신청기한과 다름 ' + drift.length + '건 — node scripts/fetch-conditions.js --ids=' +
      drift.map((d) => d.id).join(',') + ' 로 맞추세요');
    drift.forEach((d) => console.warn('  - ' + d.id + ' ' + d.title + ': "' + d.have + '" → "' + d.want + '"'));
  }
  if (noCard.length) {
    console.warn('[build-pages] 경고: 자가진단 조건은 있는데 카드 없음 ' + noCard.length + '건 (policies.json 에 없는 id)');
    noCard.forEach((id) => console.warn('  - ' + id + ': 카드 없음'));
  }
}

/* 참고용 기대 카드 수 (2026-10 메뉴 개편 기준). 실제 검증은 "렌더된 수 === 배정 항목 수" 로 하고,
   이 값과 어긋나면 에러가 아니라 경고만 낸다 — 정책 추가 시 빌드가 막히면 안 되기 때문. */
const EXPECTED_COUNTS = {
  '주거·금융': 24,
  '일자리·소득': 46,
  '육아·교육': 51,
  '생활·의료': 43,
  '노후·연금': 20,
  '장애·보훈·다문화': 61,
};

/* 도구 전용 탭 가드 — 이 페이지들의 본문(모바일 메뉴 끝 ~ footer 앞)에 허용 목록 밖 링크가 있으면 빌드 실패.
   소상공인은 data/resources.json 의 url/fileUrl(자료실 카드, 브라우저에서 렌더)도 같은 목록으로 검사한다.
   도구를 추가할 때 링크 형태가 다르면 여기 한 곳만 고친다. */
const TOOL_TAB_ALLOW = {
  'calculators.html': [/^calc-[a-z0-9-]+$/],
  'small-business.html': [
    /^tools\/[a-z0-9-]+\/$/,          // pages/tools/* 도구
    /^\.\.\/#diagnosis$/,             // 사장님 자가진단 진입(홈 자가진단)
    /^\.\.\/downloads\/[^/]+$/,       // 자료실 내려받기 파일
    /^https:\/\/disqus\.com\//,       // 자료실 댓글(Disqus) noscript 안내
  ],
};

/* A등급(index,follow) → C등급(noindex) 강등 허용 목록(서비스ID).
   policy-notes.json 에서 키가 빠지거나 이름이 바뀌어 A등급 페이지가 조용히 C등급이 되는 사고를 막는다.
   의도적으로 강등할 때만 여기에 ID 를 적는다. 강등이 끝나면 다음 빌드가 비우라고 알려준다
   (이미 C등급인 ID 가 남아 있으면 빌드 실패). */
const ALLOWED_DEMOTIONS = [];

/* ── 유틸 ────────────────────────────────────────────────── */

function fail(msg) {
  console.error('\n[build-pages] 오류: ' + msg + '\n');
  process.exit(1);
}

/* &, <, >, " 이스케이프. 텍스트·속성값 모두에 사용. (지시 A) */
function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function readJson(name) {
  const file = path.join(DATA_DIR, name);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    fail('데이터 파일을 읽을 수 없습니다: ' + file + ' (' + e.message + ')');
  }
  try {
    return JSON.parse(raw);
  } catch (e) {
    fail(name + ' 파싱 실패 (JSON 문법 오류): ' + e.message);
  }
}

/* 원본 파일의 개행 문자를 유지한다. */
function detectEol(text) {
  return /\r\n/.test(text) ? '\r\n' : '\n';
}

/* 마커 사이를 newInner 로 교체. 마커가 없으면 null 반환(호출부에서 skip 처리). */
function replaceBetweenMarkers(html, markerName, newInner) {
  const startTag = '<!-- AUTOGEN:' + markerName + ':START';
  const endTag = '<!-- AUTOGEN:' + markerName + ':END -->';

  const startIdx = html.indexOf(startTag);
  const endIdx = html.indexOf(endTag);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) return null;

  // START 주석의 끝(--> 이후)부터 END 주석 시작 전까지를 교체
  const startClose = html.indexOf('-->', startIdx);
  if (startClose === -1 || startClose > endIdx) return null;

  // END 마커 줄의 기존 들여쓰기를 보존
  const lineStart = html.lastIndexOf('\n', endIdx) + 1;
  const endIndent = html.slice(lineStart, endIdx);

  const before = html.slice(0, startClose + 3);
  const after = html.slice(endIdx);
  return before + '\n' + newInner + '\n' + endIndent + after;
}

/* lastUpdated 내림차순, 동률/누락은 원본 인덱스 유지, 누락·null 은 맨 뒤 (지시 1) */
function sortByLastUpdatedDesc(items, getKey) {
  return items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => {
      const ka = getKey(a.item);
      const kb = getKey(b.item);
      const va = ka ? String(ka) : '';
      const vb = kb ? String(kb) : '';
      if (va && !vb) return -1;
      if (!va && vb) return 1;
      if (va !== vb) return va < vb ? 1 : -1; // 내림차순
      return a.i - b.i;                        // 안정 정렬 tiebreaker
    })
    .map((x) => x.item);
}

/* 추가일부터 60일 동안 맨 위 고정 (menu-assignment.json 의 addedAt 기준, 메뉴 정책 카드에만 적용) */
const NEW_ON_TOP_DAYS = 60;

/* 고정이 풀리는 날(YYYY-MM-DD) = addedAt + NEW_ON_TOP_DAYS 일. 그 전날까지 고정.
   UTC 자정 기준 정수 일수로 더해 시간대 오차가 없다. 예) 2026-12-02 → 2027-01-31 (2027-01-30 까지 고정) */
function pinEndDate(addedAt) {
  return new Date(Date.parse(addedAt + 'T00:00:00Z') + NEW_ON_TOP_DAYS * 86400000).toISOString().slice(0, 10);
}

/* addedAt 이 있고 오늘(todayKst, YYYY-MM-DD) < addedAt + 60일 이면 고정 */
function isPinnedNew(addedAt, today) {
  return !!addedAt && today < pinEndDate(addedAt);
}

/* 신규 항목 최상단 규칙: isPinned 인 항목(addedAt 이 있고 고정 기간 안)은 나머지보다 항상 위,
   그들끼리는 최신 날짜가 위, 같은 날짜면 배정 파일에 나중에 적은 것이 위(추가일부터 60일).
   나머지(기준선 + 고정 기간이 끝난 항목)의 순서는 baselineOrder 에 맡긴다 — 정책은 정부24 조회수 순(orderMenuPolicies).
   (정리글 목록은 이 규칙을 쓰지 않고 업데이트 날짜 최신순 — sortArticlesByDate.)
   entries: [{ item, addedAt, fileIndex }] */
function orderNewOnTop(entries, isPinned, baselineOrder) {
  const fresh = entries.filter(isPinned)
    .sort((a, b) => (a.addedAt !== b.addedAt ? (a.addedAt < b.addedAt ? 1 : -1) : b.fileIndex - a.fileIndex));
  const baseline = baselineOrder(entries.filter((e) => !isPinned(e)));
  return fresh.concat(baseline);
}

/* 메뉴 하나의 정책 카드 순서. 고정 기간 안의 addedAt 카드는 orderNewOnTop 으로 맨 위, 나머지(policies.json 순서로 넘어옴)는
   ① 정부24 조회수(views: id → 조회수 Map)가 있는 카드 → 조회수 많은 순
   ② 조회수가 같으면 lastUpdated 최신순, 그것도 같으면 원래 순서(sortByLastUpdatedDesc 뒤의 안정 정렬)
   ③ 조회수가 없는 카드(정부24 목록 밖 등) → 맨 아래, 그들끼리는 lastUpdated 최신순
   views 가 null(policy-views.json 없음·읽기 실패)이면 lastUpdated 최신순만.
   고정 기간 판정만 오늘 날짜(KST)를 쓴다. 기간이 끝난 카드는 다음 빌드 때 내려간다. */
function orderMenuPolicies(entries, views, today) {
  return orderNewOnTop(entries, (e) => isPinnedNew(e.addedAt, today), (base) => {
    const byDate = sortByLastUpdatedDesc(base, (e) => e.item.lastUpdated);
    if (!views) return byDate;
    const withViews = byDate.filter((e) => views.has(e.item.id));
    const without = byDate.filter((e) => !views.has(e.item.id));
    withViews.sort((a, b) => views.get(b.item.id) - views.get(a.item.id)); // Array#sort 는 안정 정렬 → 동률은 ② 순서 유지
    return withViews.concat(without);
  });
}

/* 정부24 조회수(data/policy-views.json — scripts/fetch-views.js 가 월 1회 갱신). 메뉴 정책 카드 정렬에만 쓴다(화면 표시 없음).
   파일이 없거나 읽을 수 없으면 null → lastUpdated 순으로 만들고 경고만(빌드 실패 아님). 숫자가 아닌 값은 「조회수 없음」으로 본다. */
const POLICY_VIEWS_FILE = 'policy-views.json';
const POLICY_VIEWS_STALE_DAYS = 45;

function loadPolicyViews(policies) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(path.join(DATA_DIR, POLICY_VIEWS_FILE), 'utf8'));
  } catch (e) {
    console.warn('[build-pages] 경고: ' + POLICY_VIEWS_FILE + ' 을(를) 읽을 수 없어 메뉴 카드를 lastUpdated 순으로 정렬합니다 (' +
      (e.code === 'ENOENT' ? '파일 없음' : e.message) + ')');
    return null;
  }
  const raw = data && data.views && typeof data.views === 'object' ? data.views : null;
  if (!raw) {
    console.warn('[build-pages] 경고: ' + POLICY_VIEWS_FILE + ' 에 views 가 없어 메뉴 카드를 lastUpdated 순으로 정렬합니다');
    return null;
  }
  const views = new Map();
  Object.keys(raw).forEach((id) => { if (typeof raw[id] === 'number' && Number.isFinite(raw[id])) views.set(id, raw[id]); });

  const ids = new Set(policies.map((p) => p.id));
  const unknown = Object.keys(raw).filter((id) => !ids.has(id));
  if (unknown.length) {
    console.warn('[build-pages] 경고: ' + POLICY_VIEWS_FILE + ' 에 policies.json 에 없는 id ' + unknown.length + '건: ' + unknown.join(', '));
  }
  const { pickGov24Cards } = require('./fetch-views.js'); // 실행 가드 있음 — require 만으로는 API 호출·쓰기 없음
  const noViews = pickGov24Cards(policies).filter((p) => !views.has(p.id)).map((p) => p.id);
  if (noViews.length) {
    console.warn('[build-pages] 경고: 정부24 카드인데 조회수가 없는 카드 ' + noViews.length + '건 (메뉴 맨 아래로 감): ' + noViews.join(', '));
  }
  const fetchedAt = data.meta && data.meta.fetchedAt;
  if (typeof fetchedAt === 'string' && isValidDate(fetchedAt)) {
    const days = Math.round((Date.parse(todayKst()) - Date.parse(fetchedAt)) / 86400000);
    if (days > POLICY_VIEWS_STALE_DAYS) {
      console.warn('[build-pages] 경고: 정부24 조회수가 ' + days + '일 전 값입니다 — node scripts/fetch-views.js 로 갱신하세요');
    }
  } else {
    console.warn('[build-pages] 경고: ' + POLICY_VIEWS_FILE + ' 의 meta.fetchedAt 이 YYYY-MM-DD 가 아님 — ' + JSON.stringify(fetchedAt));
  }
  const has = policies.filter((p) => views.has(p.id)).length;
  console.log('[build-pages] 메뉴 카드 정렬: 정부24 조회수 순 (조회수 있음 ' + has + ' / 없음 ' + (policies.length - has) +
    ', 기준일 ' + fetchedAt + ')');
  return views;
}

/* ── 카테고리 카드 렌더 ──────────────────────────────────── */

/* 신청기한 문구. "~" 뒤 끝 날짜(fetch-conditions.js parsePeriodEnd — 자가진단과 같은 규칙, 연도를 모르면 판단 안 함)가
   오늘(KST)보다 이전이면 "(마감)" 안내를 붙인다. 정책 카드와 정리글 "관련 지원 정책"이 같이 쓴다. */
function formatDeadline(deadline) {
  const { buildPeriod } = require('./fetch-conditions.js'); // 실행 가드 있음 — require 만으로는 API 호출·쓰기 없음
  const end = buildPeriod(deadline).end;
  const ended = !!end && end < todayKst();
  // 카드 문구에 이미 '접수 종료'·'발표 후 확인'이 있으면 뒤에 안내를 덧붙이지 않는다.
  const noted = /접수 종료|발표 후 확인/.test(deadline);
  return { ended, text: '신청기한 ' + deadline + (ended && !noted ? ' (마감) · 다음 일정은 공식 사이트에서 확인' : '') };
}

/* 카드 링크 2개: 주 링크(.pl-link)와 보조 링크(.pl-link-sub). 카드 전체를 링크로 만들지 않는다.
   - detailUrl 있음(A등급 상세 pages/policy-XXX 또는 정리글 pages/article-XXX): 주 = 내부 링크, 보조 = 공식 사이트 ↗
   - detailUrl 없음: 주 = 공식 사이트(sourceUrl) ↗, 보조 = articleLink(policy-article-links.json)가 있으면 "정리글 보기 →"
   카테고리 페이지는 pages/ 안에 있으므로 앞의 "pages/"는 떼고 상대 경로로 쓴다. .html은 붙이지 않는다.
   외부 링크는 모두 target="_blank" rel="noopener nofollow" + "↗".
   카드 라벨(pl-cat)은 메뉴 이름. 신규 항목에는 data-added 를 단다. */
function renderPolicyCard(p, menu, addedAt, targets, articleLink) {
  const cat = esc(menu);
  const title = esc(p.title);
  const summary = esc(p.summary);
  const tags = Array.isArray(p.tags) ? p.tags : [];
  const tagHtml = tags.map((t) => '<span class="pl-tag">' + esc(t) + '</span>').join('');
  const deadline = p.deadline ? formatDeadline(p.deadline) : null;
  const deadlineHtml = deadline
    ? '<div class="pl-deadline' + (deadline.ended ? ' is-ended' : '') + '">' + esc(deadline.text) + '</div>'
    : '';

  const official = ' href="' + esc(p.sourceUrl) + '" target="_blank" rel="noopener nofollow"';
  let primary;
  let sub = '';
  if (p.detailUrl) {
    const text = /^pages\/article-/.test(p.detailUrl) ? '정리글 보기 →' : '자세히 보기 →';
    primary = '<a class="pl-link" href="' + esc(p.detailUrl.replace(/^pages\//, '')) + '">' + text + '</a>';
    sub = '<a class="pl-link-sub"' + official + '>공식 사이트 ↗</a>';
  } else {
    primary = '<a class="pl-link"' + official + '>공식 사이트에서 확인 ↗</a>';
    if (articleLink) sub = '<a class="pl-link-sub" href="' + esc(articleLink) + '">정리글 보기 →</a>';
  }

  const addedAttr = addedAt ? ' data-added="' + esc(addedAt) + '"' : '';
  const targetAttr = targets && targets.length ? ' data-target="' + esc(targets.join(' ')) + '"' : '';

  return (
    '        <div class="pl-card"' + addedAttr + targetAttr + '>' +
    '<span class="pl-cat">' + cat + '</span>' +
    '<div class="pl-title">' + title + '</div>' +
    '<p class="pl-summary">' + summary + '</p>' +
    '<div class="pl-meta">' + tagHtml + '</div>' +
    deadlineHtml +
    '<div class="pl-links">' + primary + sub + '</div>' +
    '</div>'
  );
}

function renderCategoryInner(menu, entries, policyTargets, articleLinks, views, today) {
  const ordered = orderMenuPolicies(entries, views, today);
  const cards = ordered.map((e) => renderPolicyCard(e.item, menu, e.addedAt, policyTargets[e.item.id], articleLinks[e.item.id]));
  // 대상 필터 버튼 — 이 메뉴 안에서 0건인 대상은 버튼을 만들지 않고, 하나도 없으면 묶음 자체를 만들지 않는다.
  // 기본 hidden: JS(main.js 목록 표시부)가 켜야 보이므로 JS 가 꺼져 있으면 모든 카드가 그대로 보인다.
  const filterBtns = TARGET_FILTERS
    .map((f) => ({ f, n: ordered.filter((e) => (policyTargets[e.item.id] || []).indexOf(f.key) !== -1).length }))
    .filter((x) => x.n > 0)
    .map((x) => '<button type="button" class="target-filter-btn" data-filter="' + x.f.key + '" aria-pressed="false">' +
      esc(x.f.label) + ' (' + x.n + ')</button>');
  const filterHtml = filterBtns.length
    ? '      <div class="target-filter" id="pl-filter" role="group" aria-label="대상별로 보기" hidden>' +
      '<button type="button" class="target-filter-btn" data-filter="all" aria-pressed="true">전체 (' + cards.length + ')</button>' +
      filterBtns.join('') + '</div>\n'
    : '';
  // 가이드 영역과의 구분선 + 정책 소제목(전체 정책 수, 9개씩 보기와 무관)
  return (
    '      <hr class="list-divider">\n' +
    '      <h2 class="section-title list-section-title">지원 정책 모음 (' + cards.length + ')</h2>\n' +
    filterHtml +
    '      <div class="pl-count" id="pl-count">총 ' + cards.length + '건</div>\n' +
    '      <div class="pl-grid" id="pl-grid" data-category="' + esc(menu) + '">\n' +
    cards.join('\n') + '\n' +
    '      </div>'
  );
}

/* ── 정리글 목록 (메뉴 페이지·정리글 모음·홈·sitemap 공용) ─────── */

/* pages/article-*.html 에서 제목(h1)·보이는 업데이트 날짜·JSON-LD dateModified 를 읽는다. */
function readArticleMeta(slug) {
  const html = fs.readFileSync(path.join(PAGES_DIR, slug + '.html'), 'utf8');
  const h1 = html.match(/<h1 class="article-h1">([\s\S]*?)<\/h1>/);
  const title = h1
    ? h1[1].replace(/<br\s*\/?>/g, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
    : '';
  const upd = html.match(/업데이트 <strong>(\d{4}\.\d{2}\.\d{2})<\/strong>/);
  const dm = html.match(/"dateModified"\s*:\s*"(\d{4}-\d{2}-\d{2})/);
  return { title, date: upd ? upd[1] : '', dateModified: dm ? dm[1] : '' };
}

/* 배정표(articlesByMenu)의 모든 정리글을 한 번 모은다: { slug, title, menu, menuSlug, date(YYYY.MM.DD), iso(YYYY-MM-DD), fileIndex }.
   제목이 없거나, 날짜를 못 찾거나, 보이는 날짜와 JSON-LD dateModified 가 다르면 빌드 실패. */
function collectArticles(policyMenus, articlesByMenu) {
  const errors = [];
  const list = [];
  policyMenus.forEach((m) => {
    (articlesByMenu[m.name] || []).forEach((e) => {
      const slug = e.item.slug;
      const meta = readArticleMeta(slug);
      if (!meta.title) errors.push(slug + '.html: <h1 class="article-h1"> 제목을 찾지 못함');
      if (!meta.date) errors.push(slug + '.html: 보이는 날짜("업데이트 <strong>YYYY.MM.DD</strong>")를 찾지 못함');
      if (!meta.dateModified) errors.push(slug + '.html: JSON-LD "dateModified" 를 찾지 못함');
      if (meta.date && meta.dateModified && meta.date.replace(/\./g, '-') !== meta.dateModified) {
        errors.push(slug + '.html: 보이는 날짜 ' + meta.date + ' 와 JSON-LD dateModified ' + meta.dateModified + ' 가 다름');
      }
      list.push({ slug, title: meta.title, menu: m.name, menuSlug: m.slug, date: meta.date, iso: meta.dateModified, fileIndex: e.fileIndex });
    });
  });
  if (errors.length) fail('정리글 제목·날짜 검사 실패 (' + errors.length + '건):\n  - ' + errors.join('\n  - '));
  return list;
}

/* 정리글 순서: 업데이트 날짜 최신순, 같은 날짜면 배정표 순서. */
function sortArticlesByDate(list) {
  return list.slice().sort((a, b) => (a.iso !== b.iso ? (a.iso < b.iso ? 1 : -1) : a.fileIndex - b.fileIndex));
}

/* 목록 한 줄: 제목(링크) + "YYYY.MM.DD 업데이트". hrefPrefix 는 페이지 위치에 맞춘 경로 앞부분. */
function renderArticleListItem(a, hrefPrefix, indent) {
  return indent + '<li class="article-list-item"><a href="' + esc(hrefPrefix + a.slug) + '">' + esc(a.title) + '</a>' +
    '<span class="article-list-date">' + esc(a.date) + ' 업데이트</span></li>';
}

/* 메뉴 페이지 "[메뉴] 지원, 자세히 알아보기" (AUTOGEN:GUIDE_CARDS). 0개면 섹션 자체를 만들지 않는다. */
function menuListShownCount(n) {
  return n > ARTICLE_LIST_MAX ? ARTICLE_LIST_SHOWN : n;
}

function renderGuideInner(menu, articles) {
  if (!articles.length) return '';
  const sorted = sortArticlesByDate(articles);
  const shown = sorted.slice(0, menuListShownCount(sorted.length));
  const more = shown.length < sorted.length
    ? '      <a href="articles#' + esc(sorted[0].menuSlug) + '" class="article-list-more">정리글 모음에서 전체 보기 →</a>\n'
    : '';
  return (
    '    <section class="inner-wrap menu-articles">\n' +
    '      <h2 class="section-title">' + esc(menu.name) + ' 지원, 자세히 알아보기</h2>\n' +
    '      <ul class="article-list">\n' +
    shown.map((a) => renderArticleListItem(a, '', '        ')).join('\n') + '\n' +
    '      </ul>\n' +
    more +
    '    </section>'
  );
}

/* 정리글 모음 (pages/articles.html, AUTOGEN:ARTICLES_HUB): 메뉴 순서대로 분야별 묶음, 0개 분야는 생략. */
function renderArticlesHubInner(policyMenus, allArticles) {
  return policyMenus
    .map((m) => ({ m, list: sortArticlesByDate(allArticles.filter((a) => a.menu === m.name)) }))
    .filter((g) => g.list.length)
    .map((g) =>
      '      <h2 id="' + esc(g.m.slug) + '"><a href="' + esc(g.m.slug) + '">' + esc(g.m.name) + '</a> (' + g.list.length + ')</h2>\n' +
      '      <ul class="article-list">\n' +
      g.list.map((a) => renderArticleListItem(a, '', '        ')).join('\n') + '\n' +
      '      </ul>')
    .join('\n');
}

function renderArticlesHubPage(policyMenus, allArticles, report) {
  const file = path.join(PAGES_DIR, 'articles.html');
  if (!fs.existsSync(file)) fail('pages/articles.html 이 없습니다.');
  const raw = fs.readFileSync(file, 'utf8');
  const eol = detectEol(raw);
  const next = replaceBetweenMarkers(raw.split('\r\n').join('\n'), 'ARTICLES_HUB', renderArticlesHubInner(policyMenus, allArticles));
  if (next === null) fail('AUTOGEN:ARTICLES_HUB 마커 없음 — pages/articles.html');
  const rendered = (next.match(/<li class="article-list-item">/g) || []).length;
  if (rendered !== allArticles.length) fail('정리글 모음 글 수 불일치: 렌더 ' + rendered + ' vs 배정 ' + allArticles.length);
  writeIfChanged(file, eol === '\r\n' ? next.split('\n').join('\r\n') : next, report);
  console.log('[build-pages] 정리글 모음 ' + allArticles.length + '개 생성 (pages/articles.html)');
}

/* 홈 "최근 정리글" (index.html, AUTOGEN:RECENT_ARTICLES) */
function renderRecentArticlesInner(allArticles) {
  const recent = sortArticlesByDate(allArticles).slice(0, HOME_RECENT_ARTICLES);
  return (
    '  <section class="page-section articles-section" id="recent-articles">\n' +
    '    <div class="container">\n' +
    '      <h2 class="section-title">최근 정리글</h2>\n' +
    '      <ul class="article-list">\n' +
    recent.map((a) => renderArticleListItem(a, 'pages/', '        ')).join('\n') + '\n' +
    '      </ul>\n' +
    '      <a href="pages/articles" class="article-list-more">정리글 모음 보기 →</a>\n' +
    '    </div>\n' +
    '  </section>'
  );
}

/* 홈 "최근 업데이트" (index.html, AUTOGEN:RECENT_UPDATES): updates.json 중 scope "content" 최신 3건
   (3건보다 적으면 있는 만큼), 각 항목 pages 의 첫 페이지로 링크. scope "site"(사이트 관리)는 업데이트 기록 페이지에만 나온다. */
function renderRecentUpdatesInner(updates) {
  const items = updates.filter((u) => u.scope === 'content').slice(0, HOME_RECENT_UPDATES).map((u) =>
    '        <li class="article-list-item"><a href="' + esc(u.pages[0]) + '">' +
    esc(u.date.replace(/-/g, '.')) + ' · [' + esc(u.type) + '] ' + esc(u.title) + '</a></li>');
  return (
    '  <section class="page-section articles-section" id="recent-updates">\n' +
    '    <div class="container">\n' +
    '      <h2 class="section-title">최근 업데이트</h2>\n' +
    '      <ul class="article-list">\n' +
    items.join('\n') + '\n' +
    '      </ul>\n' +
    '      <a href="pages/updates" class="article-list-more">업데이트 기록 전체 보기 →</a>\n' +
    '    </div>\n' +
    '  </section>'
  );
}

/* sitemap.xml 정리글 검사: 배정된 글의 lastmod 를 그 글의 dateModified 로 맞추고, 빠진 글은 추가한다.
   (그 밖의 페이지 lastmod 는 건드리지 않는다 — 내용을 실제로 바꾼 Phase 에서 손으로 고친다.) */
function syncSitemapArticles(allArticles, report) {
  const sitemapFile = path.join(ROOT, 'sitemap.xml');
  if (!fs.existsSync(sitemapFile)) fail('sitemap.xml 이 없습니다.');
  const raw = fs.readFileSync(sitemapFile, 'utf8');
  const eol = detectEol(raw);
  let work = raw.split('\r\n').join('\n');
  const fixed = [];
  const added = [];
  allArticles.forEach((a) => {
    const lineRe = new RegExp('(  <url><loc>' + SITE_URL.replace(/\./g, '\\.') + '/pages/' + a.slug + '</loc><lastmod>)([^<]*)(</lastmod>[^\\n]*\\n)');
    const m = work.match(lineRe);
    if (m) {
      if (m[2] !== a.iso) {
        work = work.replace(lineRe, '$1' + a.iso + '$3');
        fixed.push(a.slug + ' ' + m[2] + ' → ' + a.iso);
      }
    } else {
      const line = '  <url><loc>' + SITE_URL + '/pages/' + a.slug + '</loc><lastmod>' + a.iso +
        '</lastmod><changefreq>monthly</changefreq><priority>0.9</priority></url>\n';
      // 기존 정리글 줄 묶음의 맨 뒤에 넣는다(없으면 </urlset> 앞).
      const lastArticle = Array.from(work.matchAll(/  <url><loc>[^<]*\/pages\/article-[^<]*<\/loc>[^\n]*\n/g)).pop();
      if (lastArticle) {
        const at = lastArticle.index + lastArticle[0].length;
        work = work.slice(0, at) + line + work.slice(at);
      } else {
        work = work.replace('</urlset>', line + '</urlset>');
      }
      added.push(a.slug);
    }
  });
  writeIfChanged(sitemapFile, eol === '\r\n' ? work.split('\n').join('\r\n') : work, report);
  console.log('[build-pages] sitemap 정리글 검사: ' + allArticles.length + '개 — lastmod 맞춤 ' + fixed.length + '건, 추가 ' + added.length + '건');
  fixed.forEach((s) => console.log('  · lastmod ' + s));
  added.forEach((s) => console.log('  · 추가 ' + s));
}

/* rss.xml (네이버 서치어드바이저 RSS 제출용): 정리글 전부 + updates.json scope "content" 항목의 계산기·도구 페이지.
   홈·정리글·C등급 정책 페이지는 updates 쪽에서 빼고, 같은 페이지는 가장 최근 날짜 1건만(updates 는 최신순 검증됨) 넣는다.
   lastBuildDate 는 지금 시각이 아니라 가장 최근 pubDate — 내용이 그대로면 파일도 그대로여야 봇 커밋이 안 생긴다. */
function syncRss(allArticles, updates, report) {
  const notes = loadPolicyNotes();
  // HTML 에서 읽은 글자는 엔티티를 풀고 나서 esc() 로 다시 이스케이프한다(이중 이스케이프 방지).
  const plain = (s) => s.replace(/\s+/g, ' ').trim()
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const readPage = (file) => {
    const name = path.relative(ROOT, file).split(path.sep).join('/');
    if (!fs.existsSync(file)) fail('RSS: ' + name + ' 파일이 없습니다.');
    const html = fs.readFileSync(file, 'utf8');
    const title = html.match(/<title>([\s\S]*?)<\/title>/);
    const desc = html.match(/<meta\s+name="description"\s+content="([^"]*)"/);
    if (!title || !title[1].trim()) fail('RSS: ' + name + ' 에서 <title> 을 찾지 못했습니다.');
    if (!desc || !desc[1].trim()) fail('RSS: ' + name + ' 에서 <meta name="description"> 을 찾지 못했습니다.');
    return { title: plain(title[1]).replace(/ — 혜택on$/, ''), description: plain(desc[1]) };
  };
  const pubDate = (iso) => {
    const [y, m, d] = iso.split('-');
    const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(iso + 'T00:00:00Z').getUTCDay()];
    const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1];
    return day + ', ' + d + ' ' + month + ' ' + y + ' 09:00:00 +0900';
  };

  const items = new Map(); // link → 항목
  sortArticlesByDate(allArticles).forEach((a) => {
    const link = SITE_URL + '/pages/' + a.slug;
    items.set(link, { link, title: plain(a.title), iso: a.iso, description: readPage(path.join(PAGES_DIR, a.slug + '.html')).description });
  });
  const articleCount = items.size;
  updates.filter((u) => u.scope === 'content').forEach((u) => u.pages.forEach((p) => {
    const policy = p.match(/^\/pages\/policy-(.+)$/);
    if (p === '/' || /^\/pages\/article-/.test(p) || (policy && !isGradeAId(policy[1], notes))) return;
    const link = SITE_URL + p;
    if (!items.has(link)) items.set(link, Object.assign({ link, iso: u.date }, readPage(updatePageFile(p))));
  }));
  const list = Array.from(items.values()).sort((a, b) => (a.iso === b.iso ? 0 : a.iso < b.iso ? 1 : -1));

  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">\n' +
    '  <channel>\n' +
    '    <title>혜택on</title>\n' +
    '    <link>' + SITE_URL + '/</link>\n' +
    '    <description>' + esc(readPage(path.join(ROOT, 'index.html')).description) + '</description>\n' +
    '    <language>ko</language>\n' +
    '    <lastBuildDate>' + pubDate(list[0].iso) + '</lastBuildDate>\n' +
    '    <atom:link href="' + SITE_URL + '/rss.xml" rel="self" type="application/rss+xml"/>\n' +
    list.map((i) =>
      '    <item>\n' +
      '      <title>' + esc(i.title) + '</title>\n' +
      '      <link>' + esc(i.link) + '</link>\n' +
      '      <guid>' + esc(i.link) + '</guid>\n' +
      '      <pubDate>' + pubDate(i.iso) + '</pubDate>\n' +
      '      <description>' + esc(i.description) + '</description>\n' +
      '    </item>\n').join('') +
    '  </channel>\n' +
    '</rss>\n';

  const file = path.join(ROOT, 'rss.xml');
  if (!fs.existsSync(file)) fs.writeFileSync(file, ''); // writeIfChanged 는 기존 파일이 있어야 한다
  const eol = detectEol(fs.readFileSync(file, 'utf8'));
  writeIfChanged(file, xml.split('\n').join(eol), report);
  console.log('[build-pages] RSS ' + list.length + '개 (정리글 ' + articleCount + ' + 계산기·도구 ' + (list.length - articleCount) + ') 생성 (rss.xml)');
}

/* ── 메뉴 배정 로드·검증 ─────────────────────────────────── */

/* 오늘 날짜(KST, YYYY-MM-DD). addedAt 미래 날짜 가드에 쓴다. */
function todayKst() {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

function isValidDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

/* data/menu-assignment.json 을 읽어 검증하고 { menus, policyMenus, byMenu, articlesByMenu } 를 돌려준다.
   ① policies.json 의 정책 id 가 배정표에 없으면 실패(엉뚱한 메뉴 자동 배정 방지)
   ② addedAt=null 은 meta.baselineIds 에 있는 초기 항목만 허용(신규 항목 날짜 누락 방지)
   ③ addedAt 형식 오류·미래 날짜는 실패
   ④ pages/article-*.html 은 모두 배정돼 있어야 하고, 배정된 글 파일은 실제로 있어야 한다 */
function loadMenuAssignment(policies) {
  const data = readJson(MENU_ASSIGNMENT_FILE);
  const meta = data.meta || {};
  const menus = Array.isArray(meta.menus) ? meta.menus : [];
  const policyMenus = menus.filter((m) => m.kind === 'policy');
  if (!policyMenus.length) fail(MENU_ASSIGNMENT_FILE + ' meta.menus 에 kind="policy" 메뉴가 없습니다.');
  const menuNames = new Set(policyMenus.map((m) => m.name));
  const base = meta.baselineIds || {};
  const basePolicies = new Set(Array.isArray(base.policies) ? base.policies : []);
  const baseArticles = new Set(Array.isArray(base.articles) ? base.articles : []);
  const today = todayKst();
  const errors = [];

  function checkAddedAt(kind, key, addedAt, baselineSet) {
    if (addedAt === null || addedAt === undefined) {
      if (!baselineSet.has(key)) {
        errors.push(kind + ' ' + key + ': addedAt 이 비어 있는데 meta.baselineIds 에 없는 신규 항목입니다 — 추가한 날짜(YYYY-MM-DD)를 넣으세요.');
      }
      return;
    }
    if (typeof addedAt !== 'string' || !isValidDate(addedAt)) {
      errors.push(kind + ' ' + key + ': addedAt 형식 오류 "' + addedAt + '" (YYYY-MM-DD 이어야 함)');
    } else if (addedAt > today) {
      errors.push(kind + ' ' + key + ': addedAt 이 미래 날짜입니다 "' + addedAt + '" (오늘 ' + today + ')');
    }
  }

  const assigned = new Map();
  (Array.isArray(data.policies) ? data.policies : []).forEach((a, i) => {
    if (assigned.has(a.id)) errors.push('정책 ' + a.id + ': 배정표에 중복');
    if (!menuNames.has(a.menu)) errors.push('정책 ' + a.id + ': 알 수 없는 메뉴 "' + a.menu + '"');
    checkAddedAt('정책', a.id, a.addedAt, basePolicies);
    assigned.set(a.id, { menu: a.menu, addedAt: a.addedAt || null, fileIndex: i });
  });

  const missing = policies.filter((p) => !assigned.has(p.id)).map((p) => p.id + ' ' + p.title);
  if (missing.length) {
    errors.push('배정표(' + MENU_ASSIGNMENT_FILE + ')에 없는 정책 ' + missing.length + '건 — 한 줄씩 추가하세요:\n    · ' + missing.join('\n    · '));
  }
  const policyIds = new Set(policies.map((p) => p.id));
  const stale = Array.from(assigned.keys()).filter((id) => !policyIds.has(id));
  if (stale.length) {
    console.warn('[build-pages] 경고: policies.json 에 없는 배정 항목 ' + stale.length + '건 (무시됨): ' + stale.join(', '));
  }

  const articleFiles = fs.readdirSync(PAGES_DIR).filter((f) => /^article-.+\.html$/.test(f)).map((f) => f.slice(0, -5));
  const assignedArticles = new Map();
  (Array.isArray(data.articles) ? data.articles : []).forEach((a, i) => {
    if (assignedArticles.has(a.slug)) errors.push('글 ' + a.slug + ': 배정표에 중복');
    if (!menuNames.has(a.menu)) errors.push('글 ' + a.slug + ': 알 수 없는 메뉴 "' + a.menu + '"');
    if (!fs.existsSync(path.join(PAGES_DIR, a.slug + '.html'))) errors.push('글 ' + a.slug + ': pages/' + a.slug + '.html 파일이 없음');
    checkAddedAt('글', a.slug, a.addedAt, baseArticles);
    assignedArticles.set(a.slug, { item: a, menu: a.menu, addedAt: a.addedAt || null, fileIndex: i });
  });
  const unassignedArticles = articleFiles.filter((s) => !assignedArticles.has(s));
  if (unassignedArticles.length) {
    errors.push('배정표에 없는 글 ' + unassignedArticles.length + '건 — articles 에 한 줄씩 추가하세요: ' + unassignedArticles.join(', '));
  }

  if (errors.length) fail('메뉴 배정 검증 실패 (' + errors.length + '건):\n  - ' + errors.join('\n  - '));

  const byMenu = {};
  const articlesByMenu = {};
  policyMenus.forEach((m) => { byMenu[m.name] = []; articlesByMenu[m.name] = []; });
  policies.forEach((p) => {
    const a = assigned.get(p.id);
    byMenu[a.menu].push({ item: p, addedAt: a.addedAt, fileIndex: a.fileIndex });
  });
  assignedArticles.forEach((e) => { articlesByMenu[e.menu].push(e); });

  return { menus, policyMenus, byMenu, articlesByMenu };
}

/* ── 홈 카드 렌더 ────────────────────────────────────────── */

/* home-cards.json 의 카드는 자체 link(주로 gov.kr) 를 갖는 큐레이션 카드다.
   다만 그 link 가 policies.json 의 sourceUrl 과 일치하고 그 정책에 detailUrl 이 있으면
   (=카테고리 카드와 동일한 정책을 가리키는 경우) 내부 링크로 바꿔준다. 그 외엔 link 그대로. */
function renderHomeCard(c, sourceUrlToDetailUrl) {
  const style = c.tagStyle ? String(c.tagStyle) : 'new';
  const href = sourceUrlToDetailUrl[c.link] || c.link;
  return (
    '            <a href="' + esc(href) + '" class="article-card">' +
    '<span class="art-tag tag-' + esc(style) + '">' + esc(c.tag) + '</span>' +
    '<h3 class="art-title">' + esc(c.title) + '</h3>' +
    '<p class="art-date">' + esc(c.date) + ' 업데이트</p>' +
    '</a>'
  );
}

function renderHomeSection(s, sourceUrlToDetailUrl) {
  const cards = (Array.isArray(s.cards) ? s.cards : []).slice();
  const sorted = cards
    .map((c, i) => ({ c, i }))
    .sort((a, b) => {
      const va = a.c.date ? String(a.c.date) : '';
      const vb = b.c.date ? String(b.c.date) : '';
      if (va && !vb) return -1;
      if (!va && vb) return 1;
      if (va !== vb) return va < vb ? 1 : -1;
      return a.i - b.i;
    })
    .map((x) => x.c);
  return (
    '    <section class="page-section articles-section">\n' +
    '      <div class="container">\n' +
    '        <div class="section-header-row">\n' +
    '          <h2 class="section-title">' + esc(s.title) + '</h2>\n' +
    '          <a href="' + esc(s.moreLink) + '" class="view-all-link">더보기 →</a>\n' +
    '        </div>\n' +
    '        <div class="articles-grid">\n' +
    sorted.map((c) => renderHomeCard(c, sourceUrlToDetailUrl)).join('\n') + '\n' +
    '        </div>\n' +
    '      </div>\n' +
    '    </section>'
  );
}

function renderHomeCardsInner(homeData, sourceUrlToDetailUrl) {
  const sections = (Array.isArray(homeData.sections) ? homeData.sections : [])
    .filter((s) => s.visible !== false);
  const blocks = sections.map((s) => renderHomeSection(s, sourceUrlToDetailUrl)).join('\n');
  return '  <div id="home-cards">\n' + blocks + '\n  </div>';
}

/* ── 파일 쓰기 (변경 없으면 skip) ───────────────────────── */

function writeIfChanged(file, nextText, report) {
  let prev = null;
  try {
    prev = fs.readFileSync(file, 'utf8');
  } catch (e) {
    fail('대상 파일을 읽을 수 없습니다: ' + file);
  }
  if (prev === nextText) {
    report.unchanged.push(path.relative(ROOT, file));
    return false;
  }
  fs.writeFileSync(file, nextText);
  report.written.push(path.relative(ROOT, file));
  return true;
}

/* ── 정책 상세 페이지 등급 검증 ─────────────────────────────── */

const SITE_URL = 'https://benefitson.org';

function loadPolicyNotes() {
  const file = path.join(DATA_DIR, 'policy-notes.json');
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    fail('policy-notes.json 파싱 실패: ' + e.message);
  }
}

/* &, <, >, " 이스케이프 후 줄바꿈을 <br>로. 정책 해설 문단(policy-notes.json)을
   .policy-note 블록으로 렌더할 때 쓴다. generate-policy-pages.js 의 textToHtml 과 동일 규칙. */
function textToHtml(v) {
  if (v == null) return '';
  return esc(v).replace(/\r\n|\r|\n/g, '<br>');
}

/* A등급 정책 해설 문단 배열 → .policy-note 블록. 비어 있으면 빈 문자열(C등급). */
function renderPolicyNoteBlock(paragraphs) {
  if (!Array.isArray(paragraphs) || !paragraphs.length) return '';
  return '<div class="policy-note">' +
    paragraphs.map((p) => '<p>' + textToHtml(p) + '</p>').join('\n            ') +
    '</div>';
}

/* A등급 정책 상세 페이지의 광고 블록 두 개.
   - POLICY_ADSENSE(본문 "어떻게 신청하나요" h2 바로 앞): 애드센스 in-article. 위아래 글과 40px 띄운다.
   - POLICY_AD(본문 끝): 애드핏만. 홈(index.html)·카테고리 페이지와 동일하게
     .adfit-slot 빈 div + adfit.js 스크립트 태그 방식(하드코딩 <ins> 아님). */
const ADSENSE_IN_ARTICLE_BLOCK =
  '<div style="margin:40px 0;text-align:center;">\n' +
  '              <ins class="adsbygoogle"\n' +
  '                   style="display:block; text-align:center;"\n' +
  '                   data-ad-layout="in-article"\n' +
  '                   data-ad-format="fluid"\n' +
  '                   data-ad-client="ca-pub-4871058922328451"\n' +
  '                   data-ad-slot="2985171819"></ins>\n' +
  '              <script>(adsbygoogle = window.adsbygoogle || []).push({});</script>\n' +
  '            </div>';
const ADFIT_SLOT_BLOCK =
  '<div class="adfit-slot"></div>\n' +
  '            <script src="/assets/js/adfit.js?v=20260914"></script>';

/* <head> 의 애드센스 라이브러리 스크립트. POLICY_ADSENSE(본문 <ins>)와 짝을 이룬다 — 이게 없으면
   본문의 <ins class="adsbygoogle"> 가 렌더되지 않는다. */
const ADSENSE_HEAD_SCRIPT =
  '<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-4871058922328451" crossorigin="anonymous"></script>';

/* pages/policy-*.html 164개를 순회하며 POLICY_NOTE/POLICY_ADSENSE/POLICY_AD 마커 사이를 채우고
   robots 메타를 등급에 맞게 써넣는다. "쓰기"가 끝난 뒤 validatePolicyDetailPages() /
   validateSitemapGrades() 가 그대로 결과를 검증한다.
   ★ CSV/gov24 등 저장소 밖 소스에 의존하지 않는다 — 오직 policy-notes.json 과
   이미 존재하는 HTML 파일(마커)만 본다. generate-policy-pages.js 를 실행하지 않아도 된다. */
function renderPolicyPages(report) {
  const notes = loadPolicyNotes();
  if (!fs.existsSync(PAGES_DIR)) return [];
  const files = fs.readdirSync(PAGES_DIR).filter((f) => /^policy-.+\.html$/.test(f)).sort();
  const missingNote = [];
  const missingAdsense = [];
  const missingAd = [];
  const missingAdsenseHead = [];
  const pageIds = [];

  files.forEach((f) => {
    const id = f.slice('policy-'.length, -'.html'.length);
    pageIds.push(id);
    const isA = Object.prototype.hasOwnProperty.call(notes, id);
    const file = path.join(PAGES_DIR, f);
    const raw = fs.readFileSync(file, 'utf8');
    const eol = detectEol(raw);
    let work = raw.split('\r\n').join('\n');

    const noteInner = isA ? renderPolicyNoteBlock(notes[id]) : '';
    const afterNote = replaceBetweenMarkers(work, 'POLICY_NOTE', noteInner ? '          ' + noteInner : '');
    if (afterNote === null) { missingNote.push(f); return; }
    work = afterNote;

    const adsenseInner = isA ? ADSENSE_IN_ARTICLE_BLOCK : '';
    const afterAdsense = replaceBetweenMarkers(work, 'POLICY_ADSENSE', adsenseInner ? '            ' + adsenseInner : '');
    if (afterAdsense === null) { missingAdsense.push(f); return; }
    work = afterAdsense;

    const adInner = isA ? ADFIT_SLOT_BLOCK : '';
    const afterAd = replaceBetweenMarkers(work, 'POLICY_AD', adInner ? '            ' + adInner : '');
    if (afterAd === null) { missingAd.push(f); return; }
    work = afterAd;

    // <head> 의 애드센스 라이브러리 스크립트(adsbygoogle.js)도 등급에 따라 있어야/없어야 한다.
    // POLICY_ADSENSE 마커(본문 광고 단위)만 채우고 이 태그를 빼먹으면, 본문의 <ins class="adsbygoogle">
    // 가 라이브러리 없이 렌더돼 광고가 실제로는 뜨지 않는다.
    const adsenseHeadInner = isA ? ADSENSE_HEAD_SCRIPT : '';
    const afterAdsenseHead = replaceBetweenMarkers(work, 'POLICY_ADSENSE_HEAD', adsenseHeadInner ? '  ' + adsenseHeadInner : '');
    if (afterAdsenseHead === null) { missingAdsenseHead.push(f); return; }
    work = afterAdsenseHead;

    const robotsContent = isA ? 'index,follow' : 'noindex,follow';
    work = work.replace(/<meta name="robots" content="[^"]*">/, '<meta name="robots" content="' + robotsContent + '">');

    const nextText = eol === '\r\n' ? work.split('\n').join('\r\n') : work;
    writeIfChanged(file, nextText, report);
  });

  if (missingNote.length || missingAdsense.length || missingAd.length || missingAdsenseHead.length) {
    const parts = [];
    if (missingNote.length) parts.push('POLICY_NOTE 마커 없음 (' + missingNote.length + '건):\n  - ' + missingNote.join('\n  - '));
    if (missingAdsense.length) parts.push('POLICY_ADSENSE 마커 없음 (' + missingAdsense.length + '건):\n  - ' + missingAdsense.join('\n  - '));
    if (missingAd.length) parts.push('POLICY_AD 마커 없음 (' + missingAd.length + '건):\n  - ' + missingAd.join('\n  - '));
    if (missingAdsenseHead.length) parts.push('POLICY_ADSENSE_HEAD 마커 없음 (' + missingAdsenseHead.length + '건):\n  - ' + missingAdsenseHead.join('\n  - '));
    fail(parts.join('\n'));
  }

  return pageIds;
}

/* 등급 가드 — renderPolicyPages() 가 쓰기 전에 실행한다.
   (1) 지금 robots 가 index,follow 인 페이지가 이번 빌드에서 C등급이 되면 위반(ALLOWED_DEMOTIONS 제외).
   (2) policy-notes.json 의 키마다 pages/policy-{키}.html 이 실제로 있어야 한다(오타 키 방지). */
function checkPolicyGradeGuard(report) {
  const notes = loadPolicyNotes();
  const violations = [];
  const files = fs.existsSync(PAGES_DIR)
    ? fs.readdirSync(PAGES_DIR).filter((f) => /^policy-.+\.html$/.test(f))
    : [];
  const pageIdSet = new Set(files.map((f) => f.slice('policy-'.length, -'.html'.length)));

  const demoted = [];
  files.forEach((f) => {
    const id = f.slice('policy-'.length, -'.html'.length);
    const raw = fs.readFileSync(path.join(PAGES_DIR, f), 'utf8');
    const m = raw.match(/<meta name="robots" content="([^"]*)">/);
    if (!m || m[1] !== 'index,follow') return;
    if (Object.prototype.hasOwnProperty.call(notes, id)) return;
    demoted.push(id);
    if (ALLOWED_DEMOTIONS.indexOf(id) === -1) {
      violations.push({ id, reason: id + ' 강등 — 현재 A등급(index,follow)인데 policy-notes.json 에 키가 없음. ' +
        '의도한 강등이면 ALLOWED_DEMOTIONS 에 추가' });
    }
  });

  const unusedAllowed = ALLOWED_DEMOTIONS.filter((id) => demoted.indexOf(id) === -1);
  if (unusedAllowed.length) {
    violations.push({ id: null, reason: 'ALLOWED_DEMOTIONS에 쓰이지 않는 ID가 남아 있습니다: ' + unusedAllowed.join(', ') +
      ' (이미 C등급이거나 policy-notes.json 에 키가 있음 — 목록에서 지우세요)' });
  }

  Object.keys(notes).forEach((id) => {
    if (!pageIdSet.has(id)) {
      violations.push({ id, reason: id + ' 키 무효 — pages/policy-' + id + '.html 이 없음 (키 오타?)' });
    }
  });

  console.log('\n[build-pages] 등급 가드 ④');
  console.log('  A등급 ' + Object.keys(notes).length + '건, 강등 ' + demoted.length + '건');
  report.gradeGuard = { aCount: Object.keys(notes).length, demoted, violated: violations.length };
  return violations;
}

/* sitemap.xml 의 policy- URL 을 A등급(policy-notes.json 에 해설이 있는 서비스ID)만 남도록 동기화.
   이미 등록돼 있던 항목은 원래 줄(= lastmod 포함)을 그대로 유지하고, 새로 A등급이 된 것만
   오늘 날짜로 추가한다 — 한 건 승격할 때마다 무관한 기존 항목들의 lastmod 가 같이 바뀌는
   잡음을 막기 위함(구 generate-policy-pages.js 의 syncSitemapPolicyEntries 는 매번 전체를 오늘 날짜로 재작성했다). */
function renderSitemapPolicyEntries(pageIds, report) {
  const sitemapFile = path.join(ROOT, 'sitemap.xml');
  if (!fs.existsSync(sitemapFile)) return;
  const notes = loadPolicyNotes();
  const raw = fs.readFileSync(sitemapFile, 'utf8');
  const eol = detectEol(raw);
  const work = raw.split('\r\n').join('\n');

  const urlLineRe = /  <url><loc>https:\/\/benefitson\.org\/pages\/policy-([^<]+)<\/loc>[^\n]*<\/url>\n/g;
  const existing = [];
  let m;
  while ((m = urlLineRe.exec(work)) !== null) {
    existing.push({ id: m[1], line: m[0] });
  }

  const aIdSet = new Set(pageIds.filter((id) => Object.prototype.hasOwnProperty.call(notes, id)));
  const keptIds = new Set();
  const keptLines = existing.filter((e) => aIdSet.has(e.id)).map((e) => { keptIds.add(e.id); return e.line; });

  const today = new Date().toISOString().slice(0, 10);
  const newLines = pageIds
    .filter((id) => aIdSet.has(id) && !keptIds.has(id))
    .map((id) => '  <url><loc>' + SITE_URL + '/pages/policy-' + id + '</loc><lastmod>' + today +
      '</lastmod><changefreq>monthly</changefreq><priority>0.7</priority></url>\n');

  const allLines = keptLines.concat(newLines).join('');
  const stripped = work.replace(/  <url><loc>https:\/\/benefitson\.org\/pages\/policy-[^<]+<\/loc>[^\n]*<\/url>\n/g, '');
  const next = stripped.replace('</urlset>', allLines + '</urlset>');
  const nextText = eol === '\r\n' ? next.split('\n').join('\r\n') : next;
  writeIfChanged(sitemapFile, nextText, report);
}

const ADSENSE_PATTERN = /adsbygoogle|google-adsense-account|pagead2\.googlesyndication\.com/;
const ADFIT_PATTERN = /kakao_ad_area|ba\.min\.js|DAN-|adfit-slot|adfit\.js/;

function validatePolicyDetailPages() {
  const notes = loadPolicyNotes();
  if (!fs.existsSync(PAGES_DIR)) return;
  const files = fs.readdirSync(PAGES_DIR).filter((f) => /^policy-.+\.html$/.test(f));
  const badAds = [];
  const badIndex = [];
  const badAdfit = [];
  files.forEach((f) => {
    const id = f.slice('policy-'.length, -'.html'.length);
    const isA = Object.prototype.hasOwnProperty.call(notes, id);
    const html = fs.readFileSync(path.join(PAGES_DIR, f), 'utf8');
    if (!isA && ADSENSE_PATTERN.test(html)) badAds.push(f);
    if (!isA && !/<meta name="robots" content="noindex/.test(html)) badIndex.push(f);
    if (!isA && ADFIT_PATTERN.test(html)) badAdfit.push(f);
  });
  if (badAds.length) {
    fail('A등급이 아닌 정책 상세 페이지에 애드센스 블록/스크립트가 있습니다 (' + badAds.length + '건):\n  - ' +
      badAds.join('\n  - '));
  }
  if (badIndex.length) {
    fail('A등급이 아닌 정책 상세 페이지에 noindex 메타가 없습니다 (' + badIndex.length + '건):\n  - ' +
      badIndex.join('\n  - '));
  }
  if (badAdfit.length) {
    fail('A등급이 아닌 정책 상세 페이지에 애드핏(kakao_ad_area/ba.min.js/DAN-) 이 있습니다 (' + badAdfit.length + '건):\n  - ' +
      badAdfit.join('\n  - '));
  }
}

function validateSitemapGrades() {
  const sitemapFile = path.join(ROOT, 'sitemap.xml');
  if (!fs.existsSync(sitemapFile)) return;
  const notes = loadPolicyNotes();
  const xml = fs.readFileSync(sitemapFile, 'utf8');
  const locs = Array.from(xml.matchAll(/<loc>([^<]+)<\/loc>/g)).map((m) => m[1]);
  const bad = [];
  locs.forEach((loc) => {
    const m = loc.match(/\/pages\/policy-(.+)$/);
    if (!m) return;
    const id = m[1];
    if (!Object.prototype.hasOwnProperty.call(notes, id)) bad.push(loc);
  });
  if (bad.length) {
    fail('sitemap.xml 에 A등급이 아닌 정책 상세 페이지가 등록되어 있습니다 (' + bad.length + '건):\n  - ' +
      bad.join('\n  - '));
  }
}

/* 정책 id 가 A등급 상세 페이지(policy-notes.json 에 키가 있음)인지 */
function isGradeAId(id, notes) {
  return Object.prototype.hasOwnProperty.call(notes, id);
}

/* 메뉴 카드 링크 가드(규칙 기반) — 카테고리 페이지 파일을 디스크에서 다시 읽어(re-read) 확인한다.
   코드 경로 재사용이 아니라 최종 산출물을 독립적으로 다시 검사한다. 위반이 있으면 빌드 실패.
   ① 주 링크(.pl-link)는 (가) A등급 정책 상세 policy-<id>(policy-notes.json 에 있음) (나) 실제로 있는 article-* 파일
      (다) https:// 로 시작하는 .go.kr 공식 도메인 중 하나
   ② 주 링크가 C등급(복사형) 정책 페이지면 실패
   ③ detailUrl 유무와 주 링크 종류가 어긋나면 실패(내부 ↔ detailUrl 있음, 외부 ↔ detailUrl 없음)
   ④ 보조 링크(.pl-link-sub): detailUrl 이 있으면 공식 사이트(sourceUrl), 없으면 policy-article-links.json 의 정리글만
   내부/외부 개수는 실패 조건이 아니라 로그로만 출력한다. */
function validateCategoryCardLinks(policyMenus, byMenu, articleLinks, views, today) {
  const notes = loadPolicyNotes();
  let totalInternal = 0;
  let totalExternal = 0;
  let totalSub = 0;
  const errors = [];

  function checkExternal(where, tagAttrs, href, expectUrl) {
    if (!OFFICIAL_URL_RE.test(href)) errors.push(where + ': 외부 링크가 공식 도메인(https://….go.kr 또는 www.gov.kr)이 아님 — ' + href);
    if (href !== esc(expectUrl)) errors.push(where + ': 외부 링크가 sourceUrl 과 다름 — ' + href);
    if (!/target="_blank"/.test(tagAttrs)) errors.push(where + ': 외부 링크에 target="_blank" 없음');
    const relM = tagAttrs.match(/rel="([^"]*)"/);
    if (!relM || !/\bnoopener\b/.test(relM[1]) || !/\bnofollow\b/.test(relM[1])) errors.push(where + ': 외부 링크에 rel="noopener nofollow" 없음');
  }

  function checkInternal(where, tagAttrs, href) {
    if (/target="_blank"/.test(tagAttrs)) errors.push(where + ': 내부 링크에 target="_blank" 가 있음');
    const pm = href.match(/^policy-(.+)$/);
    if (pm) {
      if (!isGradeAId(pm[1], notes)) errors.push(where + ': C등급(복사형) 정책 페이지로 링크 — ' + href);
      else if (!fs.existsSync(path.join(PAGES_DIR, href + '.html'))) errors.push(where + ': 링크한 파일이 없음 — ' + href + '.html');
    } else if (/^article-[a-z0-9-]+$/.test(href)) {
      if (!fs.existsSync(path.join(PAGES_DIR, href + '.html'))) errors.push(where + ': 링크한 정리글 파일이 없음 — ' + href + '.html');
    } else {
      errors.push(where + ': 허용되지 않은 내부 링크 — ' + href + ' (A등급 policy-<id> 또는 article-* 만)');
    }
  }

  policyMenus.forEach((m) => {
    const pageFile = m.slug + '.html';
    const file = path.join(PAGES_DIR, pageFile);
    if (!fs.existsSync(file)) return;
    const html = fs.readFileSync(file, 'utf8');
    const sorted = orderMenuPolicies(byMenu[m.name], views, today).map((e) => e.item);
    const cards = html.split('<div class="pl-card"').slice(1);

    if (cards.length !== sorted.length) {
      fail(pageFile + ' 의 정책 카드 수(' + cards.length + ')가 정책 수(' + sorted.length + ')와 다릅니다.');
    }

    sorted.forEach((p, i) => {
      const where = pageFile + ' "' + p.title + '"';
      const card = cards[i] || '';
      const mainTags = Array.from(card.matchAll(/<a class="pl-link"([^>]*)>/g)).map((x) => x[1]);
      const subTags = Array.from(card.matchAll(/<a class="pl-link-sub"([^>]*)>/g)).map((x) => x[1]);
      if (mainTags.length !== 1) { errors.push(where + ': 주 링크(.pl-link)가 ' + mainTags.length + '개'); return; }
      if (subTags.length > 1) errors.push(where + ': 보조 링크(.pl-link-sub)가 ' + subTags.length + '개');

      const attrs = mainTags[0];
      const hrefM = attrs.match(/href="([^"]*)"/);
      const href = hrefM ? hrefM[1] : '';
      const isInternal = href !== '' && !/^https?:\/\//.test(href);

      if (isInternal) {
        totalInternal++;
        if (!p.detailUrl) errors.push(where + ': detailUrl 이 없는데 주 링크가 내부 링크');
        else if (href !== p.detailUrl.replace(/^pages\//, '')) errors.push(where + ': 주 링크가 detailUrl 과 다름 — ' + href);
        checkInternal(where + ' 주 링크', attrs, href);
      } else {
        totalExternal++;
        if (p.detailUrl) errors.push(where + ': detailUrl 이 있는데 주 링크가 외부 링크');
        checkExternal(where + ' 주 링크', attrs, href, p.sourceUrl);
      }

      const sub = subTags[0];
      const subHrefM = sub ? sub.match(/href="([^"]*)"/) : null;
      const subHref = subHrefM ? subHrefM[1] : '';
      if (p.detailUrl) {
        if (!sub) errors.push(where + ': 보조 링크("공식 사이트 ↗")가 없음');
        else checkExternal(where + ' 보조 링크', sub, subHref, p.sourceUrl);
      } else if (articleLinks[p.id]) {
        if (!sub) errors.push(where + ': 매핑된 정리글(' + articleLinks[p.id] + ') 보조 링크가 없음');
        else if (subHref !== articleLinks[p.id]) errors.push(where + ': 보조 링크가 매핑과 다름 — ' + subHref);
        else checkInternal(where + ' 보조 링크', sub, subHref);
      } else if (sub) {
        errors.push(where + ': 매핑이 없는데 보조 링크가 있음 — ' + subHref);
      }
      if (sub) totalSub++;
    });
  });

  if (errors.length) {
    fail('메뉴 카드 링크 가드 실패 (' + errors.length + '건):\n  - ' + errors.join('\n  - '));
  }
  console.log('[build-pages] 카드 링크 검증 통과(규칙): 주 링크 내부 ' + totalInternal + ' · 외부 ' + totalExternal + ' · 보조 링크 ' + totalSub);
}

/* 복사형(C등급) 정책 페이지 링크 금지 — pages/policy-*.html 을 뺀 모든 .html(홈·메뉴·정리글·계산기·도구·정리글 모음·
   업데이트 기록 등)에서 C등급 정책 페이지(pages/policy-<id>.html 이 있고 policy-notes.json 에 키가 없음)로 가는 링크가
   하나라도 있으면 빌드 실패. data/policies.json 의 detailUrl 도 같은 규칙으로 본다(자가진단 결과 링크). */
function validateNoCGradeLinks(policies) {
  const notes = loadPolicyNotes();
  const cIds = new Set(fs.readdirSync(PAGES_DIR)
    .filter((f) => /^policy-.+\.html$/.test(f))
    .map((f) => f.slice('policy-'.length, -'.html'.length))
    .filter((id) => !isGradeAId(id, notes)));
  const bad = [];

  policies.forEach((p) => {
    const m = p.detailUrl && p.detailUrl.match(/^pages\/policy-(.+)$/);
    if (m && cIds.has(m[1])) bad.push('data/policies.json "' + p.title + '" detailUrl → ' + p.detailUrl);
  });

  const files = [];
  (function walk(dir) {
    fs.readdirSync(dir, { withFileTypes: true }).forEach((d) => {
      if (d.name === '.git' || d.name === 'node_modules') return;
      const full = path.join(dir, d.name);
      if (d.isDirectory()) walk(full);
      else if (d.name.endsWith('.html')) files.push(full);
    });
  })(ROOT);

  let scanned = 0;
  files.forEach((full) => {
    const rel = path.relative(ROOT, full).split(path.sep).join('/');
    if (/^pages\/policy-[^/]+\.html$/.test(rel)) return;
    scanned++;
    const html = fs.readFileSync(full, 'utf8');
    Array.from(html.matchAll(/href="([^"]*?policy-([0-9A-Za-z]+))(?:\.html)?(?=["#?])/g)).forEach((x) => {
      if (cIds.has(x[2])) bad.push(rel + ' → ' + x[1]);
    });
  });

  if (bad.length) {
    fail('복사형(C등급) 정책 페이지로 가는 링크가 있습니다 (' + bad.length + '건) — 공식 사이트(sourceUrl)로 바꾸세요:\n  - ' + bad.join('\n  - '));
  }
  console.log('[build-pages] C등급 정책 페이지 링크 가드 통과: 페이지 ' + scanned + '개, C등급 ' + cIds.size + '건 링크 0');
}

/* data/policy-article-links.json — { "<정책 id>": "article-<이름>" }. 키는 실제 정책 id 이고 detailUrl 이 없는 정책이어야 하며,
   값은 실제로 있는 pages/article-*.html 이어야 한다. 틀리면 빌드 실패. */
function loadPolicyArticleLinks(policies) {
  const data = readJson(POLICY_ARTICLE_LINKS_FILE);
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(POLICY_ARTICLE_LINKS_FILE + ' 는 { "정책 id": "article-이름" } 객체여야 합니다.');
  const byId = {};
  policies.forEach((p) => { byId[p.id] = p; });
  const errors = [];
  Object.keys(data).forEach((id) => {
    const slug = data[id];
    if (!byId[id]) errors.push(id + ': policies.json 에 없는 정책 id');
    else if (byId[id].detailUrl) errors.push(id + ': detailUrl 이 있는 정책(' + byId[id].detailUrl + ')은 매핑에 넣지 않습니다');
    if (typeof slug !== 'string' || !/^article-[a-z0-9-]+$/.test(slug)) errors.push(id + ': 값 "' + slug + '" 는 article-<이름> 형식이어야 함');
    else if (!fs.existsSync(path.join(PAGES_DIR, slug + '.html'))) errors.push(id + ': pages/' + slug + '.html 파일이 없음');
  });
  if (errors.length) fail(POLICY_ARTICLE_LINKS_FILE + ' 검증 실패 (' + errors.length + '건):\n  - ' + errors.join('\n  - '));
  return data;
}

/* 정리글 하단 "관련 지원 정책" (AUTOGEN:RELATED_POLICIES). 정리글에 연결된 정책 = detailUrl 이 그 글인 정책 +
   policy-article-links.json 에서 그 글을 가리키는 정책. 정리글과 같은 메뉴가 먼저, 그다음 배정표(menu-assignment.json) 순서로
   최대 RELATED_POLICIES_MAX 개. 링크는 A등급이면 내부 상세 페이지, 아니면 공식 사이트 ↗. 0개면 섹션을 출력하지 않는다. */
function relatedPoliciesFor(slug, articleMenu, policies, articleLinks, policyOrder) {
  return policies
    .filter((p) => p.detailUrl === 'pages/' + slug || articleLinks[p.id] === slug)
    .sort((a, b) => {
      const sa = policyOrder[a.id].menu === articleMenu ? 0 : 1;
      const sb = policyOrder[b.id].menu === articleMenu ? 0 : 1;
      return sa !== sb ? sa - sb : policyOrder[a.id].fileIndex - policyOrder[b.id].fileIndex;
    })
    .slice(0, RELATED_POLICIES_MAX);
}

function renderRelatedPoliciesInner(list, notes) {
  if (!list.length) return '';
  const items = list.map((p) => {
    const m = p.detailUrl && p.detailUrl.match(/^pages\/(policy-(.+))$/);
    const link = m && isGradeAId(m[2], notes)
      ? '<a href="' + esc(m[1]) + '">' + esc(p.title) + '</a>'
      : '<a href="' + esc(p.sourceUrl) + '" target="_blank" rel="noopener nofollow">' + esc(p.title) + ' ↗</a>';
    const deadline = p.deadline ? '<span class="related-policy-deadline">' + esc(formatDeadline(p.deadline).text) + '</span>' : '';
    return '                <li>' + link + deadline + '</li>';
  });
  return (
    '            <section class="related-policies">\n' +
    '              <h2>관련 지원 정책</h2>\n' +
    '              <ul class="related-policy-list">\n' +
    items.join('\n') + '\n' +
    '              </ul>\n' +
    '            </section>'
  );
}

function renderRelatedPoliciesPages(allArticles, policies, articleLinks, policyOrder, report) {
  const notes = loadPolicyNotes();
  const missing = [];
  const counts = {};
  allArticles.forEach((a) => {
    const file = path.join(PAGES_DIR, a.slug + '.html');
    const raw = fs.readFileSync(file, 'utf8');
    const eol = detectEol(raw);
    const list = relatedPoliciesFor(a.slug, a.menu, policies, articleLinks, policyOrder);
    const next = replaceBetweenMarkers(raw.split('\r\n').join('\n'), 'RELATED_POLICIES', renderRelatedPoliciesInner(list, notes));
    if (next === null) { missing.push(a.slug + '.html'); return; }
    list.forEach((p) => {
      if (!(/^pages\/policy-/.test(p.detailUrl || '')) && !OFFICIAL_URL_RE.test(p.sourceUrl)) {
        fail(a.slug + '.html 관련 지원 정책 "' + p.title + '" 의 sourceUrl 이 공식 도메인(https://….go.kr 또는 www.gov.kr)이 아님: ' + p.sourceUrl);
      }
    });
    counts[a.slug] = list.length;
    writeIfChanged(file, eol === '\r\n' ? next.split('\n').join('\r\n') : next, report);
  });
  if (missing.length) fail('AUTOGEN:RELATED_POLICIES 마커 없음 (' + missing.length + '건):\n  - ' + missing.join('\n  - '));
  const withList = Object.keys(counts).filter((s) => counts[s] > 0);
  console.log('[build-pages] 정리글 관련 지원 정책: ' + allArticles.length + '개 중 ' + withList.length + '개에 표시 (' +
    withList.map((s) => s.replace(/^article-/, '') + ' ' + counts[s]).join(', ') + ')');
  report.relatedPolicyCounts = counts;
}

/* 도구 전용 탭 가드 — TOOL_TAB_ALLOW 의 페이지 본문(모바일 메뉴 </nav> 이후 ~ <footer 앞)의 모든 href 와
   (소상공인) data/resources.json 의 url/fileUrl 이 허용 목록에 맞는지 본다. 위반이 있으면 빌드 실패. */
function validateToolTabs() {
  const violations = [];
  Object.keys(TOOL_TAB_ALLOW).forEach((pageFile) => {
    const allow = TOOL_TAB_ALLOW[pageFile];
    const ok = (href) => allow.some((re) => re.test(href));
    const file = path.join(PAGES_DIR, pageFile);
    if (!fs.existsSync(file)) { violations.push(pageFile + ': 파일 없음'); return; }
    const html = fs.readFileSync(file, 'utf8');
    const navEnd = html.indexOf('</nav>', html.indexOf('<nav class="mobile-menu"'));
    const footerStart = html.indexOf('<footer');
    if (navEnd === -1 || footerStart === -1) { violations.push(pageFile + ': 본문 범위(mobile-menu ~ footer)를 찾지 못함'); return; }
    const body = html.slice(navEnd, footerStart);
    Array.from(body.matchAll(/href="([^"]*)"/g)).forEach((x) => {
      if (!ok(x[1])) violations.push(pageFile + ' 본문 링크: ' + x[1]);
    });
    if (pageFile === 'small-business.html') {
      const res = readJson('resources.json');
      (Array.isArray(res.resources) ? res.resources : []).forEach((r) => {
        ['url', 'fileUrl'].forEach((k) => {
          if (r[k] && !ok(r[k])) violations.push('data/resources.json (' + (r.id || r.title) + ') ' + k + ': ' + r[k]);
        });
      });
    }
  });
  if (violations.length) {
    fail('도구 전용 탭(계산기·소상공인)에 허용되지 않은 링크가 있습니다 (' + violations.length + '건) — ' +
      '정책·일반 글은 넣지 않습니다. 새 도구라면 TOOL_TAB_ALLOW 를 고치세요:\n  - ' + violations.join('\n  - '));
  }
  console.log('[build-pages] 도구 전용 탭 가드 통과 (' + Object.keys(TOOL_TAB_ALLOW).join(', ') + ')');
}

/* pages/tools/delivery-fee-calc/script.js 의 PLATFORM_RATES 와
   pages/tools/profit-drop-diagnosis/engine/fee-calc.js 의 DELIVERY_RATES 는
   같은 배달앱 수수료율을 각자 들고 있다(둘 다 <script src> 로만 로드되는 무빌드 도구라 import 공유 불가).
   한쪽만 고쳤을 때 드리프트가 생기지 않도록, 두 파일에서 배민/쿠팡이츠/요기요의
   brokerage·payment 값을 파싱해 비교한다. */
function parseDeliveryRateBlock(text, blockRegex) {
  const m = text.match(blockRegex);
  if (!m) return null;
  const block = m[0];
  const out = {};
  const entryRe = /(\w+):\s*\{[^}]*?brokerage:\s*([\d.]+)[^}]*?payment:\s*([\d.]+)[^}]*?\}/g;
  let em;
  while ((em = entryRe.exec(block))) {
    out[em[1]] = { brokerage: Number(em[2]), payment: Number(em[3]) };
  }
  return out;
}

function validateDeliveryFeeRatesMatch() {
  const scriptFile = path.join(PAGES_DIR, 'tools', 'delivery-fee-calc', 'script.js');
  const feeCalcFile = path.join(PAGES_DIR, 'tools', 'profit-drop-diagnosis', 'engine', 'fee-calc.js');
  if (!fs.existsSync(scriptFile) || !fs.existsSync(feeCalcFile)) return;

  const scriptRates = parseDeliveryRateBlock(fs.readFileSync(scriptFile, 'utf8'), /const PLATFORM_RATES = \{[\s\S]*?\n\};/);
  const feeCalcRates = parseDeliveryRateBlock(fs.readFileSync(feeCalcFile, 'utf8'), /export const DELIVERY_RATES = \{[\s\S]*?\n\};/);

  if (!scriptRates || !feeCalcRates) {
    fail('배달 수수료율 드리프트 가드: PLATFORM_RATES 또는 DELIVERY_RATES 를 파싱하지 못했습니다. 두 파일의 상수 선언 형태가 바뀌었는지 확인하세요.');
  }

  const diffs = [];
  ['baemin', 'coupangeats', 'yogiyo'].forEach((key) => {
    const a = scriptRates[key];
    const b = feeCalcRates[key];
    if (!a || !b) { diffs.push(key + ': 한쪽 파일에만 존재합니다.'); return; }
    if (a.brokerage !== b.brokerage || a.payment !== b.payment) {
      diffs.push(key + ': delivery-fee-calc(중개 ' + a.brokerage + '% · 결제 ' + a.payment +
        '%) vs profit-drop-diagnosis(중개 ' + b.brokerage + '% · 결제 ' + b.payment + '%)');
    }
  });

  if (diffs.length) {
    fail('pages/tools/delivery-fee-calc/script.js 의 PLATFORM_RATES 와 ' +
      'pages/tools/profit-drop-diagnosis/engine/fee-calc.js 의 DELIVERY_RATES 가 다릅니다 (' + diffs.length + '건):\n  - ' +
      diffs.join('\n  - '));
  }

  console.log('[build-pages] 배달 수수료율 드리프트 가드 통과 (배민/쿠팡이츠/요기요)');
}

/* ── policy-deps 린트 (경고 전용 — 파일을 쓰지 않는 읽기 전용 검사) ──────
   pages/*.html 안의 <!-- policy-deps: alias:dot.path, ... --> 주석이 선언한 정책 값이
   실제로 그 페이지 본문 어딘가에 사람이 읽을 수 있는 표기로 남아있는지 검사한다.
   본문을 치환하지 않으므로(=값을 하나로 정하지 않으므로) "마커 바깥은 건드리지 않는다"
   불변식과 충돌하지 않는다. fs.writeFileSync/writeIfChanged를 호출하지 않는다 — 어떤
   파일도 이 함수로 인해 바뀌지 않는다. 위반이 있어도 fail()을 부르지 않고 console.warn만
   한다(하드 실패 전환은 이 경고 결과를 검토한 뒤 별도로 결정).
   ★ 정책 JSON이 여러 개(constants/income-tax/youth-deposit/retirement-pay/parental-leave)라 별칭
     접두사로 어느 파일인지 명시한다. income-tax-policy.json과
     retirement-pay-net-calculator-policy.json은 둘 다 최상위 키 "localIncomeTax"를
     쓰고, youth-deposit-policy.json과 retirement-pay 정책은 둘 다 "eligibility"를
     쓴다 — 파일 순서대로 탐색하는 방식이었다면 이런 이름 충돌에서 엉뚱한 파일의 값을
     조용히 골랐을 수 있어 접두사 방식을 택했다. */
const POLICY_FILE_ALIASES = {
  'constants': 'constants.json',
  'income-tax': 'income-tax-policy.json',
  'year-end-tax': 'year-end-tax-policy.json',
  'withholding-tax': 'withholding-tax-table.json',
  'youth-deposit': 'youth-deposit-policy.json',
  'retirement-pay': 'retirement-pay-net-calculator-policy.json',
  'parental-leave': 'parental-leave-policy.json',
  'employer-insurance': 'employer-insurance-policy.json',
};

function getDeep(obj, dotPath) {
  if (!dotPath) return undefined;
  return dotPath.split('.').reduce((acc, key) => (acc != null && acc[key] !== undefined ? acc[key] : undefined), obj);
}

/* 통화성 숫자의 허용 표기 후보. 콤마 표기나 "만" 표기가 실제로 붙은 것만 반환한다 —
   맨 숫자(raw)와 동일한 문자열은 오탐 방지를 위해 절대 포함하지 않는다.
   정수가 아니면(예: 세율 0.0475) 통화 표기 자체가 의미 없으므로 후보를 내지 않는다 —
   toLocaleString이 소수점을 반올림한 값("0.048" 등)이 우연히 다른 문맥과 매칭되는
   오탐을 막기 위함. 그런 값은 percentCandidates 쪽에서만 판단한다. */
function currencyCandidates(num) {
  if (!Number.isInteger(num)) return [];
  const candidates = [];
  const raw = String(num);
  const comma = num.toLocaleString('ko-KR');
  if (comma !== raw) candidates.push(comma);
  if (num >= 100000000) {
    // 억 단위. "만" 자리 나머지만 다룬다 — 현재 정책 데이터에 억 단위 값 중
    // 만 단위 미만 자투리(원)가 있는 값이 없어, 그 경우는 다루지 않는다.
    const eok = Math.floor(num / 100000000);
    const manRest = Math.floor((num % 100000000) / 10000);
    const eokStr = eok.toLocaleString('ko-KR') + '억';
    if (manRest === 0) {
      candidates.push(eokStr, eokStr + '원');
    } else {
      const manStr = manRest.toLocaleString('ko-KR') + '만';
      candidates.push(eokStr + ' ' + manStr, eokStr + manStr);
    }
  } else if (num >= 10000) {
    const man = Math.floor(num / 10000);
    const rest = num % 10000;
    const manStr = man.toLocaleString('ko-KR') + '만';
    if (rest === 0) {
      candidates.push(manStr, manStr + '원');
    } else {
      const restStr = rest.toLocaleString('ko-KR');
      candidates.push(manStr + ' ' + restStr, manStr + restStr);
    }
  }
  return candidates;
}

/* 비율의 허용 표기 후보. % 기호가 붙은 것만 반환한다 — 맨 숫자 단독 매칭은 절대
   인정하지 않는다. 값이 이미 정수 비율(예: 32)인 경우와, 0~1 사이 소수 비율(예:
   0.0475)인 경우 둘 다 대응하기 위해 두 표기를 모두 후보로 낸다. */
function percentCandidates(num) {
  const candidates = [num + '%'];
  const scaled = Number((num * 100).toPrecision(12));
  if (scaled !== num) {
    candidates.push(scaled + '%');
    // 고시 표기처럼 끝자리 0을 살려 쓴 경우(13.90%, 1.0%)도 같은 값으로 본다.
    [1, 2].forEach((d) => { if (Number(scaled.toFixed(d)) === scaled) candidates.push(scaled.toFixed(d) + '%'); });
  }
  return candidates;
}

/* 값 하나의 "허용 표기 후보" 전체를 생성한다. 문자열 값(예: "2.1%")은 이미 사람이
   포맷해 둔 것이므로 그대로 유일한 후보로 쓴다. */
function generateCandidates(value) {
  if (typeof value === 'string') return [value];
  if (typeof value !== 'number' || !isFinite(value)) return [];
  return Array.from(new Set([...currencyCandidates(value), ...percentCandidates(value)]));
}

/* 예기치 못하게 배포가 막히면 이 한 줄만 false로 바꿔 즉시 경고 모드로 되돌릴 수 있다.
   ①(policy-deps 선언 키 존재)·②(파생값 불변식) 검사에만 적용된다 — ③(head 드리프트 스캔)은
   아직 휴리스틱이 검증되지 않아 이 스위치와 무관하게 항상 경고만 낸다. */
const LINT_HARD_FAIL = true;

/* pages/*.html 안의 <!-- policy-deps: alias:dot.path, ... --> 주석이 선언한 정책 값이
   실제로 그 페이지 본문 어딘가에 사람이 읽을 수 있는 표기로 남아있는지 검사한다(①).
   본문을 치환하지 않으므로(=값을 하나로 정하지 않으므로) "마커 바깥은 건드리지 않는다"
   불변식과 충돌하지 않는다. fs.writeFileSync/writeIfChanged를 호출하지 않는다 — 어떤
   파일도 이 함수로 인해 바뀌지 않는다. 위반 목록만 반환하고, fail() 호출 여부는
   main()이 ②(불변식) 위반과 합쳐서 한 번에 결정한다(0단계 (가) 참고). */
function lintPolicyDeps(report) {
  if (!fs.existsSync(PAGES_DIR)) return [];
  const files = fs.readdirSync(PAGES_DIR).filter((f) => f.endsWith('.html')).sort();
  const policyCache = {};
  function loadPolicyFile(alias) {
    if (Object.prototype.hasOwnProperty.call(policyCache, alias)) return policyCache[alias];
    const filename = POLICY_FILE_ALIASES[alias];
    if (!filename) { policyCache[alias] = null; return null; }
    try {
      policyCache[alias] = JSON.parse(fs.readFileSync(path.join(DATA_DIR, filename), 'utf8'));
    } catch (e) {
      policyCache[alias] = null;
    }
    return policyCache[alias];
  }

  const passes = [];
  const violations = [];

  files.forEach((f) => {
    const raw = fs.readFileSync(path.join(PAGES_DIR, f), 'utf8'); // 읽기만 함 — 여기서 절대 쓰지 않는다
    const m = raw.match(/<!--\s*policy-deps:\s*(.+?)\s*-->/);
    if (!m) return;
    // data-lint-exclude 가 붙은 요소(예: 미확정 개편안 박스) 안의 숫자로는 통과시키지 않는다.
    // 같은 태그가 안에 중첩되지 않는 요소에만 쓴다(첫 닫는 태그까지를 요소로 본다).
    const html = raw.replace(/<(\w+)\b[^>]*\bdata-lint-exclude\b[^>]*>[\s\S]*?<\/\1>/g, '');

    m[1].split(',').map((s) => s.trim()).filter(Boolean).forEach((keyExpr) => {
      const sep = keyExpr.indexOf(':');
      if (sep === -1) {
        violations.push({ file: f, key: keyExpr, reason: '별칭:경로 형식이 아님(예: constants:foo.bar)' });
        return;
      }
      const alias = keyExpr.slice(0, sep);
      const dotPath = keyExpr.slice(sep + 1);
      const policyData = loadPolicyFile(alias);
      if (!policyData) {
        violations.push({ file: f, key: keyExpr, reason: '알 수 없는 정책 파일 별칭: ' + alias });
        return;
      }
      const value = getDeep(policyData, dotPath);
      if (value === undefined) {
        violations.push({ file: f, key: keyExpr, reason: '정책 JSON에 해당 경로 없음' });
        return;
      }
      const candidates = generateCandidates(value);
      const matched = candidates.find((c) => html.includes(c));
      if (matched) {
        passes.push({ file: f, key: keyExpr, value, matched });
      } else {
        violations.push({ file: f, key: keyExpr, value, candidates, reason: '본문에서 허용 표기 후보를 찾지 못함' });
      }
    });
  });

  console.log('\n[build-pages] policy-deps 린트 ①(선언 키 존재)');
  console.log('  선언 ' + (passes.length + violations.length) + '건 — 통과 ' + passes.length + ' / 위반 ' + violations.length);
  report.policyDepsLint = { passed: passes.length, violated: violations.length, passes, violations };
  return violations;
}

/* 파생값 불변식 검사(②). 정책 JSON(constants.json 등) 최상위 "invariants" 배열에
   { key, fromKey, multiplier } 형태로 선언된 관계가 실제 데이터에서 성립하는지 확인한다.
   표현식 파서를 두지 않고 선언형(곱셈 하나)만 지원한다 — 2단계 곱셈(예: ×0.8×8)도
   승수를 미리 곱해(6.4) 하나의 multiplier로 표현할 수 있으면 그렇게 쓴다.
   페이지가 아니라 정책 JSON 자체를 보므로, policy-deps 선언 여부와 무관하게 항상 실행된다.
   이진 부동소수점 오차(예: 10320 * 6.4)를 피하기 위해 Math.round로 비교한다. */
/* 현재까지 확인된 invariants 총 개수(2026-09 기준 16건 — constants 15 + parental-leave 1).
   이 상수 자체를 늘리는 것은 invariants를 새로 등록했을 때만이고, 검사 목적은 이 값
   "밑으로" 떨어지는 것을 잡는 것이다. */
const MIN_INVARIANT_COUNT = 16;

function checkPolicyInvariants(report) {
  const violations = [];
  let checkedCount = 0;

  Object.keys(POLICY_FILE_ALIASES).forEach((alias) => {
    const filename = POLICY_FILE_ALIASES[alias];
    const file = path.join(DATA_DIR, filename);
    if (!fs.existsSync(file)) return;
    let data;
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      return; // readJson()이 policies/home-cards 등 필수 파일의 파싱 실패는 이미 별도로 fail() 처리한다
    }
    const invariants = Array.isArray(data.invariants) ? data.invariants : [];
    invariants.forEach((inv) => {
      checkedCount++;
      const fromVal = getDeep(data, inv.fromKey);
      const actualVal = getDeep(data, inv.key);
      if (typeof fromVal !== 'number' || typeof actualVal !== 'number') {
        violations.push({ file: filename, key: inv.key, fromKey: inv.fromKey, reason: '값을 숫자로 찾을 수 없음' });
        return;
      }
      const expected = fromVal * inv.multiplier;
      if (Math.round(expected) !== Math.round(actualVal)) {
        violations.push({
          file: filename, key: inv.key, fromKey: inv.fromKey, multiplier: inv.multiplier,
          expected, actual: actualVal,
          reason: inv.fromKey + ' × ' + inv.multiplier + ' = ' + expected + ' 와 불일치',
        });
      }
    });
  });

  // invariants 선언 자체가 통째로 비어버리면(예: 편집 중 배열이 날아감) 검사 ②가
  // "검사할 게 없어 조용히 통과"하는 사고를 막는다 — 파일별로 있어야 할 개수를 강제하면
  // 파생 관계가 아예 없는 income-tax-policy.json 등에도 억지로 항목을 만들게 되므로,
  // 대신 전체 합계가 현재까지 확인된 최솟값(MIN_INVARIANT_COUNT) 밑으로 떨어지면 그 자체를 위반으로 취급한다.
  if (checkedCount < MIN_INVARIANT_COUNT) {
    violations.push({
      file: '(전체 정책 JSON)', key: '(invariants 총 개수)',
      reason: 'invariants 선언이 ' + checkedCount + '건 — 최소 ' + MIN_INVARIANT_COUNT + '건이어야 함 (배열이 비었거나 일부가 소실되었을 수 있음)',
    });
  }

  console.log('\n[build-pages] 파생값 불변식 검사 ②');
  console.log('  불변식 ' + checkedCount + '건 검사, ' + (violations.length === 0 ? '전부 통과' : '위반 ' + violations.length + '건'));
  report.invariantCheck = { checked: checkedCount, violated: violations.length, violations };
  return violations;
}

/* <head> 드리프트 스캔(③, 경고 전용 — 하드 실패로 만들지 않는다).
   policy-deps를 선언한 페이지의 <head> 블록(meta description/og/twitter/JSON-LD 포함)만 떼어내
   단위가 붙은 숫자(예: "349,700원", "247만원", "2.1%")를 추출하고, 그 페이지가 선언한 키들의
   현재 값의 허용 표기 후보 중 어느 것과도 일치하지 않으면 경고로 기록한다.
   "적어도 하나는 최신"만 보증하는 ①의 사각지대(meta/h1 등 head 안의 중복 리터럴이 갱신을
   놓쳐도 ①은 통과함)를 드러내기 위한 것으로, 아직 휴리스틱이 검증되지 않아 경고만 낸다. */
const HEAD_NUM_UNIT_RE = /\d{1,3}(?:,\d{3})*만원|\d{1,3}(?:,\d{3})+원|\d+(?:\.\d+)?%/g;

function scanHeadDrift(report) {
  if (!fs.existsSync(PAGES_DIR)) return [];
  const files = fs.readdirSync(PAGES_DIR).filter((f) => f.endsWith('.html')).sort();
  const warnings = [];

  files.forEach((f) => {
    const html = fs.readFileSync(path.join(PAGES_DIR, f), 'utf8');
    const m = html.match(/<!--\s*policy-deps:\s*(.+?)\s*-->/);
    if (!m) return; // policy-deps를 선언하지 않은 페이지는 대응 키가 없어 스캔 대상이 아니다

    const declared = m[1].split(',').map((s) => s.trim()).filter(Boolean);
    const candidatePool = [];
    declared.forEach((keyExpr) => {
      const sep = keyExpr.indexOf(':');
      if (sep === -1) return;
      const alias = keyExpr.slice(0, sep);
      const dotPath = keyExpr.slice(sep + 1);
      const filename = POLICY_FILE_ALIASES[alias];
      if (!filename) return;
      let data;
      try {
        data = JSON.parse(fs.readFileSync(path.join(DATA_DIR, filename), 'utf8'));
      } catch (e) {
        return;
      }
      const value = getDeep(data, dotPath);
      if (value === undefined) return;
      candidatePool.push(...generateCandidates(value));
    });

    const headEndIdx = html.indexOf('</head>');
    const head = headEndIdx === -1 ? html : html.slice(0, headEndIdx);
    // <style> 내용(예: width:100% 같은 CSS 값)은 정책값이 아니므로 제거한다. <script>도 마찬가지로
    // 제거하되, application/ld+json 스크립트(JSON-LD)는 스캔 대상에 포함해야 하므로 남겨둔다.
    const headText = head
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<script(?![^>]*application\/ld\+json)[^>]*>[\s\S]*?<\/script>/gi, '');
    const tokens = Array.from(new Set(headText.match(HEAD_NUM_UNIT_RE) || []));

    tokens.forEach((token) => {
      const matched = candidatePool.some((c) => token.includes(c));
      if (!matched) warnings.push({ file: f, token });
    });
  });

  console.log('\n[build-pages] head 드리프트 스캔 ③ (경고 전용, 하드 실패 아님)');
  if (warnings.length) {
    console.warn('[build-pages] 경고: head 블록 숫자가 선언된 policy-deps 값과 매칭되지 않음 (' + warnings.length + '건):');
    warnings.forEach((w) => console.warn('  - ' + w.file + ' : "' + w.token + '"'));
  } else {
    console.log('  위반 없음');
  }
  report.headDriftScan = { violated: warnings.length, warnings };
  return warnings;
}

/* ── 계산기 기준·확인일 (data/value-sources.json) ───────────────
   groups 키는 '파일별칭.최상위키'(별칭은 POLICY_FILE_ALIASES). 값은 각 정책 JSON 에 그대로 두고
   여기에는 출처·확인일만 모은다(값 파일을 객체로 바꾸면 data-policy 경로·관리자·불변식 검사가 깨지므로).
   검사(실패): pages/calc-*.html 전부가 calculators 에 있는지, 그룹 키가 실제 데이터를 가리키는지, 필드 형식.
   경고(실패 아님): verifiedAt 이 null 인 그룹, staleDays(기본 180일)보다 오래된 그룹. */
const VALUE_SOURCES_FILE = 'value-sources.json';
const DEFAULT_STALE_DAYS = 180;
/* 이 페이지들의 본문 링크는 전역 스타일이 없어 사이트 소개 페이지와 같은 인라인 색을 쓴다. */
const LINK_STYLE = ' style="color: var(--primary);"';

function loadValueSources() {
  const data = readJson(VALUE_SOURCES_FILE);
  const groups = (data && data.groups) || {};
  const calculators = (data && data.calculators) || {};
  const today = todayKst();
  const errors = [];
  const fileCache = {};

  Object.keys(groups).forEach((key) => {
    const g = groups[key] || {};
    const dot = key.indexOf('.');
    const alias = dot === -1 ? '' : key.slice(0, dot);
    const filename = POLICY_FILE_ALIASES[alias];
    if (!filename) {
      errors.push(key + ': 알 수 없는 파일 별칭 "' + alias + '" (' + Object.keys(POLICY_FILE_ALIASES).join(', ') + ' 중 하나)');
    } else {
      if (!fileCache[alias]) fileCache[alias] = readJson(filename);
      if (getDeep(fileCache[alias], key.slice(dot + 1)) === undefined) errors.push(key + ': ' + filename + ' 에 해당 키가 없음');
    }
    ['label', 'sourceName', 'sourceUrl', 'baseYear', 'verifiedAt'].forEach((f) => {
      if (!Object.prototype.hasOwnProperty.call(g, f)) errors.push(key + ': ' + f + ' 필드 없음 (모르면 null)');
    });
    if (typeof g.label !== 'string' || !g.label.trim()) errors.push(key + ': label 이 비어 있음');
    if (g.sourceName != null && (typeof g.sourceName !== 'string' || !g.sourceName.trim())) errors.push(key + ': sourceName 은 문자열 또는 null');
    if (g.sourceUrl != null && !/^https:\/\/\S+$/.test(g.sourceUrl)) errors.push(key + ': sourceUrl 은 https:// 주소 또는 null');
    if (g.baseYear != null && !Number.isInteger(g.baseYear)) errors.push(key + ': baseYear 는 정수 또는 null');
    if (g.verifiedAt != null) {
      if (typeof g.verifiedAt !== 'string' || !isValidDate(g.verifiedAt)) errors.push(key + ': verifiedAt 형식 오류 "' + g.verifiedAt + '" (YYYY-MM-DD 또는 null)');
      else if (g.verifiedAt > today) errors.push(key + ': verifiedAt 이 미래 날짜 "' + g.verifiedAt + '" (오늘 ' + today + ')');
    }
  });

  const calcSlugs = fs.readdirSync(PAGES_DIR).filter((f) => /^calc-.+\.html$/.test(f)).map((f) => f.slice(0, -5)).sort();
  calcSlugs.forEach((c) => {
    if (!Array.isArray(calculators[c]) || !calculators[c].length) errors.push('calculators 에 ' + c + ' 가 없거나 그룹 목록이 비어 있음');
  });
  Object.keys(calculators).forEach((c) => {
    if (calcSlugs.indexOf(c) === -1) errors.push('calculators.' + c + ': pages/' + c + '.html 이 없음');
    (Array.isArray(calculators[c]) ? calculators[c] : []).forEach((gk) => {
      if (!Object.prototype.hasOwnProperty.call(groups, gk)) errors.push('calculators.' + c + ': groups 에 없는 그룹 "' + gk + '"');
    });
  });

  if (errors.length) fail(VALUE_SOURCES_FILE + ' 검증 실패 (' + errors.length + '건):\n  - ' + errors.join('\n  - '));

  const staleDays = (data.meta && Number.isInteger(data.meta.staleDays)) ? data.meta.staleDays : DEFAULT_STALE_DAYS;
  const cutoff = new Date(new Date(today + 'T00:00:00Z').getTime() - staleDays * 86400000).toISOString().slice(0, 10);
  const unverified = Object.keys(groups).filter((k) => groups[k].verifiedAt == null);
  const stale = Object.keys(groups).filter((k) => groups[k].verifiedAt != null && groups[k].verifiedAt < cutoff);

  console.log('\n[build-pages] 출처·확인일 검사 (' + VALUE_SOURCES_FILE + ')');
  console.log('  그룹 ' + Object.keys(groups).length + '건, 계산기 ' + calcSlugs.length + '개 연결 확인');
  if (unverified.length) console.warn('[build-pages] 경고: verifiedAt 이 null 인 그룹 ' + unverified.length + '건: ' + unverified.join(', '));
  if (stale.length) console.warn('[build-pages] 경고: 확인일이 ' + staleDays + '일보다 오래된 그룹 ' + stale.length + '건: ' + stale.join(', '));
  return { groups, calculators };
}

/* 계산기 하단 "이 계산기의 기준" 카드. 오늘 날짜에 따라 달라지지 않게 만든다(CI 가 매번 커밋하지 않도록). */
function renderCalcBasisInner(slug, vs) {
  const items = vs.calculators[slug].map((gk) => {
    const g = vs.groups[gk];
    const parts = [esc(g.label) + (g.sourceName ? ' — ' + esc(g.sourceName) : '')];
    if (g.baseYear != null) parts.push('기준 연도 ' + g.baseYear);
    if (g.verifiedAt) parts.push('확인일 ' + g.verifiedAt);
    const link = g.sourceUrl ? ' · <a href="' + esc(g.sourceUrl) + '" target="_blank" rel="noopener"' + LINK_STYLE + '>출처 ↗</a>' : '';
    return '            <li>' + parts.join(' · ') + link + '</li>';
  });
  return (
    '        <div class="highlight-box calc-basis">\n' +
    '          <p><strong>이 계산기의 기준</strong></p>\n' +
    '          <ul>\n' + items.join('\n') + '\n          </ul>\n' +
    '          <p style="margin-bottom:0;">계산 결과는 참고용입니다. 바로잡은 내용은 <a href="updates"' + LINK_STYLE + '>업데이트 기록</a>에서 볼 수 있습니다.</p>\n' +
    '        </div>'
  );
}

function renderCalcBasisPages(vs, report) {
  const missing = [];
  Object.keys(vs.calculators).sort().forEach((slug) => {
    const file = path.join(PAGES_DIR, slug + '.html');
    const raw = fs.readFileSync(file, 'utf8');
    const eol = detectEol(raw);
    const next = replaceBetweenMarkers(raw.split('\r\n').join('\n'), 'CALC_BASIS', renderCalcBasisInner(slug, vs));
    if (next === null) { missing.push(slug + '.html'); return; }
    writeIfChanged(file, eol === '\r\n' ? next.split('\n').join('\r\n') : next, report);
  });
  if (missing.length) fail('AUTOGEN:CALC_BASIS 마커 없음 (' + missing.length + '건):\n  - ' + missing.join('\n  - '));
  console.log('[build-pages] 계산기 기준 카드 ' + Object.keys(vs.calculators).length + '개 생성');
}

/* ── 업데이트 기록 (data/updates.json → pages/updates.html) ──────
   검사(실패): 필수 필드, 날짜 형식·미래 날짜, type 값, pages 경로의 실제 파일, 최신 날짜가 먼저인지. */
const UPDATES_FILE = 'updates.json';
const UPDATE_TYPES = ['정정', '변경', '신규', '보강'];
/* scope: content = 정책·정리글·계산기 숫자 등 이용자가 알아야 할 내용(홈 "최근 업데이트"에 나옴),
          site = 사이트 구조·표시 방식 변경(업데이트 기록 페이지에만 "사이트 관리" 표시와 함께 나옴) */
const UPDATE_SCOPES = ['content', 'site'];

function loadUpdates() {
  const list = readJson(UPDATES_FILE);
  if (!Array.isArray(list) || !list.length) fail(UPDATES_FILE + ' 는 비어 있지 않은 배열이어야 합니다.');
  const today = todayKst();
  const errors = [];
  list.forEach((u, i) => {
    const at = '항목 ' + (i + 1) + (u && u.title ? ' "' + u.title + '"' : '');
    if (!u || typeof u !== 'object') { errors.push(at + ': 객체가 아님'); return; }
    ['date', 'type', 'scope', 'title', 'summary', 'pages', 'source'].forEach((f) => {
      if (!Object.prototype.hasOwnProperty.call(u, f)) errors.push(at + ': ' + f + ' 필드 없음 (출처가 없으면 source: null)');
    });
    if (typeof u.date !== 'string' || !isValidDate(u.date)) errors.push(at + ': date 형식 오류 "' + u.date + '" (YYYY-MM-DD)');
    else if (u.date > today) errors.push(at + ': date 가 미래 날짜 "' + u.date + '" (오늘 ' + today + ')');
    if (UPDATE_TYPES.indexOf(u.type) === -1) errors.push(at + ': type "' + u.type + '" — ' + UPDATE_TYPES.join('/') + ' 중 하나');
    if (Object.prototype.hasOwnProperty.call(u, 'scope') && UPDATE_SCOPES.indexOf(u.scope) === -1) {
      errors.push(at + ': scope "' + u.scope + '" — ' + UPDATE_SCOPES.join('/') + ' 중 하나');
    }
    if (typeof u.title !== 'string' || !u.title.trim()) errors.push(at + ': title 이 비어 있음');
    if (typeof u.summary !== 'string' || !u.summary.trim()) errors.push(at + ': summary 가 비어 있음');
    if (!Array.isArray(u.pages) || !u.pages.length) errors.push(at + ': pages 는 비어 있지 않은 배열');
    else u.pages.forEach((p) => {
      if (p === '/') return; // 홈(index.html)
      const file = typeof p === 'string' ? updatePageFile(p) : null;
      if (!file) errors.push(at + ': pages 경로 형식 오류 "' + p + '" (예: /pages/calc-eitc, 도구는 /pages/tools/delivery-fee-calc/, 홈은 /)');
      else if (!fs.existsSync(file)) errors.push(at + ': ' + path.relative(ROOT, file).split(path.sep).join('/') + ' 파일이 없음');
    });
    if (u.source !== null && u.source !== undefined) {
      if (typeof u.source !== 'object' || typeof u.source.name !== 'string' || !u.source.name.trim()) errors.push(at + ': source 는 null 또는 { name, url }');
      else if (u.source.url != null && !/^https:\/\/\S+$/.test(u.source.url)) errors.push(at + ': source.url 은 https:// 주소 또는 null');
    }
    if (i > 0 && typeof list[i - 1].date === 'string' && typeof u.date === 'string' && list[i - 1].date < u.date) {
      errors.push(at + ': 최신 날짜가 먼저 와야 함 (' + list[i - 1].date + ' 다음에 ' + u.date + ')');
    }
  });
  if (errors.length) fail(UPDATES_FILE + ' 검증 실패 (' + errors.length + '건):\n  - ' + errors.join('\n  - '));
  return list;
}

/* 업데이트 기록 pages 경로 → 파일. /pages/<slug> → pages/<slug>.html, /pages/tools/<slug>/ → pages/tools/<slug>/index.html.
   형식이 맞지 않으면 null. */
function updatePageFile(p) {
  let m = p.match(/^\/pages\/([a-z0-9-]+)$/);
  if (m) return path.join(PAGES_DIR, m[1] + '.html');
  m = p.match(/^\/pages\/tools\/([a-z0-9-]+)\/$/);
  if (m) return path.join(PAGES_DIR, 'tools', m[1], 'index.html');
  return null;
}

/* 링크 글자: 그 페이지의 첫 <h1> 에서 "—" 앞부분. 도구(pages/tools/*)는 <h1> 안에 아이콘 SVG 글자가 섞여 있어 <title> 의 "—" 앞부분. */
function pageLinkTitle(p) {
  const file = updatePageFile(p);
  const html = fs.readFileSync(file, 'utf8');
  const isTool = /^\/pages\/tools\//.test(p);
  const m = isTool ? html.match(/<title>([\s\S]*?)<\/title>/) : html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/);
  const text = m ? m[1].replace(/<br\s*\/?>/g, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').split('—')[0].trim() : '';
  if (!text) fail(path.relative(ROOT, file) + ' 에서 ' + (isTool ? '<title>' : '<h1>') + ' 제목을 찾지 못했습니다 (업데이트 기록 링크용).');
  return text;
}

function renderUpdatesInner(list) {
  const byDate = [];
  list.forEach((u) => {
    const last = byDate[byDate.length - 1];
    if (last && last.date === u.date) last.items.push(u);
    else byDate.push({ date: u.date, items: [u] });
  });
  return byDate.map((d) => {
    const [y, mo, da] = d.date.split('-').map(Number);
    const items = d.items.map((u) => {
      const links = u.pages.map((p) => '<a href="' + esc(p) + '"' + LINK_STYLE + '>' + esc(p === '/' ? '홈' : pageLinkTitle(p)) + '</a>').join(', ');
      let src = '';
      if (u.source) {
        src = ' · 출처: ' + (u.source.url
          ? '<a href="' + esc(u.source.url) + '" target="_blank" rel="noopener"' + LINK_STYLE + '>' + esc(u.source.name) + ' ↗</a>'
          : esc(u.source.name));
      }
      const siteTag = u.scope === 'site' ? ' <span class="update-scope-site">사이트 관리</span>' : '';
      return '        <li><strong>[' + esc(u.type) + ']</strong>' + siteTag + ' ' + esc(u.title) + ' — ' + esc(u.summary) + ' (관련 페이지: ' + links + ')' + src + '</li>';
    });
    return '      <h2>' + y + '년 ' + mo + '월 ' + da + '일</h2>\n      <ul>\n' + items.join('\n') + '\n      </ul>';
  }).join('\n');
}

function renderUpdatesPage(list, report) {
  const file = path.join(PAGES_DIR, 'updates.html');
  if (!fs.existsSync(file)) fail('pages/updates.html 이 없습니다.');
  const raw = fs.readFileSync(file, 'utf8');
  const eol = detectEol(raw);
  const next = replaceBetweenMarkers(raw.split('\r\n').join('\n'), 'UPDATES_LIST', renderUpdatesInner(list));
  if (next === null) fail('AUTOGEN:UPDATES_LIST 마커 없음 — pages/updates.html');
  writeIfChanged(file, eol === '\r\n' ? next.split('\n').join('\r\n') : next, report);
  console.log('[build-pages] 업데이트 기록 ' + list.length + '건 생성 (pages/updates.html)');
}

/* ── 메인 ───────────────────────────────────────────────── */

function main() {
  const today = todayKst(); // 새 정책 맨 위 고정 기간 판정용 — 카드 렌더·링크 검사에 같은 값을 쓴다
  validateDeliveryFeeRatesMatch();

  const report = { written: [], unchanged: [], skipped: [], counts: {} };
  const depsViolations = lintPolicyDeps(report);         // ①
  const invariantViolations = checkPolicyInvariants(report); // ②
  scanHeadDrift(report);                                  // ③ (경고 전용)
  const gradeViolations = checkPolicyGradeGuard(report);  // ④ (정책 페이지 쓰기 전)

  // 0단계 (가): ①②의 위반을 각자 바로 fail() 하지 않고 모아서 마지막에 한 번만 부른다.
  const hardViolations = []
    .concat(depsViolations.map((v) => {
      const expected = v.value !== undefined ? ' (기대값 ' + JSON.stringify(v.value) + ', 후보 ' + JSON.stringify(v.candidates) + ')' : '';
      return '[policy-deps] ' + v.file + ' : ' + v.key + expected + ' — ' + v.reason;
    }))
    .concat(invariantViolations.map((v) => {
      return '[invariant] ' + v.file + ' : ' + v.key + ' — ' + v.reason;
    }));

  if (hardViolations.length) {
    const msg = 'policy-deps / 파생값 불변식 검증 실패 (' + hardViolations.length + '건):\n  - ' + hardViolations.join('\n  - ');
    if (LINT_HARD_FAIL) {
      fail(msg);
    } else {
      console.warn('\n[build-pages] 경고(LINT_HARD_FAIL=false — 하드 실패 비활성화 상태): ' + msg);
    }
  }

  // 등급 가드(④)는 LINT_HARD_FAIL 과 무관하게 항상 실패시킨다 — 정확한 비교라 오탐이 없고,
  // 의도적 강등은 ALLOWED_DEMOTIONS 로 처리한다. 정책 페이지 쓰기 전에 멈춘다.
  if (gradeViolations.length) {
    fail('등급 가드 검증 실패 (' + gradeViolations.length + '건):\n  - ' +
      gradeViolations.map((v) => '[grade-guard] ' + v.reason).join('\n  - '));
  }

  // 출처·확인일(value-sources.json)·업데이트 기록(updates.json) 검증 — 파일을 쓰기 전에 멈춘다.
  const valueSources = loadValueSources();
  const updates = loadUpdates();

  const policyData = readJson('policies.json');

  const policies = Array.isArray(policyData.policies) ? policyData.policies : null;
  if (!policies) fail('policies.json 에 policies 배열이 없습니다.');
  if (policies.length === 0) fail('policies.json 의 policies 배열이 비어 있습니다. (페이지를 비우는 사고 방지)');

  // detailUrl(pages/*) 검증 — 가리키는 파일이 실제로 없으면 빌드 중단.
  // articleUrl 177개가 전부 404였던 사고의 재발 방지(전부 모아서 한 번에 알려준다).
  const missingDetailPages = [];
  policies.forEach((p) => {
    if (!p.detailUrl) return;
    const file = path.join(ROOT, p.detailUrl + '.html');
    if (!fs.existsSync(file)) missingDetailPages.push(p.title + ' → ' + p.detailUrl + '.html');
  });
  if (missingDetailPages.length) {
    fail('detailUrl이 가리키는 파일이 없는 정책 ' + missingDetailPages.length + '건:\n  - ' +
      missingDetailPages.join('\n  - '));
  }

  // 정책 상세 페이지(pages/policy-*.html) 등급 반영 — "쓰기"가 먼저다.
  // A등급(=data/policy-notes.json 에 해설이 있는 서비스ID)이면 POLICY_NOTE/POLICY_ADSENSE/POLICY_AD 마커를
  // 채우고 robots 를 index,follow 로, 아니면 마커를 비우고 noindex,follow 로 쓴다.
  // CSV/gov24 등 저장소 밖 소스에 의존하지 않는다(generate-policy-pages.js 를 실행할 필요 없음).
  const policyPageIds = renderPolicyPages(report);

  // sitemap.xml 의 policy- URL 을 A등급만 남도록 동기화. 기존 항목의 lastmod 는 보존하고
  // 새로 A등급이 된 것만 오늘 날짜로 추가한다.
  renderSitemapPolicyEntries(policyPageIds, report);

  // 위 "쓰기" 결과를 독립적으로 재검증. A등급이 아니면 noindex 여야 하고
  // 애드센스/애드핏 블록/스크립트가 한 줄도 있으면 안 된다. (애드센스 3차 거절 방지 안전판)
  validatePolicyDetailPages();

  // sitemap 에는 A등급 정책 상세 페이지만 등록되어야 한다.
  validateSitemapGrades();

  // 메뉴별 분류 — data/menu-assignment.json 기준 (배정표에 없는 정책 id 는 여기서 빌드 실패)
  const { policyMenus, byMenu, articlesByMenu } = loadMenuAssignment(policies);
  const policyTargets = loadPolicyTargets(); // 대상 필터 분류 (benefit-conditions.json 나이 조건, 읽기만)
  const articleLinks = loadPolicyArticleLinks(policies); // 정책 → 관련 정리글 (detailUrl 없는 정책만)
  const policyOrder = {}; // 정책 id → { menu, fileIndex } (관련 지원 정책 순서)
  Object.keys(byMenu).forEach((menu) => byMenu[menu].forEach((e) => { policyOrder[e.item.id] = { menu, fileIndex: e.fileIndex }; }));

  // 정리글 목록을 한 번 모은다(제목·주소·메뉴·날짜). 메뉴 목록·정리글 모음·홈·sitemap 이 모두 이것을 쓴다.
  const allArticles = collectArticles(policyMenus, articlesByMenu);
  const articlesByMenuName = {};
  policyMenus.forEach((m) => { articlesByMenuName[m.name] = allArticles.filter((a) => a.menu === m.name); });

  // expired 경고 (지시 B)
  const expired = policies.filter((p) => p.status === 'expired');
  if (expired.length) {
    console.warn('\n[build-pages] 경고: status="expired" 정책 ' + expired.length + '건 (현재는 그대로 렌더됨):');
    expired.forEach((p) => console.warn('  - [' + p.category + '] ' + (p.benefit || p.title)));
  }

  const ended = policies.filter((p) => p.deadline && formatDeadline(p.deadline).ended);
  console.log('[build-pages] (마감) 표시 ' + ended.length + '건' + (ended.length ? ': ' + ended.map((p) => p.title).join(', ') : ''));

  warnPeriodDrift(policies); // 자가진단 신청기간 ↔ 카드 신청기한 (경고 전용)
  const policyViews = loadPolicyViews(policies); // 메뉴 카드 정렬용 정부24 조회수 (없으면 null → lastUpdated 순, 경고만)

  // 새 정책 맨 위 고정 현황 (추가일부터 NEW_ON_TOP_DAYS 일). 7일 안에 끝나는 카드는 참고로 보여 준다(경고 아님).
  const addedEntries = [];
  policyMenus.forEach((m) => byMenu[m.name].forEach((e) => { if (e.addedAt) addedEntries.push({ e, menu: m.name }); }));
  const pinnedNow = addedEntries.filter((x) => isPinnedNew(x.e.addedAt, today));
  console.log('[build-pages] 새 정책 맨 위 고정: ' + pinnedNow.length + '개 (' + NEW_ON_TOP_DAYS + '일 이내) / 기간 끝남 ' +
    (addedEntries.length - pinnedNow.length) + '개');
  pinnedNow.forEach((x) => {
    const end = pinEndDate(x.e.addedAt);
    const left = Math.round((Date.parse(end + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000);
    if (left <= 7) {
      const lastDay = new Date(Date.parse(end + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
      console.log('  참고: 7일 안에 고정 끝남 — ' + x.e.item.title + ' (' + x.menu + ', ' + lastDay + '까지 고정, ' + end + '부터 조회수 순)');
    }
  });

  // ── 메뉴 페이지 (정책 카드 + 글 카드) ──
  report.articleCounts = {};
  policyMenus.forEach((m) => {
    const menu = m.name;
    const pageFile = m.slug + '.html';
    const file = path.join(PAGES_DIR, pageFile);
    let html;
    try {
      html = fs.readFileSync(file, 'utf8');
    } catch (e) {
      fail('메뉴 페이지 파일이 없습니다: ' + path.relative(ROOT, file));
    }

    const eol = detectEol(html);
    const list = byMenu[menu];
    const articles = articlesByMenuName[menu];

    if (list.length === 0) {
      fail(menu + ' 메뉴 정책이 0건입니다 — ' + pageFile +
        ' 을(를) 비우지 않고 종료합니다. (JSON 손상 방지)');
    }

    const inner = renderCategoryInner(menu, list, policyTargets, articleLinks, policyViews, today);
    let replaced = replaceBetweenMarkers(html.split('\r\n').join('\n'), 'POLICY_CARDS', inner);
    if (replaced === null) fail('AUTOGEN:POLICY_CARDS 마커 없음 — ' + path.relative(ROOT, file));
    replaced = replaceBetweenMarkers(replaced, 'GUIDE_CARDS', renderGuideInner(m, articles));
    if (replaced === null) fail('AUTOGEN:GUIDE_CARDS 마커 없음 — ' + path.relative(ROOT, file));

    const nextText = replaced.split('\n').join(eol);

    // 안전장치: canonical 태그 잔존 확인
    if (!/<link[^>]+rel=["']canonical["']/.test(nextText)) {
      fail('교체 후 ' + pageFile + ' 에 canonical 태그가 없습니다. 중단합니다.');
    }

    // 안전장치: 렌더된 카드 수 === 배정 항목 수 (지시 C)
    const renderedCards = (nextText.match(/<div class="pl-card"[\s>]/g) || []).length;
    if (renderedCards !== list.length) {
      fail(pageFile + ' 카드 수 불일치: 렌더 ' + renderedCards +
        ' vs 배정 ' + list.length + '. 중단합니다.');
    }
    const renderedGuides = (nextText.match(/<li class="article-list-item">/g) || []).length;
    if (renderedGuides !== menuListShownCount(articles.length)) {
      fail(pageFile + ' 정리글 목록 수 불일치: 렌더 ' + renderedGuides + ' vs 기대 ' + menuListShownCount(articles.length) +
        ' (배정 ' + articles.length + '). 중단합니다.');
    }
    report.counts[menu] = renderedCards;
    report.articleCounts[menu] = renderedGuides;

    // 참고: 문서상 기대값과 다르면 경고 (에러 아님)
    if (EXPECTED_COUNTS[menu] !== list.length) {
      console.warn('[build-pages] 참고: ' + menu + ' 항목 수가 ' + EXPECTED_COUNTS[menu] +
        ' → ' + list.length + ' 로 바뀌었습니다. (정상적인 정책 추가/삭제일 수 있음)');
    }

    writeIfChanged(file, nextText, report);
  });

  // 메뉴 카드가 detailUrl 을 실제로 링크로 걸었는지 검증 (지시 2).
  // 디스크에 쓰여진 최종 파일을 다시 읽어서 확인한다.
  validateCategoryCardLinks(policyMenus, byMenu, articleLinks, policyViews, today);

  // 계산기·소상공인(도구 전용 탭)에 정책·일반 글 링크가 섞이지 않았는지 검증.
  validateToolTabs();

  // 계산기 "이 계산기의 기준" 카드(CALC_BASIS)와 업데이트 기록 목록(UPDATES_LIST).
  renderCalcBasisPages(valueSources, report);
  renderUpdatesPage(updates, report);

  // 정리글 모음 페이지 + sitemap 정리글 검사(lastmod = dateModified, 빠진 글 추가).
  renderArticlesHubPage(policyMenus, allArticles, report);
  syncSitemapArticles(allArticles, report);
  syncRss(allArticles, updates, report);

  // 정리글 하단 "관련 지원 정책"(RELATED_POLICIES). 본문 내용 변경이 아니므로 dateModified·sitemap lastmod 는 그대로.
  renderRelatedPoliciesPages(allArticles, policies, articleLinks, policyOrder, report);

  // ── index.html (RECENT_UPDATES + RECENT_ARTICLES) ──
  const indexFile = path.join(ROOT, 'index.html');
  let indexHtml;
  try {
    indexHtml = fs.readFileSync(indexFile, 'utf8');
  } catch (e) {
    console.warn('[build-pages] 경고: index.html 없음, 건너뜀');
    report.skipped.push('index.html');
  }

  if (indexHtml != null) {
    const eol = detectEol(indexHtml);
    let work = indexHtml.split('\r\n').join('\n');
    let touchedIndex = false;

    // index.html에서 홈카드(청년정책/신혼육아/중장년노년) 섹션을 제거했으므로
    // AUTOGEN:HOME_CARDS 블록 생성은 건너뛴다. (data/home-cards.json 의 sections 는 참고용으로만 남김)

    // "이달의 추천 정보"(SEASONAL) 자리는 "최근 업데이트"로 바뀌었다. data/home-cards.json 의 seasonal 은 더 이상 쓰지 않는다.
    const afterUpdates = replaceBetweenMarkers(work, 'RECENT_UPDATES', renderRecentUpdatesInner(updates));
    if (afterUpdates === null) fail('AUTOGEN:RECENT_UPDATES 마커 없음 — index.html');
    const afterArticles = replaceBetweenMarkers(afterUpdates, 'RECENT_ARTICLES', renderRecentArticlesInner(allArticles));
    if (afterArticles === null) fail('AUTOGEN:RECENT_ARTICLES 마커 없음 — index.html');
    work = afterArticles;
    touchedIndex = true;

    if (touchedIndex) {
      const nextText = work.split('\n').join(eol);
      if (!/<link[^>]+rel=["']canonical["']/.test(nextText)) {
        fail('교체 후 index.html 에 canonical 태그가 없습니다. 중단합니다.');
      }
      writeIfChanged(indexFile, nextText, report);
    }
  }

  // 모든 쓰기가 끝난 뒤, 정책 상세 페이지 밖에서 복사형(C등급) 정책 페이지로 가는 링크가 0개인지 검사.
  validateNoCGradeLinks(policies);

  // ── 결과 출력 ──
  console.log('\n[build-pages] 완료');
  console.log('  카드 수 (정책 / 글):');
  Object.keys(report.counts).forEach((k) => {
    console.log('    ' + k + ': ' + report.counts[k] + ' / ' + report.articleCounts[k]);
  });
  const total = Object.keys(byMenu).reduce((n, c) => n + byMenu[c].length, 0);
  const totalArticles = Object.keys(articlesByMenu).reduce((n, c) => n + articlesByMenu[c].length, 0);
  console.log('    (메뉴 합계: 정책 ' + total + ' / 글 ' + totalArticles + ')');

  console.log('  변경된 파일: ' + (report.written.length ? report.written.join(', ') : '없음'));
  if (report.unchanged.length) console.log('  변경 없음: ' + report.unchanged.join(', '));
  if (report.skipped.length) console.log('  건너뜀: ' + report.skipped.join(', '));
  console.log('');
}

main();
