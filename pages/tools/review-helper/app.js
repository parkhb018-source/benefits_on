// 리뷰 대응도우미 — 화면 로직
// 분류·욕설·빈칸·답글 점검·정책 판단은 js/ 모듈에, 문구는 data/review-helper/*.json 에 있다.
// 이 파일은 상태(메모리) · 해시 라우팅 · DOM 그리기 · GA 이벤트만 담당한다.
// 저장은 가게 설정 하나뿐(js/settings.js, localStorage 키 rh_shop_v1). 리뷰 글·빈칸 값·직접 고친 글·캡쳐 이미지는
// 어디에도 저장하거나 보내지 않는다(localStorage·이벤트·URL 포함).

import {
  TOOL_ID, HUB_URL, PLATFORM_CHIPS, DEFAULT_PLATFORM, DEFAULT_TONE, DESKTOP_MIN_WIDTH, OCR_ENABLED,
} from './js/config.js?v=20261223e';
import { loadData } from './js/data.js?v=20261223e';
import { createAbuseChecker } from './js/abuse.js?v=20261223e';
import { createClassifier } from './js/classify.js?v=20261223e';
import {
  listBlanks, splitTemplate, countBlanksLeft, visibleTones, effectiveTone, templateTexts, EMOJI_TOKEN,
} from './js/fill.js?v=20261223e';
import { policyFlags } from './js/policy.js?v=20261223e';
import { shouldShowChecklist } from './js/report-gate.js?v=20261223e';
import { prepareOcr, recognizeImage, terminateOcr, isOcrBusy } from './js/ocr.js?v=20261223e';
import {
  checkReply, countChars, findPhones, phoneDigits, removePhones, pickMenu, emojiValue, closingLine, composeReply, removeClosing,
} from './js/reply.js?v=20261223e';
import { loadSettings, saveSettings, clearSettings, emptySettings, normalizeSettings } from './js/settings.js?v=20261223e';

const MSG_CHECKING = '아직 확인 중인 정보예요. 공식 안내를 꼭 확인하세요.';
const MSG_STALE = '정책이 바뀌었을 수 있어요. 공식 안내를 확인하세요.';

// 화면은 2개(첫 화면·답변) + 첫 화면에서 여는 캡쳐 + 신고 전 체크리스트. 옛 주소(#paste·#confirm·#result)는 첫 화면으로.
const SCREENS = { home: 'scrHome', capture: 'scrCapture', reply: 'scrReply', report: 'scrReport' };

// 답글 점검 설명(빨간 상자)
const ISSUE_TEXT = {
  phone: '전화번호처럼 보이는 글이 있어요. 손님 개인정보는 답글에 쓰지 않아요.',
  condition: '리뷰를 지우는 조건으로 보상을 약속하는 말은 답글에 쓰지 않아요. 다른 손님도 함께 읽는 글이에요.',
  assert: "'허위'·'거짓'·'주작'처럼 단정하는 말은 쓰지 않아요. 확인한 사실만 적어 주세요.",
  banned: '가게 설정에서 쓰지 않기로 한 말이 들어 있어요',
};

