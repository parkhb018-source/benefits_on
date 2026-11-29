/**
 * 혜택on 데이터 로더 v2
 * ─────────────────────────────────────────────────────
 * 1) localStorage에 저장된 값 우선 적용 (관리자 페이지에서 저장한 값)
 * 2) 없으면 constants.json / policies.json / matching-rules.json 파일 로드
 * 3) window.POLICY_DATA, window.POLICIES, window.MATCHING_RULES에 노출
 *
 * 관리자 페이지 → 저장 → 모든 페이지 즉시 반영 (새로고침 필요 없음)
 */

(function () {
  const loaderSrc = document.currentScript ? document.currentScript.src.split('?')[0] : '';
  const base      = loaderSrc ? loaderSrc.replace('policy-loader.js', '') : 'data/';

  window.POLICY_DATA        = null;
  window.POLICIES           = null;
  window.MATCHING_RULES     = null;
  window.BENEFIT_CONDITIONS = null;

  /* 글 페이지(JSON-LD 에 Article.dateModified 가 있는 페이지)의 .policy-data-badge 는
     constants.json 기준일이 아니라 그 글의 업데이트 날짜를 보여 준다. 계산기 등 나머지는 기존대로. */
  var ARTICLE_DATE = (function () {
    var nodes = document.querySelectorAll('script[type="application/ld+json"]');
    for (var i = 0; i < nodes.length; i++) {
      try {
        var json = JSON.parse(nodes[i].textContent);
        var items = json['@graph'] || [json];
        for (var j = 0; j < items.length; j++) {
          if (items[j] && items[j]['@type'] === 'Article' && items[j].dateModified) {
            return String(items[j].dateModified).slice(0, 10);
          }
        }
      } catch (e) { /* JSON-LD 파싱 실패 시 기존 동작 */ }
    }
    return '';
  }());

  /* 날짜 배지(안에 <strong> 이 있음)만 바꾼다. 정책 상세의 대상 정보 배지(📋 …, <strong> 없음)는 그대로 둔다. */
  function setBadges(date) {
    document.querySelectorAll('.policy-data-badge').forEach(function (el) {
      if (!el.querySelector('strong')) return;
      el.innerHTML = '✅ <strong>' + date + '</strong> 기준 최신 데이터';
    });
  }

  if (ARTICLE_DATE) setBadges(ARTICLE_DATE);

  // localStorage keys
  var LS_CONSTANTS = 'htkon_constants';
  var LS_POLICIES  = 'htkon_policies';
  var LS_RULES     = 'htkon_rules';

  /* ── JSON 파일 또는 localStorage에서 로드 ── */
  function loadSource(lsKey, filename) {
    var raw = localStorage.getItem(lsKey);
    if (raw) {
      try { return Promise.resolve(JSON.parse(raw)); } catch (e) {
        localStorage.removeItem(lsKey); // 손상된 데이터 제거
      }
    }
    return fetch(base + filename)
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .catch(function (err) {
        console.warn('[혜택on] ' + filename + ' 로드 실패:', err);
        return null;
      });
  }

  /* ── benefit-conditions.json은 scripts/fetch-conditions.js가 만드는 빌드 산출물이라
     관리자 편집 대상이 아니다(localStorage 저장 없이 파일만 읽는다). ── */
  function loadConditions() {
    return fetch(base + 'benefit-conditions.json')
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .catch(function (err) {
        console.warn('[혜택on] benefit-conditions.json 로드 실패:', err);
        return null;
      });
  }

  /* ── 모든 파일 병렬 로드 ── */
  Promise.all([
    loadSource(LS_CONSTANTS, 'constants.json'),
    loadSource(LS_POLICIES,  'policies.json'),
    loadSource(LS_RULES,     'matching-rules.json'),
    loadConditions(),
  ]).then(function (results) {
    var constants   = results[0];
    var policies    = results[1];
    var rules       = results[2];
    var conditions  = results[3];

    window.POLICY_DATA        = constants;
    window.POLICIES           = policies;
    window.MATCHING_RULES     = rules;
    window.BENEFIT_CONDITIONS = conditions;

    if (constants) applyConstants(constants);
    applyPolicies(policies || { policies: [] });
  });

  /* ── 기준값 DOM 반영 ── */
  function applyConstants(data) {
    // [data-policy="path.to.value"] 요소 텍스트 교체
    document.querySelectorAll('[data-policy]').forEach(function (el) {
      var value = getDeep(data, el.dataset.policy);
      if (value !== undefined && value !== null) {
        el.textContent = formatValue(value, el.dataset.policyFormat);
      }
    });

    // [data-policy-default] 입력 기본값
    document.querySelectorAll('[data-policy-default]').forEach(function (el) {
      var value = getDeep(data, el.dataset.policyDefault);
      if (value !== undefined) el.value = value;
    });

    // [data-policy-min] 입력 최솟값
    document.querySelectorAll('[data-policy-min]').forEach(function (el) {
      var value = getDeep(data, el.dataset.policyMin);
      if (value !== undefined) el.min = value;
    });

    // [data-policy-date] 날짜 표시
    document.querySelectorAll('[data-policy-date]').forEach(function (el) {
      el.textContent = data.meta && data.meta.lastUpdated ? data.meta.lastUpdated : '';
    });

    // .policy-data-badge 배지 업데이트 (글 페이지는 위 ARTICLE_DATE 로 이미 채웠으므로 건너뜀)
    if (!ARTICLE_DATE && data.meta && data.meta.lastUpdated) {
      setBadges(data.meta.lastUpdated);
    }

    // 계산기 change 이벤트 발생 (UI 재동기화)
    document.querySelectorAll('[data-policy-default]').forEach(function (el) {
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  /* ── 정책 만료 상태 자동 처리 ── */
  function applyPolicies(policies) {
    var today = new Date().toISOString().split('T')[0];
    var list  = (policies && policies.policies) || [];

    // 만료된 정책에 클래스 추가 (카테고리 페이지의 아티클 카드에 적용 가능)
    list.forEach(function (p) {
      if (p.deadline && p.deadline < today && p.status === 'active') {
        // 해당 정책 링크에 expired 클래스 표시 (선택적)
        document.querySelectorAll('a[href*="' + p.articleUrl + '"]').forEach(function (el) {
          el.classList.add('policy-expired');
        });
      }
    });
  }

  /* ── 관리자 페이지에서 호출: 저장 후 즉시 반영 ── */
  window.htkonApplyConstants = applyConstants;
  window.htkonApplyPolicies  = applyPolicies;

  /* ── 헬퍼: 점 표기법 중첩 값 읽기 ── */
  function getDeep(obj, path) {
    if (!path) return undefined;
    return path.split('.').reduce(function (acc, key) {
      return (acc != null && acc[key] !== undefined) ? acc[key] : undefined;
    }, obj);
  }

  /* ── 헬퍼: 포맷 ── */
  function formatValue(value, fmt) {
    if (fmt === 'currency')     return Number(value).toLocaleString('ko-KR') + '원';
    if (fmt === 'currency-man') return Math.round(Number(value) / 10000).toLocaleString('ko-KR') + '만원';
    if (fmt === 'number')       return Number(value).toLocaleString('ko-KR');
    if (fmt === 'percent')      return value + '%';
    return String(value);
  }
}());
