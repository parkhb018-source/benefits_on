# CLAUDE.md

이 파일은 이 저장소에서 작업하는 Claude Code에게 가이드를 제공합니다.

## 프로젝트 개요

**혜택on** — 나이·소득·가구 형태를 입력하면 받을 수 있는 정부지원금을 알려주는 정적 웹사이트.
빌드 도구 없이 순수 HTML/CSS/JS로 작성되었으며, `main` 브랜치 push 시 GitHub Pages로 자동 배포됩니다.

## 기술 스택 / 빌드

- **빌드 시스템 없음.** 번들러·트랜스파일러·패키지 매니저 없음. 파일을 직접 편집하면 곧 배포 산출물입니다.
- 정적 사이트이므로 로컬에서 보려면 정적 서버로 띄웁니다 (예: `python -m http.server`).
  `file://`로 열면 `fetch` 기반 JSON 로딩이 CORS로 실패할 수 있습니다.
- 배포: [.github/workflows/deploy.yml](.github/workflows/deploy.yml) — `main` push → 저장소 루트(`.`)를 그대로 GitHub Pages에 업로드.

## 구조

- [index.html](index.html) — 메인 페이지. 자가진단 도구, SEO 메타/JSON-LD 포함.
- [main.js](main.js) — 헤더 스크롤·햄버거 메뉴·자가진단 로직. `data-*` 데이터셋이 없을 때 쓰는 fallback 매칭 맵(`defaultBenefitsMap`)을 내장.
- [style.css](style.css) / [pages/pages.css](pages/pages.css) — 전역/페이지 공통 스타일.
- [pages/](pages/) — 카테고리 페이지(청년·소득·세금 등), 아티클(`article-*.html`), 계산기(`calc-*.html`).
- [admin/](admin/) — 관리자 페이지. JSON 데이터를 편집해 localStorage에 저장.
- [data/](data/) — 사이트 데이터 소스(아래 참조).

## 데이터 흐름 (중요)

[data/policy-loader.js](data/policy-loader.js)가 데이터 계층의 핵심입니다.

1. **우선순위**: `localStorage`(관리자 페이지 저장값) → 없으면 `data/*.json` 파일.
2. 로드 대상 3종:
   - `constants.json` → `window.POLICY_DATA` (계산기 기준값)
   - `policies.json` → `window.POLICIES` (정책 목록·마감일)
   - `matching-rules.json` → `window.MATCHING_RULES` (자가진단 매칭 규칙)
3. DOM 반영은 **데이터 속성**으로 동작: `data-policy="path.to.value"`(점 표기 중첩 경로),
   `data-policy-default` / `data-policy-min` 등.
   정리글의 "공식 자료 확인일" 배지(`.policy-data-badge`)는 HTML에 적힌 날짜를 그대로 보여 주며 스크립트가 바꾸지 않는다.
   포맷터는 `data-policy-format`(`currency`/`currency-man`/`number`/`percent`)로 지정.
4. 관리자 저장 시 `window.htkonApplyConstants` / `htkonApplyPolicies`로 **새로고침 없이 즉시 반영**.

> 매칭 규칙은 `matching-rules.json`(런타임 소스)과 `main.js`의 `defaultBenefitsMap`(fallback)
> **두 곳에 존재**합니다. 혜택 항목을 추가/변경하면 두 곳의 정합성을 함께 확인하세요.

## 정책 상세 페이지 A등급 승격

`pages/policy-*.html` 164개는 A등급(해설·광고 포함, index 허용)과 C등급(광고 없음, noindex)
두 등급으로 나뉩니다. 등급 판정 기준은 오직 `data/policy-notes.json`에 해당 서비스ID 키가
있는지입니다. 정책 하나를 A등급으로 승격하려면:

1. `data/policy-notes.json`에 서비스ID 키와 해설 문단(문자열 배열)을 추가한다.
2. `data/policies.json`에서 그 정책의 `detailUrl`을 `"pages/policy-<서비스ID>"`로 바꾼다
   (C등급 정책은 `detailUrl: null` — 이걸 안 하면 카드·자가진단이 계속 공식 사이트로만 연결된다).