// ===== 작은 SVG =====
const SVG_NS = 'http://www.w3.org/2000/svg';
function svg(paths, size = 16, sw = 2.2) {
  const s = document.createElementNS(SVG_NS, 'svg');
  for (const [k, v] of Object.entries({ width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': sw, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v);
  s.innerHTML = paths;
  return s;
}
const ICON = {
  chevron: '<path d="M6 9l6 6 6-6"/>',
  right: '<path d="M9 6l6 6-6 6"/>',
  pencil: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
  ok: '<circle cx="12" cy="12" r="9"/><path d="M8 12l3 3 5-6"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6"/><path d="M12 16.5h.01"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  pin: '<path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
  star: '<path d="M12 2.8l2.8 5.8 6.3.8-4.6 4.4 1.2 6.3L12 17l-5.7 3.1 1.2-6.3-4.6-4.4 6.3-.8z"/>',
};

// ===== GA4 (assets/js/analytics.js 헬퍼만 사용) =====
// 매개변수에는 PRD §8 의 값(유형 ID·플랫폼 ID·별점·말투·숫자·on/off)만 넣는다. 리뷰 글·가게 이름·메뉴·빈칸 값 금지.
function safe(fn) { try { fn(); } catch (e) { /* 조용히 무시 */ } }
const ev = (name, params) => safe(() => window.track && window.track(name, params || {}));
let toolStarted = false;
function markStart() {
  if (toolStarted) return;
  toolStarted = true;
  safe(() => window.trackToolStart && window.trackToolStart(TOOL_ID));
}

// ===== 상태 (메모리) =====
// 답변 쪽 상태 — 분석하기를 다시 누를 때마다 처음부터
const replyInitial = () => ({
  variant: 0, blanks: {}, edited: null, editing: false, closingOff: false, copied: false,
  checks: {}, typeChecks: {}, warned: [], typesOpen: false, detailsOpen: false,
});
const reviewInitial = () => ({
  text: '', rating: null, starOnly: false, fromOcr: false, ocrRemoved: 0,
  platform: (settings && settings.app) || DEFAULT_PLATFORM, platformPicked: false,
  result: null, type: null, analyzed: false, startSent: false,
});
let settings = null; // 저장된 가게 설정(없으면 null)
let state = null;
let DATA = null;
let dataFailed = false;
let classify = null;

// ===== 요소 캐시 =====
// AdSense auto ads 가 로드 직후 빈/숨김 요소를 잠깐 떼어냈다 되돌리므로, 필요한 요소가 모두 보일 때까지
// init 을 재시도한 뒤 참조를 캐시한다. DOM 조회는 이 캐시($)를 쓴다.
const EL_IDS = [
  'rhDataError', 'topBack', 'topBackText', ...Object.values(SCREENS), 'scrResult',
  'scrHome', 'reviewText', 'pasteBox', 'pasteBtn', 'textClear', 'pasteHint', 'starOnlyBox', 'starOnlyExit', 'starOnlyBtn',
  'phoneWarn', 'phoneRemove', 'goCapture', 'homeSteps', 'ocrTag', 'ocrCleanNote', 'reviewMeta', 'platformChips',
  'appHint', 'appRule', 'ratingChips', 'ratingHint', 'setupCard', 'shopRow', 'shopRowName', 'shopRowSub', 'privacyNote',
  'analyzeBtn', 'analyzeHint', 'deskReset', 'deskDrop', 'deskFile', 'deskDropStatus', 'deskDropToPaste',
  'capFrame', 'capPreview', 'capEmpty', 'capFile', 'capCamera', 'capSheet', 'capSheetTitle', 'capSheetSub', 'capConfirm', 'capToPaste', 'capPrep',
  'midEmpty', 'rightEmpty', 'deskOfficialCard', 'deskOfficial',
  'resTitle', 'resPills', 'resAdvice', 'resAdviceText', 'resStatus', 'resReason', 'resAbuseExtra', 'resSecondary',
  'resToggle', 'resTypeChips', 'resChecksCard', 'resChecks', 'resPolicyName', 'resPolicyLine', 'resPolicyFlag',
  'repList', 'repOfficial', 'repRouteGuide',
  'verdictArea', 'replyBanner', 'replyMain', 'replyToneChips', 'toneNote', 'replyBlankCount', 'previewRevert', 'replyPreview', 'autoHint',
  'editArea', 'editText', 'editRevert', 'checkArea', 'altRow', 'variantNext', 'variantNo', 'editOpen',
  'replyDock', 'copyToast', 'copyToastText', 'replyCopy', 'afterCopy', 'copyAgain', 'nextReview', 'editDone', 'copyHint',
  'settingsLayer', 'setName', 'setNameErr', 'setClosing', 'setMenus', 'setMenuInput', 'setBanned', 'setBannedInput',
  'setEmojiOn', 'setEmojis', 'setApps', 'setLater', 'setSave', 'setReset', 'setResetErr', 'settingsToast',
  'blankLayer', 'blankH', 'blankMeaning', 'blankLabel', 'blankInput', 'blankExample', 'blankClear', 'blankNext',
  'confirmLayer', 'confirmH', 'confirmP', 'confirmOk', 'confirmCancel',
];
const el = {};
const $ = (id) => el[id] || document.getElementById(id);

// ===== 작은 DOM 도우미 =====
function h(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'text') node.textContent = v;
    else if (k === 'class') node.className = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of [].concat(children)) if (c !== null && c !== undefined && c !== false) node.append(c);
  return node;
}
const show = (id, on) => { $(id).hidden = !on; };
// 한글 조합 중인 키 입력(Enter 로 글자를 확정하는 중)
const composing = (e) => e.isComposing || e.keyCode === 229;

// ===== 저장소(가게 설정만) =====
function storage() {
  try { return window.localStorage; } catch (e) { return null; }
}
const settingsOpts = () => ({
  emojiChoices: DATA ? DATA.templates.emoji.choices : [],
  platformIds: PLATFORM_CHIPS.map((c) => c.id),
  toneIds: DATA ? DATA.templates.tones.map((t) => t.id) : ['polite', 'short', 'sincere'],
});
const hasShop = () => !!(settings && settings.shopName);
function persist() { saveSettings(storage(), settings || emptySettings(settingsOpts()), settingsOpts()); }

// ===== 데이터 조회 =====
const typeById = (id) => DATA.types.types.find((t) => t.id === id);
const platformById = (id) => DATA.platforms.platforms.find((p) => p.id === id);
const chipById = (id) => PLATFORM_CHIPS.find((c) => c.id === id);
// 지금 보여 줄 말투 — 유형에서 숨긴 말투(hiddenTones)를 골라 뒀으면 '정중하게'로. state.tone 은 그대로 둔다.
const currentTone = () => effectiveTone(DATA.templates, state.type, state.tone);

// 욕설·모욕이 감지되면 '신고대상은 아닙니다' 계열 문구를 쓰지 않는다(types.json displayRules 1, PRD §10-3).
function statusFor(type) {
  let key = type.reportStatus;
  if (state.result && state.result.abusive && (key === 'not_target' || key === 'principle_not_target')) key = 'may_review';
  return DATA.types.reportStatuses[key];
}

// 신고 전 체크리스트는 현재 선택된 유형(사장님이 바꾼 유형 포함) 기준으로만 보여 준다(types.json reportCandidateStatuses).
const checklistOn = () => !!state.result && shouldShowChecklist(state.type, state.result.abusive, DATA.types);

function policyLine(p, withVerified) {
  const pol = p.policy;
  if (!pol.effectiveDate) return `${pol.title} · ${pol.versionLabel}`;
  return `${pol.title} · ${pol.effectiveDate} 시행` + (withVerified && pol.verifiedDate ? ` · 확인일 ${pol.verifiedDate}` : '');
}
function policyFlagText(p) {
  const f = policyFlags(p, DATA.platforms.staleAfterDays);
  if (f.checking) return MSG_CHECKING;
  if (f.stale) return MSG_STALE;
  return '';
}

// ===== 화면 전환 (해시 라우팅) =====
const mq = window.matchMedia(`(min-width: ${DESKTOP_MIN_WIDTH}px)`);
const isDesktop = () => mq.matches;

function currentRoute() {
  const r = location.hash.replace(/^#/, '');
  return SCREENS[r] ? r : 'home';
}
function navigate(route) {
  if (currentRoute() === route && location.hash) applyRoute(true);
  else location.hash = '#' + route;
}
function replaceRoute(route) {
  history.replaceState(null, '', '#' + route);
  applyRoute(false);
}

function applyRoute(userNav) {
  const raw = location.hash.replace(/^#/, '');
  if (raw && !SCREENS[raw] && !isDesktop()) return replaceRoute('home'); // 옛 주소(#paste·#confirm·#result 등)
  const route = currentRoute();
  if (isDesktop()) {
    show('scrCapture', false);
    show('scrHome', true);
    for (const id of ['scrResult', 'scrReply', 'deskOfficialCard']) show(id, state.analyzed);
    show('scrReport', state.analyzed && checklistOn());
    show('midEmpty', !state.analyzed);
    show('rightEmpty', !state.analyzed);
    setTopBack('home');
    renderHome();
    return;
  }
  if (['report', 'reply'].includes(route) && !state.analyzed) return replaceRoute('home');

  for (const [r, id] of Object.entries(SCREENS)) show(id, r === route);
  show('scrResult', false);
  show('deskOfficialCard', false);
  show('midEmpty', false);
  show('rightEmpty', false);
  setTopBack(route);
  if (route === 'home') renderHome();
  // Tesseract 는 캡쳐 화면에 들어올 때만 준비하고, 화면을 떠나면 (작업 중이 아닐 때) 정리한다
  if (route === 'capture') prepareCapture();
  else if (!isOcrBusy()) terminateOcr();
  if (route === 'report') ev('review_helper_checklist_open', { platform: state.platform });
  if (userNav) {
    window.scrollTo(0, 0);
    const head = $(SCREENS[route]).querySelector('h2');
    if (head) head.focus({ preventScroll: true });
  }
}

// 상단 한 줄의 왼쪽 링크: 첫 화면은 무료도구(허브), 답변·캡쳐는 첫 화면, 체크리스트는 답변 화면
function setTopBack(route) {
  const map = { home: ['무료도구', HUB_URL], capture: ['다시 입력', '#home'], reply: ['다시 입력', '#home'], report: ['답변 초안', '#reply'] };
  const [text, href] = map[route] || map.home;
  $('topBackText').textContent = text;
  $('topBack').setAttribute('href', href);
}

// ===== 겹쳐 뜨는 창(가게 설정·빈칸 입력·확인창) — 휴대폰 뒤로가기로 그 창만 닫히게 history state 를 쓴다 =====
const layers = []; // 열린 순서: 'settings' | 'blank' | 'confirm'
const LAYER_EL = { settings: 'settingsLayer', blank: 'blankLayer', confirm: 'confirmLayer' };
const openers = {};
let discardSettings = false;
let afterPop = null;

function openLayer(name, focusEl) {
  openers[name] = document.activeElement;
  layers.push(name);
  history.pushState({ rhLayer: layers.length }, '');
  show(LAYER_EL[name], true);
  document.body.classList.add('rh-lock');
  const panel = $(LAYER_EL[name]).querySelector('.rh-panel');
  if (panel) panel.style.transform = '';
  setTimeout(() => (focusEl || $(LAYER_EL[name]).querySelector('h2')).focus({ preventScroll: true }), 30);
}
// 창을 닫는 버튼은 모두 history.back() — 실제로 닫는 일은 popstate 에서 한다(뒤로가기와 같은 길)
const closeLayer = () => history.back();

function onPopState() {
  const depth = (history.state && history.state.rhLayer) || 0;
  while (layers.length > depth) {
    const top = layers[layers.length - 1];
    if (top === 'settings' && !discardSettings && settingsDirty()) {
      // 고친 내용이 있는데 닫으려 함 → 창은 그대로 두고 확인창
      history.pushState({ rhLayer: layers.length }, '');
      askDiscardSettings();
      return;
    }
    layers.pop();
    hideLayer(top);
  }
  discardSettings = false;
  // 창이 다 닫힌 뒤에 할 일(확인창 오른쪽 버튼 → 빈칸 입력창 열기 등). 닫히기 전에 새 창을 열면 history 가 꼬인다.
  const after = afterPop;
  afterPop = null;
  if (after) after();
}

function hideLayer(name) {
  show(LAYER_EL[name], false);
  if (!layers.length) document.body.classList.remove('rh-lock');
  if (name === 'blank') renderReply();
  const back = openers[name];
  if (back && document.contains(back) && !back.hidden) back.focus({ preventScroll: true });
}

// 확인창: ok = 왼쪽(사라지는 쪽), cancel = 오른쪽 기본 버튼(안전한 쪽)
// onCancel 은 오른쪽 버튼을 눌렀을 때만, 확인창이 닫힌 뒤에 부른다(뒤로가기·Esc 로 닫으면 부르지 않음).
let confirmCfg = null;
function openConfirm(cfg) {
  confirmCfg = cfg;
  $('confirmH').textContent = cfg.title;
  $('confirmP').textContent = cfg.desc;
  $('confirmOk').textContent = cfg.ok;
  $('confirmCancel').textContent = cfg.cancel;
  openLayer('confirm', $('confirmCancel'));
}
function askDiscardSettings() {
  openConfirm({
    title: '저장하지 않고 닫을까요?', desc: '지금 입력한 가게 설정이 사라져요.', ok: '닫기', cancel: '계속 쓰기',
    onOk: () => { discardSettings = true; history.go(-2); },
  });
}
// 직접 고친 뒤에 말투·문안·유형을 바꾸려 하면 묻는다
function guardEdited(action) {
  if (state.edited === null) { action(); return; }
  openConfirm({
    title: '직접 고친 내용이 사라져요', desc: '말투·문안·유형을 바꾸면 처음 문안으로 돌아가요.', ok: '바꾸기', cancel: '계속 고치기',
    onOk: () => {
      history.back();
      state.edited = null;
      state.editing = false;
      action();
    },
  });
}

// 창 안에서 Tab 이 창 밖으로 나가지 않게, Esc 는 닫기
function onLayerKey(e) {
  if (!layers.length) return;
  const box = $(LAYER_EL[layers[layers.length - 1]]);
  if (e.key === 'Escape') { e.preventDefault(); closeLayer(); return; }
  if (e.key !== 'Tab') return;
  const items = [...box.querySelectorAll('button, input, textarea, [href], [tabindex]:not([tabindex="-1"])')].filter((n) => !n.disabled && n.offsetParent !== null);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  else if (!box.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
}

// 아래로 내려 닫기(모바일 창 위쪽 손잡이)
function bindDragClose(panel) {
  const zone = panel.querySelector('[data-drag-close]');
  let startY = null;
  zone.addEventListener('pointerdown', (e) => {
    if (isDesktop()) return;
    startY = e.clientY;
    panel.classList.add('is-dragging');
    zone.setPointerCapture(e.pointerId);
  });
  zone.addEventListener('pointermove', (e) => {
    if (startY === null) return;
    panel.style.transform = `translateY(${Math.max(0, e.clientY - startY)}px)`;
  });
  const end = (e) => {
    if (startY === null) return;
    const dy = e.clientY - startY;
    startY = null;
    panel.classList.remove('is-dragging');
    panel.style.transform = '';
    if (dy > 80) closeLayer();
  };
  zone.addEventListener('pointerup', end);
  zone.addEventListener('pointercancel', end);
}

// ===== 첫 화면 =====
const entered = () => state.starOnly || state.text.trim() !== '';

function renderHome() {
  if (!state) return;
  const desk = isDesktop();
  const on = entered();
  const filled = state.text !== '';
  $('scrHome').classList.toggle('is-entered', on);
  show('pasteBox', !state.starOnly);
  $('pasteBox').classList.toggle('is-empty', !filled);
  $('pasteBox').classList.toggle('is-filled', filled);
  show('pasteBtn', !filled);
  show('textClear', filled);
  if (filled) show('pasteHint', false);
  show('starOnlyBox', state.starOnly);
  show('goCapture', !on && OCR_ENABLED);
  show('starOnlyBtn', !state.starOnly && (!on || desk));
  show('homeSteps', !on);
  show('deskDrop', OCR_ENABLED && !state.starOnly);
  show('ocrTag', state.fromOcr && !state.starOnly && filled);
  $('ocrCleanNote').textContent = state.ocrRemoved ? `읽다가 깨진 줄 ${state.ocrRemoved}개를 뺐어요. 리뷰와 상관없는 줄이 남아 있다면 지워 주세요.` : '';
  show('ocrCleanNote', state.ocrRemoved > 0);
  show('phoneWarn', !state.starOnly && findPhones(state.text).length > 0);
  show('reviewMeta', on || desk);
  show('privacyNote', on || desk);
  show('setupCard', !hasShop());
  show('shopRow', hasShop());
  if (hasShop()) {
    $('shopRowName').textContent = settings.shopName;
    const sub = [];
    if (settings.menus.length) sub.push(`대표 메뉴 ${settings.menus.length}개`);
    if (settings.closing) sub.push('맺음말 있음');
    if (settings.emojiOn && settings.emojis.length) sub.push('이모티콘 켜짐');
    $('shopRowSub').textContent = sub.length ? sub.join(', ') : '답글 첫머리에 가게 이름이 들어가요';
  }
  renderPlatformChips();
  renderRatingChips();
  const ready = state.starOnly ? state.rating !== null : state.text.trim() !== '';
  $('analyzeBtn').disabled = !ready;
  $('analyzeHint').textContent = state.starOnly ? '별점을 고르면 누를 수 있어요' : '리뷰를 넣으면 누를 수 있어요';
  show('analyzeHint', !ready);
  autoGrow();
}

function autoGrow() {
  const ta = $('reviewText');
  if (ta.value !== state.text) ta.value = state.text;
  ta.style.height = '';
  if (state.text) ta.style.height = `${Math.min(260, Math.max(112, ta.scrollHeight + 2))}px`;
}

function appTile(c, pressed, attr) {
  const inner = c.icon
    ? h('img', { src: c.icon, alt: '', width: 66, height: 66 })
    : h('span', { class: 'rh-app-etc' }, [h('span', { class: 'rh-app-nv' }, [svg(ICON.pin, 24)]), c.label]);
  return h('button', { type: 'button', class: 'rh-app-t', [attr]: c.id, 'aria-pressed': String(pressed), 'aria-label': c.label }, [inner]);
}

function renderPlatformChips() {
  $('platformChips').replaceChildren(...PLATFORM_CHIPS.map((c) => appTile(c, state.platform === c.id, 'data-platform')));
  show('appHint', !!(settings && settings.app && settings.app === state.platform && !state.platformPicked));
  const p = DATA && platformById(state.platform);
  const rules = p && Array.isArray(p.replyRules) ? p.replyRules : [];
  $('appRule').textContent = rules.map((r) => r.text).join(' ');
  show('appRule', rules.length > 0);
}

function renderRatingChips() {
  $('ratingHint').textContent = state.starOnly ? '꼭 골라 주세요' : '선택';
  $('ratingHint').classList.toggle('is-required', state.starOnly);
  $('ratingChips').replaceChildren(...[1, 2, 3, 4, 5].map((n) => {
    const icon = svg(ICON.star, 34, 0);
    icon.setAttribute('stroke', 'none');
    icon.querySelector('path').setAttribute('fill', state.rating !== null && n <= state.rating ? 'var(--star)' : 'var(--off-bg)');
    return h('button', { type: 'button', class: 'rh-star', 'data-rating': String(n), 'aria-label': `별점 ${n}점`, 'aria-pressed': String(state.rating === n) }, [icon]);
  }));
}

async function pasteFromClipboard() {
  let text = null;
  try {
    if (navigator.clipboard && navigator.clipboard.readText) text = await navigator.clipboard.readText();
  } catch (e) { text = null; }
  if (text && text.trim()) {
    setReviewText(text, false);
    ev('review_helper_paste_button', { result: 'ok' });
    sendStart('paste');
  } else {
    show('pasteHint', true);
    $('reviewText').focus();
    ev('review_helper_paste_button', { result: 'denied' });
  }
}

function setReviewText(text, fromOcr, removed = 0) {
  state.text = text;
  state.fromOcr = fromOcr;
  state.ocrRemoved = removed;
  markStart();
  renderHome();
}

function sendStart(method) {
  markStart();
  if (state.startSent) return;
  state.startSent = true;
  ev('review_helper_start', { method });
}

// ===== 분석 =====
function analyze() {
  if (!DATA) {
    if (dataFailed) show('rhDataError', true);
    return;
  }
  if ($('analyzeBtn').disabled) return;
  // 별점만 모드는 빈 글로 분석해 지금의 T11 판정을 그대로 탄다
  const r = classify(state.starOnly ? '' : state.text, state.rating);
  state.result = r;
  state.type = r.main;
  state.analyzed = true;
  Object.assign(state, replyInitial());
  const typeId = r.main || 'none';
  safe(() => window.trackToolRun && window.trackToolRun(TOOL_ID, { type_id: typeId, platform: state.platform }));
  ev('review_helper_analyze', { type_id: typeId, platform: state.platform, rating: state.rating === null ? 'none' : state.rating });
  renderAll();
  if (isDesktop()) applyRoute(false);
  else navigate('reply');
}

function setType(id) {
  if (id === state.type) { state.typesOpen = false; renderAll(); return; }
  guardEdited(() => {
    const from = state.type;
    state.type = id;
    state.typesOpen = false;
    state.variant = 0;
    state.copied = false;
    state.typeChecks = {}; // 확인해 볼 점은 유형마다 다르다(신고 전 체크리스트 state.checks 는 그대로)
    ev('review_helper_type_change', { from: from || 'none', to: id });
    renderAll();
    if (isDesktop()) applyRoute(false);
  });
}

function renderAll() {
  renderResult();
  renderReport();
  renderReply();
}

// ===== PC 가운데 열: 분석 결과 =====
function renderResult() {
  if (!state.result) return;
  const type = state.type ? typeById(state.type) : null;
  const typed = !!type;

  $('resTitle').textContent = typed ? type.result.title : '유형을 골라 주세요';
  show('resPills', typed);
  show('resAdvice', typed);
  show('resChecksCard', typed);
  if (typed) {
    const pills = [...type.result.pills];
    if (state.result.vulgar) pills.push('거친 표현');
    $('resPills').replaceChildren(...pills.map((t) => h('li', { text: t })));
    const st = statusFor(type);
    $('resAdviceText').textContent = type.result.advice;
    $('resStatus').textContent = st.message;
    $('resStatus').classList.toggle('is-caution', st.tone === 'caution');
    $('resReason').textContent = type.result.reason ? `이유: ${type.result.reason}` : '';
    $('resChecks').replaceChildren(...type.result.checks.map((t) => h('li', { text: t })));
  }
  show('resReason', typed && !!type.result.reason);
  show('resAbuseExtra', typed && state.result.abusive && state.type !== 'T12');

  const others = secondaryLabels();
  $('resSecondary').textContent = others.length ? `함께 감지된 유형: ${others.join(', ')}` : '';
  show('resSecondary', others.length > 0);

  const open = state.typesOpen || !typed;
  show('resToggle', typed);
  $('resToggle').setAttribute('aria-expanded', String(open));
  $('resToggle').textContent = open ? '닫기' : '유형이 맞지 않나요? 바꾸기';
  show('resTypeChips', open);
  $('resTypeChips').replaceChildren(...DATA.types.types.map((t) => h('button', {
    type: 'button', class: 'rh-chip rh-chip--pill', 'data-type': t.id,
    'aria-pressed': String(state.type === t.id), text: t.shortLabel,
  })));

  const p = platformById(state.platform);
  $('resPolicyName').textContent = p.name;
  $('resPolicyLine').textContent = policyLine(p, false);
  const flag = policyFlagText(p);
  $('resPolicyFlag').textContent = flag;
  show('resPolicyFlag', !!flag);

  const checklist = checklistOn();
  if (isDesktop()) show('scrReport', checklist);
  show('repRouteGuide', checklist);
}

const secondaryLabels = () => state.result.secondary.filter((id) => id !== state.type).map((id) => typeById(id).shortLabel);

// ===== 신고 전 체크리스트 + 공식 안내 =====
function renderReport() {
  if (!DATA) return;
  const items = [...DATA.checklist.items].sort((a, b) => a.order - b.order);
  $('repList').replaceChildren(...items.map((it) => {
    const b = it.basis.find((x) => x.platformId === state.platform);
    const unverified = !b || b.verified === false || !b.ref;
    const basisText = [b && b.ref ? `근거: ${b.ref}` : '', unverified ? '공식 원문으로 확인되지 않은 항목이에요' : '']
      .filter(Boolean).join(' · ');
    const id = `chk-${it.id}`;
    return h('li', { class: 'rh-check-row' }, [
      h('label', { for: id }, [
        h('input', { type: 'checkbox', id, 'data-check': it.id, checked: !!state.checks[it.id] }),
        h('span', { text: it.text }),
      ]),
      h('p', { class: 'rh-basis' + (unverified ? ' rh-basis-unverified' : ''), text: basisText }),
    ]);
  }));
  for (const listId of ['repOfficial', 'deskOfficial']) {
    $(listId).replaceChildren(...DATA.platforms.platforms.map((p) => {
      const flag = policyFlagText(p);
      const text = h('div', { class: 'rh-official-text' }, [
        h('strong', { text: p.name }),
        h('span', { text: policyLine(p, true) }),
        !p.policy.officialUrl && p.policy.officialUrlNote ? h('span', { text: p.policy.officialUrlNote }) : null,
        flag ? h('span', { class: 'rh-policy-flag', text: flag }) : null,
      ]);
      const link = p.policy.officialUrl ? h('a', {
        class: 'rh-more', href: p.policy.officialUrl, target: '_blank', rel: 'noopener noreferrer',
        'data-policy-link': p.id, 'aria-label': `${p.name} 공식 안내 열기 (새 탭)`, text: '열기',
      }) : null;
      return h('li', {}, [text, link]);
    }));
  }
}

// 정적 섹션 '공식 신고 경로 안내'(접힘)를 열고 그쪽으로 옮긴다.
// 해시 라우팅을 쓰므로 앵커(href="#…")로 이동하면 라우터가 화면을 바꾼다 — 해시는 건드리지 않는다.
function openRouteGuide() {
  const details = document.getElementById('routeH').closest('details');
  details.open = true;
  details.querySelector('summary').focus({ preventScroll: true });
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  details.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
}

// ===== 답변 화면 =====
// 자동으로 채우는 값: [가게 이름] = 가게 설정, [메뉴명] = 리뷰 글에 나온 대표 메뉴
function autoValues() {
  const out = {};
  for (const b of DATA.templates.blanks) if (b.autoFill === 'shopNameInput' && hasShop()) out[b.token] = settings.shopName;
  const menu = settings && !state.starOnly ? pickMenu(settings.menus, state.text) : null;
  if (menu) out['[메뉴명]'] = menu;
  return out;
}
// 사장님이 빈칸 창에서 고친 값(비워 두기 포함)이 자동 값보다 먼저
const blankValueOf = (token, auto) => (token in state.blanks ? state.blanks[token] : (auto[token] || ''));

function replyModel() {
  const tone = currentTone();
  const texts = templateTexts(DATA.templates, state.type, tone);
  const n = texts.length;
  const idx = n ? state.variant % n : 0;
  const raw = n ? texts[idx] : '';
  const auto = autoValues();
  const values = { ...auto, ...state.blanks, [EMOJI_TOKEN]: emojiValue(DATA.templates.emoji, settings) };
  const segs = splitTemplate(raw, values);
  const body = segs.map((s) => s.text).join('');
  const closingFull = closingLine(DATA.templates.emoji, settings, state.type);
  const closing = state.closingOff ? '' : closingFull;
  const composed = composeReply(body, closing);
  const text = state.edited !== null ? state.edited : composed;
  return { tone, n, idx, raw, auto, values, segs, body, closing, closingFull, composed, text };
}

// 미리보기 조각(시작 위치 포함): plain · tape(안 채운 빈칸) · auto(가게 설정으로 채움) · filled(사장님이 채움) · sign(맺음말)
function previewPieces(m) {
  const pieces = [];
  let at = 0;
  for (const s of m.segs) {
    let kind = 'plain';
    if (s.blank) kind = 'tape';
    else if (s.token && s.token !== EMOJI_TOKEN) kind = !(s.token in state.blanks) && m.auto[s.token] ? 'auto' : 'filled';
    pieces.push({ kind, token: s.token, text: s.text, start: at });
    at += s.text.length;
  }
  if (m.closing) {
    pieces.push({ kind: 'plain', text: '\n', start: at });
    pieces.push({ kind: 'sign', text: m.closing, start: at + 1 });
  }
  return pieces;
}

// 글 조각을 문제 위치(ranges)에 맞춰 빨간 물결 밑줄로 감싼다
function markBad(text, offset, ranges) {
  const nodes = [];
  let i = 0;
  for (const r of ranges) {
    const s = Math.max(r.start - offset, i);
    const e = Math.min(r.end - offset, text.length);
    if (e <= s) continue;
    if (s > i) nodes.push(document.createTextNode(text.slice(i, s)));
    nodes.push(h('span', { class: 'rh-bad', text: text.slice(s, e) }));
    i = e;
  }
  if (i < text.length) nodes.push(document.createTextNode(text.slice(i)));
  return nodes;
}

function blankMeta(token) {
  return DATA.templates.blanks.find((b) => b.token === token) || { token, name: token.replace(/^\[|\]$/g, ''), meaning: '', example: '' };
}

function renderReply() {
  if (!state || !state.result || !DATA) return;
  const type = state.type ? typeById(state.type) : null;
  renderVerdict(type);
  $('replyBanner').textContent = type ? type.replyBanner : '가운데에서 리뷰 유형을 고르면 답변 초안이 나와요.';
  $('replyBanner').classList.toggle('is-caution', !!(type && type.caution));

  const typed = !!type;
  const editing = typed && state.editing;
  show('replyMain', typed && !editing);
  show('editArea', editing);
  show('checkArea', typed);
  show('altRow', typed && !editing);

  // 아래 고정 버튼
  show('replyCopy', !editing && !state.copied);
  $('replyCopy').disabled = !typed;
  show('copyHint', !typed);
  show('afterCopy', typed && !editing && state.copied);
  show('editDone', editing);
  if (!typed) { show('copyToast', false); return; }

  const m = replyModel();
  // 말투(세그먼트) — hiddenTones 에 걸리면 2칸
  const tones = visibleTones(DATA.templates, state.type);
  $('replyToneChips').classList.toggle('is-two', tones.length === 2);
  $('replyToneChips').replaceChildren(...tones.map((t) => h('button', {
    type: 'button', class: 'rh-tone', 'data-tone': t.id, 'aria-pressed': String(m.tone === t.id), text: t.label,
  })));
  show('toneNote', tones.length < DATA.templates.tones.length);

  const res = checkNow(m);
  warnOnce(res.issues);

  if (editing) {
    if ($('editText').value !== m.text) $('editText').value = m.text;
  } else {
    renderPreview(m, res);
  }
  renderCheck(m, res);

  // 다른 문안 보기 — 문안이 1개뿐이면 숨김
  show('variantNext', m.n > 1);
  $('variantNo').textContent = `${m.idx + 1} / ${m.n}`;
}

function renderPreview(m, res) {
  const ranges = res.issues.filter((i) => i.kind !== 'length');
  const edited = state.edited !== null;
  $('replyBlankCount').classList.toggle('is-edited', edited);
  show('previewRevert', edited);
  if (edited) {
    $('replyBlankCount').textContent = '직접 고친 글';
    $('replyPreview').replaceChildren(...markBad(m.text, 0, ranges));
    show('autoHint', false);
    return;
  }
  const left = countBlanksLeft(m.raw, m.values);
  $('replyBlankCount').textContent = left ? `빈칸 ${left}곳` : '빈칸 없음';
  const pieces = previewPieces(m);
  const nodes = [];
  for (const p of pieces) {
    if (p.kind === 'tape') {
      const meta = blankMeta(p.token);
      nodes.push(h('button', { type: 'button', class: 'rh-tape', 'data-blank-open': p.token, 'aria-label': `빈칸 ${meta.name} 채우기` }, [svg(ICON.pencil, 12, 2.4), meta.name]));
    } else if (p.kind === 'auto' || p.kind === 'filled') {
      const meta = blankMeta(p.token);
      nodes.push(h('button', { type: 'button', class: p.kind === 'auto' ? 'rh-auto' : 'rh-filled', 'data-blank-open': p.token, 'aria-label': `${meta.name}: ${p.text} (눌러서 고치기)` }, markBad(p.text, p.start, ranges)));
    } else if (p.kind === 'sign') {
      nodes.push(h('span', { class: 'rh-sign' }, markBad(p.text, p.start, ranges)));
    } else {
      nodes.push(...markBad(p.text, p.start, ranges));
    }
  }
  $('replyPreview').replaceChildren(...nodes);
  show('autoHint', pieces.some((p) => p.kind === 'auto'));
}

const limitOf = () => {
  const p = platformById(state.platform);
  return p && p.replyLimit ? p.replyLimit.chars : null;
};

// 답글 점검. [연락 방법]에 사장님이 넣은 가게 번호는 phone 경고에서 뺀다(번호는 state.blanks 에만 있고 저장하지 않음).
// 직접 고치기 전에는 그 빈칸 자리만, 직접 고친 글이면 글 어디든 같은 번호를 뺀다.
const CONTACT_TOKEN = '[연락 방법]';
function checkNow(m) {
  const own = state.blanks[CONTACT_TOKEN];
  const shopRanges = state.edited !== null ? null : previewPieces(m)
    .filter((p) => p.kind === 'filled' && p.token === CONTACT_TOKEN)
    .map((p) => ({ start: p.start, end: p.start + p.text.length }));
  return checkReply(m.text, {
    banned: settings ? settings.banned : [], limit: limitOf(),
    shopPhones: typeof own === 'string' ? phoneDigits(own) : [], shopRanges,
  });
}

function renderCheck(m, res) {
  const short = chipById(state.platform).short;
  const listed = res.issues.filter((i) => i.kind !== 'length');
  const places = listed.length + (res.over ? 1 : 0);
  const ok = places === 0;
  const status = ok ? '점검 이상 없음' : (listed.length === 0 ? `${res.over}자 넘었어요` : `고칠 곳 ${places}곳`);
  const nodes = [
    h('div', { class: 'rh-meter' }, [
      h('span', { class: 'rh-ok' + (ok ? '' : ' is-bad') }, [svg(ok ? ICON.ok : ICON.alert, 16, 2.4), status]),
      res.limit ? h('span', { class: 'rh-count' }, [`${short} `, h('b', { class: res.over ? 'is-over' : null, text: res.count.toLocaleString('ko-KR') }), ` / ${res.limit.toLocaleString('ko-KR')}자`])
        : h('span', { class: 'rh-count' }, [h('b', { text: res.count.toLocaleString('ko-KR') }), '자']),
    ]),
  ];
  const bar = h('i', { class: res.over ? 'is-over' : null });
  bar.style.width = `${res.limit ? Math.min(100, Math.round((res.count / res.limit) * 100)) : 0}%`;
  nodes.push(h('div', { class: 'rh-bar', 'aria-hidden': 'true' }, [bar]));

  if (listed.length) {
    nodes.push(h('div', { class: 'rh-issue', role: 'status' }, [
      h('p', { class: 'rh-issue-h' }, [h('span', {}, [svg(ICON.alert, 17), `고칠 곳 ${listed.length}곳`])]),
      ...listed.map((iss, n) => h('div', { class: 'rh-issue-item' }, [
        h('p', { class: 'rh-issue-p', text: iss.kind === 'banned' ? `${ISSUE_TEXT.banned}: ${iss.word}` : ISSUE_TEXT[iss.kind] }),
        h('button', { type: 'button', class: 'rh-fix', 'data-fix': String(n) }, ['그 문장 고치기']),
      ])),
    ]));
  }
  if (res.over) {
    const closingNow = state.edited !== null ? (m.closingFull && m.text.includes(m.closingFull) ? m.closingFull : '') : m.closing;
    const save = closingNow ? (state.edited !== null ? countChars(m.text) - countChars(removeClosing(m.text, closingNow)) : countChars(`\n${closingNow}`)) : 0;
    nodes.push(h('div', { class: 'rh-shorten' }, [
      h('p', { text: `${short} 답글은 ${res.limit.toLocaleString('ko-KR')}자까지예요.` }),
      closingNow
        ? h('button', { type: 'button', class: 'rh-fix', id: 'closingRemove' }, [`맺음말 빼기 −${save}자`])
        : h('button', { type: 'button', class: 'rh-fix', 'data-fix': 'length' }, ['그 문장 고치기']),
    ]));
  }
  $('checkArea').replaceChildren(...nodes);
  $('checkArea')._issues = listed;
}

// 같은 분석 안에서 종류별로 한 번만 보낸다
function warnOnce(issues) {
  for (const i of issues) {
    if (state.warned.includes(i.kind)) continue;
    state.warned.push(i.kind);
    ev('review_helper_check_warn', { kind: i.kind });
  }
}

// 맨 위 요약(모바일): 미분류 고르기 / 신고 검토 주황 상자 / 요약 한 줄 + 자세히
function renderVerdict(type) {
  const area = $('verdictArea');
  const chips = () => h('div', { class: 'rh-typepick', role: 'group', 'aria-label': '리뷰 유형 고르기' }, DATA.types.types.map((t) => h('button', {
    type: 'button', class: 'rh-tchip', 'data-type': t.id, 'aria-pressed': String(state.type === t.id), text: t.shortLabel,
  })));
  if (!type) {
    const quote = state.starOnly ? `글 없이 별점${state.rating ? ` ${state.rating}점` : ''}만 남긴 리뷰` : `"${state.text.trim()}"`;
    area.replaceChildren(h('div', { class: 'rh-pick' }, [
      h('b', { text: '어떤 리뷰인지 정하지 못했어요' }),
      h('p', { text: '가장 가까운 유형을 골라 주세요. 고르면 바로 답글이 나와요.' }),
      chips(),
    ]), h('p', { class: 'rh-reviewq' }, ['받은 리뷰', h('span', { text: quote })]));
    return;
  }
  const st = statusFor(type);
  const typeBtn = h('button', { type: 'button', class: 'rh-type', id: 'typeToggle', 'aria-expanded': String(state.typesOpen), 'aria-label': `리뷰 유형 ${type.shortLabel} (눌러서 바꾸기)` }, [type.shortLabel, svg(ICON.chevron, 14, 2.4)]);
  const p = platformById(state.platform);
  const flag = policyFlagText(p);
  const policy = h('div', { class: 'rh-policy-row' }, [
    h('div', { class: 'rh-policy-text' }, [h('strong', { text: p.name }), h('span', { class: 'rh-muted', text: policyLine(p, false) }), flag ? h('span', { class: 'rh-policy-flag', text: flag }) : null]),
    h('a', { class: 'rh-more', href: '#report', text: '자세히 보기' }),
  ]);

  if (checklistOn()) {
    area.replaceChildren(h('div', { class: 'rh-caution' }, [
      h('div', { class: 'rh-caution-h' }, [typeBtn, h('h3', { text: type.result.title })]),
      state.typesOpen ? chips() : null,
      h('p', { class: 'rh-caution-st', text: st.message }),
      state.result.abusive && state.type !== 'T12' ? h('p', { class: 'rh-caution-x', text: '욕설·비방 표현도 감지됐어요. 신고 전 체크리스트를 확인하세요.' }) : null,
      ...type.result.checks.map((c, i) => h('label', { class: 'rh-check' }, [
        h('input', { type: 'checkbox', 'data-tcheck': String(i), checked: !!state.typeChecks[i] }), h('span', { class: 'rh-box', 'aria-hidden': 'true' }), h('span', { text: c }),
      ])),
      h('a', { class: 'rh-go2', href: '#report' }, ['신고 전 체크리스트 보기', svg(ICON.right, 16)]),
      h('div', { class: 'rh-policy-mini' }, [policy]),
    ]));
    return;
  }
  const more = h('button', { type: 'button', class: 'rh-more-btn', id: 'detailsToggle', 'aria-expanded': String(state.detailsOpen) }, ['자세히', svg(ICON.chevron, 16, 2)]);
  const others = secondaryLabels();
  area.replaceChildren(...[
    h('div', { class: 'rh-verdict' }, [typeBtn, h('p', { text: st.message }), more]),
    state.typesOpen ? chips() : null,
    state.detailsOpen ? h('div', { class: 'rh-details' }, [
      h('p', { text: `${type.result.title}. ${type.replyBanner}` }),
      h('h3', { text: '확인해 볼 점' }),
      h('ul', { class: 'rh-checks' }, type.result.checks.map((c) => h('li', { text: c }))),
      others.length ? h('p', { text: `함께 감지된 유형: ${others.join(', ')}` }) : null,
      h('h3', { text: '관련 플랫폼 정책' }),
      policy,
    ]) : null,
  ].filter(Boolean));
}

// ===== 빈칸 입력창 =====
let blankToken = null;
function openBlank(token) {
  blankToken = token;
  fillBlankSheet();
  if (layers[layers.length - 1] === 'blank') { $('blankInput').focus(); return; }
  openLayer('blank', $('blankInput'));
}
function fillBlankSheet() {
  const meta = blankMeta(blankToken);
  const auto = autoValues();
  $('blankH').textContent = meta.name;
  $('blankLabel').textContent = meta.name;
  $('blankMeaning').textContent = meta.meaning || '';
  $('blankExample').textContent = meta.example ? `예: ${meta.example}` : '';
  $('blankInput').value = blankValueOf(blankToken, auto);
}
function nextBlank() {
  const m = replyModel();
  const tokens = listBlanks(m.raw);
  const at = tokens.indexOf(blankToken);
  const order = [...tokens.slice(at + 1), ...tokens.slice(0, at)];
  const next = order.find((t) => !String(blankValueOf(t, m.auto)).trim());
  if (!next) { closeLayer(); return; }
  blankToken = next;
  fillBlankSheet();
  $('blankInput').focus();
}

// ===== 점검 → 그 문장 고치기 =====
function fixIssue(key) {
  const m = replyModel();
  if (key === 'length') { openEditAt(m, m.text.length, m.text.length); return; }
  const iss = ($('checkArea')._issues || [])[Number(key)];
  if (!iss) return;
  if (state.edited === null) {
    const piece = previewPieces(m).find((p) => (p.kind === 'filled' || p.kind === 'auto') && iss.start >= p.start && iss.start < p.start + p.text.length);
    if (piece) { openBlank(piece.token); return; }
  }
  openEditAt(m, iss.start, iss.end);
}
function openEditAt(m, start, end) {
  if (state.edited === null) state.edited = m.text;
  state.editing = true;
  state.copied = false;
  ev('review_helper_edit_open', { type_id: state.type });
  renderReply();
  const ta = $('editText');
  ta.focus();
  ta.setSelectionRange(start, end);
}

// ===== 복사 =====
// 남은 빈칸(복사될 글 기준): 처음 문안이면 노란 칸, 직접 고친 글이면 글 안에 남은 [빈칸 이름](templates.json blanks 에 있는 것만)
function blanksLeftNow(m) {
  if (state.edited === null) return m.segs.filter((s) => s.blank).map((s) => ({ token: s.token }));
  const known = new Set(DATA.templates.blanks.map((b) => b.token));
  return [...m.text.matchAll(/\[[^\]]+\]/g)]
    .filter((x) => known.has(x[0]))
    .map((x) => ({ token: x[0], start: x.index, end: x.index + x[0].length }));
}

// [답변 복사하기]·[다시 복사]: 빈칸이 남았으면 먼저 묻는다(복사를 막지는 않음)
function copyReply() {
  if (!state.type) return;
  const left = blanksLeftNow(replyModel());
  if (!left.length) { doCopy(); return; }
  const first = left[0];
  openConfirm({
    title: `빈칸이 ${left.length}곳 남았어요`,
    desc: `이대로 복사하면 ${first.token} 같은 글자가 답글에 그대로 들어가요.`,
    ok: '그대로 복사', cancel: '빈칸 채우기',
    // 휴대폰에서 클립보드가 막히지 않게 누른 즉시 복사하고 창을 닫는다
    onOk: () => { doCopy(); closeLayer(); },
    onCancel: () => {
      if (state.edited === null) openBlank(first.token);
      else openEditAt(replyModel(), first.start, first.end);
    },
  });
}

async function doCopy() {
  const m = replyModel();
  const text = m.text;
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch (e) {
    const ta = h('textarea', { 'aria-hidden': 'true' });
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
    ta.remove();
  }
  $('copyToastText').textContent = ok
    ? `복사했어요. ${chipById(state.platform).short} 답글 칸에 붙여넣으세요.`
    : '복사하지 못했어요. 직접 고치기 칸에서 글을 길게 눌러 복사해 주세요.';
  show('copyToast', true);
  clearTimeout(copyReply.timer);
  copyReply.timer = setTimeout(() => show('copyToast', false), 3500);
  if (!ok) return;
  state.copied = true;
  renderReply();
  $('nextReview').focus({ preventScroll: true });
  ev('review_helper_reply_copy', {
    type_id: state.type, tone: m.tone, blanks_left: countBlanksLeft(text, {}),
    edited: state.edited !== null, emoji: settings && settings.emojiOn && settings.emojis.length ? 'on' : 'off',
  });
}

// ===== 다음 리뷰 넣기 / PC 처음부터 다시하기 =====
// 리뷰 글·별점·유형·빈칸·문안 번호·직접 고친 글·점검·체크 표시를 모두 비운다. 가게 설정과 말투는 남긴다.
function nextReview(fromDesk) {
  ev(fromDesk ? 'review_helper_reset' : 'review_helper_next_review', fromDesk ? { screen: 'desktop' } : {});
  const tone = state.tone;
  state = { ...reviewInitial(), ...replyInitial(), tone };
  clearCapture();
  show('copyToast', false);
  show('pasteHint', false);
  renderHome();
  if (isDesktop()) {
    applyRoute(false);
    $('reviewText').focus();
  } else {
    navigate('home');
  }
}

// ===== 가게 설정 창 =====
let draft = null; // 창 안에서 고치는 중인 값
let draftBase = null; // 열었을 때 값(처음 설정이면 빈 값)
const snapshot = (d) => JSON.stringify(normalizeSettings(d, settingsOpts()));

function openSettings() {
  if (!DATA) return;
  draftBase = settings ? { ...settings } : emptySettings(settingsOpts());
  draft = JSON.parse(JSON.stringify(draftBase));
  $('setName').value = draft.shopName;
  $('setClosing').value = draft.closing;
  $('setMenuInput').value = '';
  $('setBannedInput').value = '';
  show('setNameErr', false);
  show('setReset', hasShop()); // 저장된 가게 이름이 있을 때만(처음 설정할 때는 숨김)
  show('setResetErr', false);
  renderSettingsForm();
  openLayer('settings');
}

// ===== 가게 설정 모두 지우기 =====
// 확인창 [모두 지우기] → 키를 removeItem 으로 지운다. 지웠으면 확인창·가게 설정 창을 한 번에 닫고(저장 확인 없이, 기록도 남기지 않음)
// 화면을 가게 설정 없는 상태로. 못 지웠으면 확인창만 닫고 가게 설정 창에 알린다(고치던 내용 그대로).
// [그대로 두기]·뒤로가기는 확인창만 닫는다.
function askResetSettings() {
  show('setResetErr', false);
  openConfirm({
    title: '가게 설정을 모두 지울까요?',
    desc: '가게 이름·맺음말·대표 메뉴·쓰지 않을 말·이모티콘·자주 쓰는 앱·말투가 이 휴대폰에서 지워져요. 되돌릴 수 없어요.',
    ok: '모두 지우기', cancel: '그대로 두기',
    onOk: () => {
      if (!clearSettings(storage())) {
        afterPop = () => show('setResetErr', true);
        history.back();
        return;
      }
      afterPop = afterResetSettings;
      discardSettings = true;
      history.go(-2);
    },
  });
}

// 두 창이 닫힌 뒤: 말투는 정중하게, 앱은 직접 고른 적이 없으면 기본값. 리뷰 글·별점·직접 고친 글은 그대로.
function afterResetSettings() {
  settings = null;
  draft = null;
  draftBase = null;
  state.tone = DEFAULT_TONE;
  if (!state.platformPicked) state.platform = DEFAULT_PLATFORM;
  ev('review_helper_settings_reset', {});
  renderHome();
  if (state.analyzed) renderAll();
  if (!$('setupCard').hidden && $('setupCard').offsetParent !== null) $('setupCard').focus({ preventScroll: true });
  show('settingsToast', true);
  clearTimeout(afterResetSettings.timer);
  afterResetSettings.timer = setTimeout(() => show('settingsToast', false), 3500);
}
function settingsDirty() {
  if (!draft) return false;
  readSettingsInputs();
  return snapshot(draft) !== snapshot(draftBase) || $('setMenuInput').value.trim() !== '' || $('setBannedInput').value.trim() !== '';
}
function readSettingsInputs() {
  draft.shopName = $('setName').value;
  draft.closing = $('setClosing').value;
}
// 가게 이름·맺음말 칸은 openSettings 에서만 채운다(다시 그려도 입력 중인 글이 지워지지 않게)
function renderSettingsForm() {
  renderChipList('setMenus', 'setMenuInput', draft.menus, 'menus');
  renderChipList('setBanned', 'setBannedInput', draft.banned, 'banned');
  $('setEmojiOn').setAttribute('aria-checked', String(draft.emojiOn));
  $('setEmojis').replaceChildren(...DATA.templates.emoji.choices.map((e) => {
    const at = draft.emojis.indexOf(e);
    return h('button', {
      type: 'button', 'data-emoji': e, 'aria-pressed': String(at >= 0), disabled: !draft.emojiOn,
      'aria-label': at >= 0 ? `${e} (${at + 1}번째로 고름)` : e, text: e,
    });
  }));
  $('setApps').replaceChildren(...PLATFORM_CHIPS.map((c) => appTile(c, draft.app === c.id, 'data-set-app')));
}
function renderChipList(boxId, inputId, items, key) {
  const box = $(boxId);
  const input = $(inputId);
  box.replaceChildren(...items.map((t, i) => h('button', { type: 'button', class: 'rh-chipx', 'data-chip-del': `${key}:${i}`, 'aria-label': `${t} 지우기` }, [t, svg(ICON.x, 13, 2.4)])), input);
}
function addChip(key, inputId) {
  const input = $(inputId);
  const parts = input.value.split(',').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return;
  for (const p of parts) if (!draft[key].includes(p) && draft[key].length < 20) draft[key].push(p.slice(0, 30));
  input.value = '';
  renderSettingsForm();
  $(inputId).focus();
}
function saveSettingsForm() {
  readSettingsInputs();
  addChip('menus', 'setMenuInput');
  addChip('banned', 'setBannedInput');
  if (!draft.shopName.trim()) {
    show('setNameErr', true);
    $('setName').focus();
    return;
  }
  const prevApp = settings && settings.app;
  settings = normalizeSettings({ ...draft, tone: settings ? settings.tone : null }, settingsOpts());
  persist();
  draftBase = { ...settings };
  draft = JSON.parse(JSON.stringify(settings));
  if (!state.platformPicked && settings.app && settings.app !== prevApp) state.platform = settings.app;
  ev('review_helper_settings_save', { has_closing: !!settings.closing, menu_count: settings.menus.length, emoji: settings.emojiOn && settings.emojis.length ? 'on' : 'off' });
  closeLayer();
  renderHome();
  if (state.analyzed) renderAll();
}

// ===== 캡쳐 / PC 끌어다 놓기 — 글자 읽기(js/ocr.js) =====
const OCR_FAIL = {
  load: ['글자 읽기 프로그램을 불러오지 못했어요.', '인터넷 연결을 확인하고 다시 시도하거나, 붙여넣기로 입력해 주세요.'],
  timeout: ['글자를 읽는 데 시간이 너무 오래 걸려요.', '다시 시도하거나 붙여넣기로 입력해 주세요.'],
  empty: ['이미지에서 글자를 찾지 못했어요.', '리뷰 글이 잘 보이게 다시 캡쳐하거나 붙여넣기로 입력해 주세요.'],
  image: ['이미지를 열지 못했어요.', '다른 이미지를 고르거나 붙여넣기로 입력해 주세요.'],
};
let previewUrl = null;
let ocrRun = 0; // 초기화·새 이미지 뒤에 끝난 이전 작업 결과는 버린다
let ocrText = '';
let ocrRemoved = 0;

function prepareCapture() {
  if (isOcrBusy()) return;
  $('capPrep').textContent = '글자 읽기 프로그램을 준비하고 있어요…';
  prepareOcr()
    .then(() => { if (currentRoute() === 'capture') $('capPrep').textContent = '글자 읽기 준비가 됐어요.'; })
    .catch(() => { $('capPrep').textContent = '글자 읽기 프로그램을 불러오지 못했어요. 붙여넣기로 입력할 수 있어요.'; });
}

function clearCapture() {
  ocrRun++;
  terminateOcr();
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
  ocrText = '';
  ocrRemoved = 0;
  $('capPreview').removeAttribute('src');
  show('capPreview', false);
  show('capEmpty', true);
  show('capSheet', false);
  $('capFile').value = '';
  $('capCamera').value = '';
  $('deskFile').value = '';
  $('deskDropStatus').textContent = '';
  show('deskDropToPaste', false);
}

function setSheet(title, sub, done) {
  $('capSheetTitle').textContent = title;
  $('capSheetSub').textContent = sub;
  show('capConfirm', done === 'ok');
  show('capToPaste', done === 'fail');
}

function progressText(m) {
  if (m && m.status === 'recognizing text') return `잠시만 기다려 주세요. (${Math.round((m.progress || 0) * 100)}%)`;
  return '글자 읽기 프로그램을 내려받고 있어요. 잠시만 기다려 주세요.';
}

async function handleImage(file) {
  if (!file || !file.type || !file.type.startsWith('image/')) return;
  sendStart('capture');
  const desktop = isDesktop();
  const run = ++ocrRun;
  if (desktop) {
    $('deskDropStatus').textContent = '이미지에서 텍스트를 인식하고 있어요...';
    show('deskDropToPaste', false);
  } else {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(file); // 브라우저 안에서만 쓰는 주소(업로드 없음)
    $('capPreview').src = previewUrl;
    show('capPreview', true);
    show('capEmpty', false);
    show('capSheet', true);
    setSheet('이미지에서 텍스트를 인식하고 있어요...', '잠시만 기다려 주세요.', null);
  }
  const r = await recognizeImage(file, (m) => {
    if (run !== ocrRun) return;
    if (desktop) $('deskDropStatus').textContent = `이미지에서 텍스트를 인식하고 있어요... ${progressText(m)}`;
    else $('capSheetSub').textContent = progressText(m);
  });
  if (run !== ocrRun) return;
  if (r.ok) {
    if (desktop) {
      state.starOnly = false;
      setReviewText(r.text, true, r.removed);
      $('deskDropStatus').textContent = '글자를 읽었어요. 위 칸에서 확인하고 고쳐 주세요.';
    } else {
      ocrText = r.text;
      ocrRemoved = r.removed;
      setSheet('글자를 읽었어요.', '다음 화면에서 내용을 확인하고 고쳐 주세요.', 'ok');
    }
    return;
  }
  const [title, sub] = OCR_FAIL[r.reason] || OCR_FAIL.load;
  $('capPrep').textContent = ''; // 아래 안내 상자가 대신 설명한다
  if (desktop) {
    $('deskDropStatus').textContent = `${title} ${sub}`;
    show('deskDropToPaste', true);
  } else {
    setSheet(title, sub, 'fail');
  }
}

// ===== 이벤트 연결 =====
function bindEvents() {
  window.addEventListener('hashchange', () => applyRoute(true));
  window.addEventListener('popstate', onPopState);
  mq.addEventListener('change', () => { applyRoute(false); renderAll(); });
  document.addEventListener('keydown', onLayerKey);

  document.addEventListener('click', (e) => {
    const t = e.target;
    const back = t.closest('[data-back]');
    if (back) { navigate(back.dataset.back); return; }
    if (t.closest('[data-layer-dismiss]')) { closeLayer(); return; }
    if (t.closest('[data-open-settings]')) { openSettings(); return; }
    const pf = t.closest('[data-platform]');
    if (pf) {
      state.platform = pf.dataset.platform;
      state.platformPicked = true;
      renderPlatformChips();
      if (state.analyzed) renderAll();
      return;
    }
    const rt = t.closest('[data-rating]');
    if (rt) {
      const n = Number(rt.dataset.rating);
      state.rating = state.rating === n ? null : n;
      renderHome();
      return;
    }
    if (t.closest('[data-route-guide]')) { openRouteGuide(); return; }
    const ty = t.closest('[data-type]');
    if (ty) { setType(ty.dataset.type); return; }
    const tn = t.closest('[data-tone]');
    if (tn) {
      if (tn.dataset.tone === currentTone()) return;
      guardEdited(() => {
        state.tone = tn.dataset.tone;
        state.variant = 0;
        state.copied = false;
        settings = settings || emptySettings(settingsOpts());
        settings.tone = state.tone; // 마지막으로 고른 말투만 저장(숨긴 말투를 골라 뒀어도 저장값은 그대로)
        persist();
        renderReply();
      });
      return;
    }
    const bo = t.closest('[data-blank-open]');
    if (bo) { openBlank(bo.dataset.blankOpen); return; }
    const fx = t.closest('[data-fix]');
    if (fx) { fixIssue(fx.dataset.fix); return; }
    if (t.closest('#closingRemove')) { removeClosingNow(); return; }
    if (t.closest('#typeToggle')) { state.typesOpen = !state.typesOpen; renderReply(); return; }
    if (t.closest('#resToggle')) { state.typesOpen = !state.typesOpen; renderResult(); return; }
    if (t.closest('#detailsToggle')) { state.detailsOpen = !state.detailsOpen; renderReply(); return; }
    const ce = t.closest('[data-emoji]');
    if (ce) { toggleEmoji(ce.dataset.emoji); return; }
    const sa = t.closest('[data-set-app]');
    if (sa) { draft.app = draft.app === sa.dataset.setApp ? null : sa.dataset.setApp; renderSettingsForm(); return; }
    const cd = t.closest('[data-chip-del]');
    if (cd) {
      const [key, i] = cd.dataset.chipDel.split(':');
      draft[key].splice(Number(i), 1);
      renderSettingsForm();
      $(key === 'menus' ? 'setMenuInput' : 'setBannedInput').focus();
      return;
    }
    const pl = t.closest('[data-policy-link]');
    if (pl) ev('review_helper_policy_link_click', { platform: pl.dataset.policyLink });
  });

  $('topBack').addEventListener('click', () => { if ($('topBack').getAttribute('href') === HUB_URL) ev('review_helper_hub_click', {}); });

  // 첫 화면
  $('reviewText').addEventListener('input', () => {
    state.text = $('reviewText').value;
    if (!state.text) { state.fromOcr = false; state.ocrRemoved = 0; }
    sendStart('paste');
    renderHome();
  });
  $('pasteBtn').addEventListener('click', pasteFromClipboard);
  $('textClear').addEventListener('click', () => {
    setReviewText('', false);
    $('reviewText').focus();
  });
  $('phoneRemove').addEventListener('click', () => {
    setReviewText(removePhones(state.text), state.fromOcr, state.ocrRemoved);
    $('reviewText').focus();
  });
  $('starOnlyBtn').addEventListener('click', () => {
    state.starOnly = true;
    markStart();
    ev('review_helper_star_only', {});
    renderHome();
    $('ratingChips').querySelector('button').focus();
  });
  $('starOnlyExit').addEventListener('click', () => {
    state.starOnly = false;
    renderHome();
    $('reviewText').focus();
  });
  $('goCapture').addEventListener('click', () => sendStart('capture'));
  $('analyzeBtn').addEventListener('click', analyze);
  $('deskReset').addEventListener('click', () => nextReview(true));

  $('repList').addEventListener('change', (e) => {
    const cb = e.target.closest('[data-check]');
    if (cb) state.checks[cb.dataset.check] = cb.checked;
  });
  $('verdictArea').addEventListener('change', (e) => {
    const cb = e.target.closest('[data-tcheck]');
    if (cb) state.typeChecks[cb.dataset.tcheck] = cb.checked;
  });

  // 답변 화면
  $('variantNext').addEventListener('click', () => guardEdited(() => {
    const m = replyModel();
    state.variant = (m.idx + 1) % m.n;
    state.copied = false;
    ev('review_helper_variant_next', { type_id: state.type, tone: m.tone, index: state.variant + 1 });
    renderReply();
  }));
  $('editOpen').addEventListener('click', () => openEditAt(replyModel(), 0, 0));
  $('editText').addEventListener('input', () => {
    state.edited = $('editText').value;
    state.copied = false;
    const m = replyModel();
    const res = checkNow(m);
    warnOnce(res.issues);
    renderCheck(m, res);
  });
  $('editDone').addEventListener('click', () => { state.editing = false; renderReply(); $('editOpen').focus(); });
  const revert = () => { state.edited = null; state.editing = false; state.copied = false; renderReply(); };
  $('editRevert').addEventListener('click', revert);
  $('previewRevert').addEventListener('click', revert);
  $('replyCopy').addEventListener('click', copyReply);
  $('copyAgain').addEventListener('click', copyReply);
  $('nextReview').addEventListener('click', () => nextReview(false));

  // 빈칸 입력창
  $('blankInput').addEventListener('input', () => {
    state.blanks[blankToken] = $('blankInput').value;
    state.copied = false;
    renderReply();
  });
  $('blankInput').addEventListener('keydown', (e) => {
    if (composing(e)) return;
    if (e.key === 'Enter') { e.preventDefault(); nextBlank(); }
  });
  $('blankClear').addEventListener('click', () => {
    state.blanks[blankToken] = '';
    closeLayer();
  });
  $('blankNext').addEventListener('click', nextBlank);

  // 가게 설정 창
  $('setLater').addEventListener('click', closeLayer);
  $('setSave').addEventListener('click', saveSettingsForm);
  $('setReset').addEventListener('click', askResetSettings);
  $('setName').addEventListener('input', () => show('setNameErr', false));
  $('setEmojiOn').addEventListener('click', () => {
    draft.emojiOn = !draft.emojiOn;
    renderSettingsForm();
    $('setEmojiOn').focus();
  });
  for (const [inputId, key] of [['setMenuInput', 'menus'], ['setBannedInput', 'banned']]) {
    $(inputId).addEventListener('keydown', (e) => {
      if (composing(e)) return;
      if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); readSettingsInputs(); addChip(key, inputId); }
    });
    $(inputId).addEventListener('blur', () => { if ($(inputId).value.trim()) { readSettingsInputs(); addChip(key, inputId); } });
  }

  // 확인창
  $('confirmCancel').addEventListener('click', () => {
    afterPop = (confirmCfg && confirmCfg.onCancel) || null;
    closeLayer();
  });
  $('confirmOk').addEventListener('click', () => { if (confirmCfg && confirmCfg.onOk) confirmCfg.onOk(); });

  for (const id of ['settingsLayer', 'blankLayer']) bindDragClose($(id).querySelector('.rh-panel'));

  // 캡쳐: 갤러리·카메라·끌어다 놓기·붙여넣기(Ctrl+V). PC 는 첫 화면 칸 아래 끌어다 놓기 칸.
  if (!OCR_ENABLED) return;
  $('capFile').addEventListener('change', () => handleImage($('capFile').files[0]));
  $('capCamera').addEventListener('change', () => handleImage($('capCamera').files[0]));
  $('deskFile').addEventListener('change', () => handleImage($('deskFile').files[0]));
  for (const zone of [$('capFrame'), $('deskDrop')]) {
    zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('is-drag'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('is-drag'));
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.classList.remove('is-drag');
      handleImage(e.dataTransfer.files[0]);
    });
  }
  document.addEventListener('paste', (e) => {
    if (!isDesktop() && currentRoute() !== 'capture') return;
    const item = [...(e.clipboardData ? e.clipboardData.items : [])].find((i) => i.type.startsWith('image/'));
    if (item) {
      e.preventDefault();
      handleImage(item.getAsFile());
    }
  });
  $('capConfirm').addEventListener('click', () => {
    state.starOnly = false;
    setReviewText(ocrText, true, ocrRemoved);
    navigate('home');
  });
  $('deskDropToPaste').addEventListener('click', (e) => {
    e.preventDefault();
    $('reviewText').focus();
  });
}

