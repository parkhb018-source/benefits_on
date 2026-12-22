// 가게 설정 — 이 휴대폰 브라우저의 localStorage 키 하나(SETTINGS_KEY)에만 저장한다.
// 저장하는 항목은 아래 FIELDS 뿐이다. 리뷰 글·빈칸 값·직접 고친 글·캡쳐 이미지는 받아도 버린다(시험: tests/review-helper/settings.test.mjs).
// 저장소를 쓸 수 없으면(사생활 보호 모드 등) 조용히 실패하고, 화면은 저장 없이 그대로 동작한다.

export const SETTINGS_KEY = 'rh_shop_v1';

const MAX = { shopName: 40, closing: 100, item: 30, items: 20 };

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const list = (v) => {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const x of v) {
    const s = str(x, MAX.item);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= MAX.items) break;
  }
  return out;
};

// 허용 값: opts = { emojiChoices: [...], platformIds: [...], toneIds: [...] }
export function normalizeSettings(raw, opts = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const choices = opts.emojiChoices || [];
  const emojis = (Array.isArray(r.emojis) ? r.emojis : []).filter((e, i, a) => choices.includes(e) && a.indexOf(e) === i).slice(0, 2);
  return {
    shopName: str(r.shopName, MAX.shopName),
    closing: str(r.closing, MAX.closing),
    menus: list(r.menus),
    banned: list(r.banned),
    emojiOn: r.emojiOn === true,
    emojis,
    app: (opts.platformIds || []).includes(r.app) ? r.app : null,
    tone: (opts.toneIds || []).includes(r.tone) ? r.tone : null,
  };
}

export const emptySettings = (opts) => normalizeSettings({}, opts);

// storage: window.localStorage 같은 것(getItem/setItem/removeItem). 없거나 오류면 null.
export function loadSettings(storage, opts) {
  try {
    const raw = storage && storage.getItem(SETTINGS_KEY);
    return raw ? normalizeSettings(JSON.parse(raw), opts) : null;
  } catch (e) {
    return null;
  }
}

// 가게 설정 모두 지우기 — 빈 값으로 덮지 않고 키를 없앤다. 키가 실제로 없어졌을 때만 true.
export function clearSettings(storage) {
  try {
    if (!storage) return false;
    storage.removeItem(SETTINGS_KEY);
    return storage.getItem(SETTINGS_KEY) === null;
  } catch (e) {
    return false;
  }
}

// 성공하면 true. 정해진 항목만 골라 저장한다.
export function saveSettings(storage, settings, opts) {
  try {
    if (!storage) return false;
    storage.setItem(SETTINGS_KEY, JSON.stringify({ v: 1, ...normalizeSettings(settings, opts) }));
    return true;
  } catch (e) {
    return false;
  }
}