3. `node scripts/build-pages.js`를 실행한다.
4. 끝. 해설 렌더링·`robots` 메타·애드센스/애드핏 광고·sitemap 등록을 모두
   `build-pages.js`가 `pages/policy-*.html`에 이미 심어둔 `AUTOGEN:POLICY_NOTE` /
   `AUTOGEN:POLICY_ADSENSE`(애드센스, "어떻게 신청하나요" h2 바로 앞) / `AUTOGEN:POLICY_AD`(애드핏만, 본문 끝) /
   `AUTOGEN:POLICY_ADSENSE_HEAD` 마커 사이에 채워 넣습니다.

A등급 승격은 policy-notes.json에 새 키를 추가하는 방식으로만 한다. 기존 키의 이름을 바꾸지 않는다.

`scripts/generate-policy-pages.js`는 **실행하지 않습니다.** 이 스크립트는 저장소 밖의
gov24 원문(CSV·JSON)이 실제로 갱신됐을 때만 쓰는 것이고, 그 소스가 낡은 상태로 돌리면
164개 페이지 전체가 그 시점 내용으로 되감깁니다. 자세한 내용은 두 스크립트 상단 주석을
참고하세요.

## 애드센스 광고 자리 규칙

- 한 페이지에 애드센스 광고는 1개. 링크·버튼과는 150px 이상 띄운다(광고는 `<div style="margin:40px 0;text-align:center;">`로 감싼다).
- 새 정리글은 `.article-body`의 두 번째 `<h2>` 바로 앞에 넣는다. 그 가까이에 링크가 있으면 다음 `<h2>` 앞.
- 홈, 메뉴 페이지, 모음 페이지(정리글·계산기), 소개·문의·개인정보처리방침 페이지에는 넣지 않는다.
- 소개·문의·개인정보 페이지에는 애드핏도 넣지 않는다.
- 광고를 `display:none`으로 숨겨 두지 않는다. 안 쓸 광고는 코드를 지운다.
- 공통 `style.css`를 쓰지 않는 도구 페이지에 광고를 넣을 때는 빈 광고를 접는 규칙
  (`ins.adsbygoogle[data-ad-status="unfilled"] { display: none !important; }`,
  `div:has(> ins.adsbygoogle[data-ad-status="unfilled"]) { display: none; }`)을 그 페이지 CSS에도 넣는다.

## 정책 카드 링크 · 복사형(C등급) 페이지 링크 금지

- **C등급(복사형) 정책 페이지로 링크하지 않는다.** 파일(`pages/policy-*.html`)은 보존하지만(noindex, sitemap 제외),
  `pages/policy-*.html`을 뺀 모든 페이지와 `policies.json`의 `detailUrl`에 C등급 페이지 링크가 있으면 빌드가 실패한다.
  정책을 가리킬 때는 그 정책의 `sourceUrl`(공식 사이트)로 걸고 `target="_blank" rel="noopener nofollow"`, 글자 끝에 " ↗".
- 메뉴 페이지 정책 카드 링크(`build-pages.js`가 생성, 카드 전체를 링크로 만들지 않음):

  | 정책 | 주 링크(`.pl-link`) | 보조 링크(`.pl-link-sub`) |
  |---|---|---|
  | A등급 상세(`detailUrl` = `pages/policy-<id>`) | "자세히 보기 →" | "공식 사이트 ↗" |
  | 정리글(`detailUrl` = `pages/article-*`) | "정리글 보기 →" | "공식 사이트 ↗" |
  | 그 밖(`detailUrl: null`) | "공식 사이트에서 확인 ↗" | 매핑에 정리글이 있으면 "정리글 보기 →" |