function toggleEmoji(e) {
  if (!draft.emojiOn) return;
  const at = draft.emojis.indexOf(e);
  if (at >= 0) draft.emojis.splice(at, 1);
  else if (draft.emojis.length < 2) draft.emojis.push(e);
  else draft.emojis = [draft.emojis[1], e]; // 2개를 넘으면 먼저 고른 것을 빼고 새로 고른 것을 뒤에
  renderSettingsForm();
  $('setEmojis').querySelector(`[data-emoji="${e}"]`).focus();
}

// 이번 답글에서만 맺음말을 뺀다(저장한 맺음말은 그대로)
function removeClosingNow() {
  const m = replyModel();
  if (state.edited !== null) state.edited = removeClosing(state.edited, m.closingFull);
  else state.closingOff = true;
  state.copied = false;
  ev('review_helper_closing_remove', { platform: state.platform });
  renderReply();
  if (state.editing) $('editText').value = state.edited;
}

// ===== 시작 =====
let initTries = 0;
async function init() {
  if (EL_IDS.some((id) => !document.getElementById(id)) && initTries++ < 20) {
    setTimeout(init, 50);
    return;
  }
  EL_IDS.forEach((id) => { el[id] = document.getElementById(id); });
  if (history.state && history.state.rhLayer) history.replaceState(null, ''); // 새로고침 전에 열려 있던 창 기록은 버린다

  settings = loadSettings(storage(), settingsOpts());
  state = { ...reviewInitial(), ...replyInitial(), tone: (settings && settings.tone) || DEFAULT_TONE };
  bindEvents();
  applyRoute(false);

  DATA = await loadData();
  if (!DATA) {
    dataFailed = true;
    show('rhDataError', true);
    return;
  }
  // 데이터가 오면 이모티콘 선택지 기준으로 다시 읽는다
  settings = loadSettings(storage(), settingsOpts());
  if (!state.platformPicked) state.platform = (settings && settings.app) || DEFAULT_PLATFORM;
  classify = createClassifier(DATA.types, createAbuseChecker(DATA.abuse));
  document.querySelectorAll('[data-disclaimer]').forEach((n) => { n.textContent = DATA.types.disclaimer; });
  renderHome();
}

init();