- 정책 → 관련 정리글 매핑: `data/policy-article-links.json` (`{ "<정책 id>": "article-<이름>" }`, `detailUrl` 없는 정책만).
  정리글이 **그 정책 자체를 주제로** 다룰 때만 넣는다(제목·소제목에 공식 명칭이 나오는 경우). 키가 없는 정책 id이거나
  값이 없는 글이면 빌드 실패. 정리글 하단 "관련 지원 정책"(`AUTOGEN:RELATED_POLICIES`, 최대 3개)은
  `detailUrl`이 그 글인 정책 + 이 매핑의 역방향으로 자동 생성된다(같은 메뉴 먼저, 그다음 배정표 순서).
- 카드 링크 가드(숫자 고정이 아니라 규칙): 주 링크는 A등급 상세 / 실제로 있는 `article-*` /
  `https://`로 시작하는 공식 도메인(`.go.kr`로 끝나거나 정부24 `www.gov.kr`) 중 하나여야 하고, C등급 링크·
  `detailUrl` 유무와 링크 종류 불일치·보조 링크 규칙 위반이면 실패. 내부/외부 개수는 빌드 로그에만 출력한다.

## 정리글 추가 · 홈 자동 영역

- 새 정리글 추가 = `pages/article-*.html` + `data/menu-assignment.json`의 `articles`에 1줄.
  메뉴 페이지 "[분야] 지원, 자세히 알아보기" 목록·정리글 모음(`pages/articles.html`)·홈 "최근 정리글"·sitemap 검사는
  `node scripts/build-pages.js`가 자동으로 한다. 글의 보이는 날짜("업데이트 <strong>YYYY.MM.DD</strong>")와
  JSON-LD `dateModified`가 다르면 빌드가 실패한다.
- 홈 "최근 업데이트"는 `data/updates.json`에서 `scope: "content"` 항목만 최신 3건(적으면 있는 만큼) 자동 생성된다.
  `scope: "site"` 항목은 업데이트 기록 페이지에만 "사이트 관리" 표시와 함께 나온다. (`home-cards.json`의 `seasonal`은 더 이상 쓰지 않는다.)
- sitemap lastmod: `scripts/update-sitemap.js`는 전체에 돌리지 않는다. 정리글 lastmod는 빌드가 `dateModified`로 맞춘다.
  그 밖의 페이지는 내용을 실제로 바꾼 페이지만 배포일로 고친다(`?v=`·머리말·꼬리말만 바뀐 페이지는 제외).
- `rss.xml`은 `build-pages.js`가 정리글 + `updates.json`(`scope: "content"`)의 계산기·도구 페이지로 자동 생성하므로 손으로 고치지 않는다.
- 공통 머리말(상단 메뉴 9개·모바일 메뉴)·꼬리말(사이트 소개·문의하기·개인정보처리방침·업데이트 기록·정리글 모음)은
  모든 페이지에 복사돼 있다. 바꿀 때는 스크립트로 일괄 교체하고 `scripts/generate-policy-pages.js` 템플릿도 같이 고친다.

## 작업 시 주의사항

- 콘텐츠 언어는 **한국어**. 새 문구·UI 텍스트는 기존 톤을 따릅니다.
- 새 페이지 추가 시 [sitemap.xml](sitemap.xml)도 갱신하세요.
- `YOUR-DOMAIN.com`, `ca-pub-XXXX`(AdSense) 등은 배포 전 교체되는 **플레이스홀더**입니다 — 임의로 채우지 마세요.
- 외부 의존성·프레임워크를 새로 도입하지 마세요. 정적·무빌드 구조를 유지합니다.
- 아티클·계산기 페이지에 정책 숫자(금액·요율·기준액)를 넣을 때는 `data/*.json`의 키를
  참조하고, 페이지 상단에 `<!-- policy-deps: alias:dot.path, ... -->` 주석으로 선언하세요.
  대응 키가 없으면 먼저 정책 JSON에 키를 만드세요.
- 다른 값에서 계산되는 파생값(예: A × 1.5 = B)을 정책 JSON에 넣을 때는 그 파일 최상위
  `invariants` 배열에도 `{ key, fromKey, multiplier }` 형태로 등록하세요.
- `node scripts/build-pages.js`는 위 선언들을 검사합니다. 선언된 키가 본문에 없거나
  불변식이 어긋나면 빌드가 실패합니다(`exit 1`).
- 사이트 내용·숫자를 바꾸는 작업은 `data/updates.json`에 한 줄을 추가한다 (날짜·유형·`scope`·제목·요약·관련 페이지·공식 출처).
  `scope`는 필수: `"content"`(정책·정리글·계산기 숫자 등 이용자가 알아야 할 내용) 또는 `"site"`(사이트 구조·표시 방식 변경).
  빠지거나 다른 값이면 빌드 실패.
- 정책 값을 새로 넣거나 공식 원문과 대조했으면 `data/value-sources.json`의 해당 그룹 `sourceName`·`sourceUrl`·`verifiedAt`을 갱신한다.
- 정리글 배지의 "공식 자료 확인일" 날짜는 글 전체의 숫자를 공식 자료와 대조했을 때만 바꾼다. 일부만 고치면 "업데이트" 날짜만 바꾼다.

---

## 작업 가이드라인 (Karpathy Guidelines)

LLM 코딩에서 흔한 실수를 줄이기 위한 행동 지침. ([출처](https://github.com/multica-ai/andrej-karpathy-skills/tree/main/skills/karpathy-guidelines))
**원칙: 속도보다 신중함.** 사소한 작업에는 판단껏 적용.

### 1. 코딩 전에 생각하라
**추측하지 말고, 혼란을 숨기지 말고, 트레이드오프를 드러내라.**
- 가정을 명시한다. 불확실하면 묻는다.
- 해석이 여러 개면 임의로 고르지 말고 제시한다.
- 더 단순한 방법이 있으면 말한다. 필요하면 반대 의견을 낸다.
- 불분명하면 멈춘다. 무엇이 헷갈리는지 짚고 질문한다.

### 2. 단순함이 먼저다
**문제를 푸는 최소한의 코드. 추측성 코드 금지.**
- 요청 범위를 넘는 기능 추가 금지.
- 단발성 코드에 추상화 금지.
- 요청하지 않은 "유연성"·"설정 가능성" 금지.
- 불가능한 시나리오에 대한 예외 처리 금지.
- 200줄을 50줄로 줄일 수 있으면 다시 쓴다.
- 자문하라: "시니어 엔지니어가 과하다고 할까?" → 그렇다면 단순화.

### 3. 외과적 변경
**필요한 것만 건드리고, 네가 만든 것만 정리하라.**
- 인접한 코드·주석·서식을 "개선"하지 않는다.
- 망가지지 않은 것을 리팩터링하지 않는다.
- 내 취향과 달라도 기존 스타일에 맞춘다.
- 관련 없는 데드 코드를 발견하면 삭제하지 말고 언급만 한다.
- 내 변경으로 쓰이지 않게 된 import/변수/함수만 제거한다. 기존 데드 코드는 요청 없이 건드리지 않는다.
- 기준: **변경된 모든 줄이 사용자의 요청으로 직접 추적되어야 한다.**

### 4. 목표 기반 실행
**성공 기준을 정의하고, 검증될 때까지 반복하라.**
- "검증 추가" → "잘못된 입력에 대한 테스트를 쓰고 통과시킨다"
- "버그 수정" → "버그를 재현하는 테스트를 쓰고 통과시킨다"
- "X 리팩터링" → "전후로 테스트가 통과하는지 확인한다"
- 다단계 작업은 간단한 계획을 먼저 제시한다:
  ```
  1. [단계] → 검증: [확인 방법]
  2. [단계] → 검증: [확인 방법]
  ```
- 강한 성공 기준은 독립적인 반복을 가능케 한다. 약한 기준("되게 해줘")은 계속 되묻게 만든다.
