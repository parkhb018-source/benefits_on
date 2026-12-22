// 답글 조립·점검 — DOM 의존 없는 순수 함수(시험: tests/review-helper/reply.test.mjs).
// 점검은 휴대폰 안에서 규칙으로만 하고 복사는 막지 않는다. 화면에 다시 보여 주는 것은 위치(start·end)뿐이다.

// ===== 글자 수 =====
// 공백·줄바꿈은 1자, 이모티콘은 2자로 센다(JS 문자열 length 기준).
// 😊 처럼 length 가 이미 2인 이모티콘은 그대로, ✨ 처럼 length 1인 것은 2로 맞춘다.
const EMOJI_RE = /\p{Extended_Pictographic}\uFE0F?/gu;
export function countChars(text) {
  const t = String(text || '').replace(/\r\n/g, '\n');
  let n = t.length;
  for (const m of t.matchAll(EMOJI_RE)) n += 2 - m[0].length;
  return n;
}

// ===== 전화번호 모양 =====
// 010-1234-5678 · 01012345678 · 010 1234 5678 · 02-123-4567 · 031-123-4567 · 070-1234-5678 · 0505-123-4567
// 앞뒤가 숫자이면(더 긴 숫자의 일부) 세지 않는다.
const PHONE_RE = /(?:01[016789]|02|0[3-6][1-5]|070|050\d?)[-.\s]?\d{3,4}[-.\s]?\d{4}/g;
const isDigit = (c) => c >= '0' && c <= '9';
export function findPhones(text) {
  const t = String(text || '');
  const out = [];
  for (const m of t.matchAll(PHONE_RE)) {
    const start = m.index;
    const end = start + m[0].length;
    if (isDigit(t[start - 1] || '') || isDigit(t[end] || '')) continue;
    out.push({ start, end });
  }
  return out;
}

// 글에 있는 전화번호를 숫자만으로(031-123-4567 → 0311234567). 하이픈·점·공백 표기가 달라도 같은 번호로 본다.
const digitsOf = (s) => s.replace(/\D/g, '');
export function phoneDigits(text) {
  const t = String(text || '');
  return findPhones(t).map((r) => digitsOf(t.slice(r.start, r.end)));
}

// 전화번호 모양만 지운다. 지운 자리에 공백이 겹치면 하나로 줄인다.
export function removePhones(text) {
  let t = String(text || '');
  for (const r of findPhones(t).reverse()) {
    const before = t.slice(0, r.start);
    const after = t.slice(r.end);
    t = / $/.test(before) && /^ /.test(after) ? before + after.slice(1) : before + after;
  }
  return t;
}

// ===== 대표 메뉴 → [메뉴명] =====
// 리뷰 글에 나온 대표 메뉴 중 먼저 나온 것(같은 자리면 더 긴 이름). 공백은 무시하고 비교한다. 없으면 null.
const compact = (s) => String(s || '').replace(/\s+/g, '');
export function pickMenu(menus, reviewText) {
  const review = compact(reviewText);
  let best = null;
  let bestAt = Infinity;
  for (const m of menus || []) {
    const key = compact(m);
    if (!key) continue;
    const at = review.indexOf(key);
    if (at < 0) continue;
    if (at < bestAt || (at === bestAt && key.length > compact(best).length)) {
      best = String(m).trim();
      bestAt = at;
    }
  }
  return best;
}

// ===== 이모티콘·맺음말 =====
// emoji 는 templates.json 의 emoji, shop 은 가게 설정({ emojiOn, emojis, closing }).
const emojiOn = (shop) => !!(shop && shop.emojiOn && Array.isArray(shop.emojis) && shop.emojis.length > 0);

// [이모티콘] 자리 값: 켜짐이면 공백 + 첫 번째 이모티콘(emoji.whenOn), 꺼짐이면 emoji.whenOff(마침표)
export function emojiValue(emoji, shop) {
  return emojiOn(shop) ? ` ${shop.emojis[0]}` : emoji.whenOff;
}

// 답글 끝에 붙일 맺음말 줄. allowedTypes 유형이고 이모티콘이 켜져 있으면 두 번째 이모티콘을 끝에 붙인다.
export function closingLine(emoji, shop, typeId) {
  const closing = shop && typeof shop.closing === 'string' ? shop.closing.trim() : '';
  if (!closing) return '';
  const second = emojiOn(shop) && emoji.allowedTypes.includes(typeId) ? shop.emojis[1] : '';
  return second ? `${closing} ${second}` : closing;
}

// 본문 + 줄바꿈 + 맺음말
export function composeReply(body, closing) {
  return closing ? `${body}\n${closing}` : body;
}

// 직접 고친 글에서 맺음말 줄을 뺀다(마지막에 나온 것, 앞 줄바꿈 포함). 없으면 그대로.
export function removeClosing(text, closing) {
  if (!closing) return text;
  const at = text.lastIndexOf(closing);
  if (at < 0) return text;
  const start = at > 0 && text[at - 1] === '\n' ? at - 1 : at;
  return text.slice(0, start) + text.slice(at + closing.length);
}

// ===== 답글 점검 =====
// kind: phone(전화번호 모양) · condition(리뷰 삭제·수정 조건 보상) · assert(허위·거짓·주작 단정) · banned(쓰지 않을 말) · length(글자 수 초과)
const CONDITION_RE = /(?:지워|삭제\s*해|수정\s*해)\s*주시면/g;
const REWARD_RE = /환불|보상|서비스|쿠폰/g;
const ASSERT_RE = /허위|거짓|주작/g;

// 문장(마침표·물음표·느낌표·줄바꿈까지) 범위
function sentences(t) {
  const out = [];
  let start = 0;
  for (let i = 0; i < t.length; i++) {
    if ('.?!\n'.includes(t[i])) {
      out.push([start, i + 1]);
      start = i + 1;
    }
  }
  if (start < t.length) out.push([start, t.length]);
  return out;
}

function findConditions(t) {
  const out = [];
  for (const [s, e] of sentences(t)) {
    const part = t.slice(s, e);
    const conds = [...part.matchAll(CONDITION_RE)];
    const rewards = [...part.matchAll(REWARD_RE)];
    if (!conds.length || !rewards.length) continue;
    const all = [...conds, ...rewards];
    out.push({
      start: s + Math.min(...all.map((m) => m.index)),
      end: s + Math.max(...all.map((m) => m.index + m[0].length)),
    });
  }
  return out;
}

function findWords(t, words) {
  const out = [];
  const lower = t.toLowerCase();
  for (const raw of words || []) {
    const w = String(raw || '').trim().toLowerCase();
    if (!w) continue;
    for (let at = lower.indexOf(w); at >= 0; at = lower.indexOf(w, at + w.length)) {
      out.push({ start: at, end: at + w.length, word: String(raw).trim() });
    }
  }
  return out;
}

// 가게 번호 예외: [연락 방법]에 사장님이 넣은 번호(shopPhones, phoneDigits 결과)는 phone 으로 세지 않는다.
//  · shopRanges 가 배열이면 그 빈칸 자리 안의 번호만 뺀다(다른 빈칸·문장에 있는 번호는 그대로 경고).
//  · shopRanges 가 없으면(직접 고친 글) 글 어디에 있든 같은 번호면 뺀다.
function shopPhoneFilter(t, opts) {
  const shop = new Set(opts.shopPhones || []);
  const ranges = Array.isArray(opts.shopRanges) ? opts.shopRanges : null;
  return (r) => !(shop.has(digitsOf(t.slice(r.start, r.end)))
    && (!ranges || ranges.some((s) => r.start >= s.start && r.end <= s.end)));
}

// text: 복사될 답글 그대로. opts: { banned: [쓰지 않을 말], limit: 글자 수 한도(없으면 null), shopPhones, shopRanges }
// 돌려주는 값: { issues: [{ kind, start, end, word? }], count, limit, over }
//  · length 이슈에는 위치가 없다(start = end = text.length).
export function checkReply(text, opts = {}) {
  const t = String(text || '');
  const issues = [
    ...findPhones(t).filter(shopPhoneFilter(t, opts)).map((r) => ({ kind: 'phone', ...r })),
    ...findConditions(t).map((r) => ({ kind: 'condition', ...r })),
    ...[...t.matchAll(ASSERT_RE)].map((m) => ({ kind: 'assert', start: m.index, end: m.index + m[0].length })),
    ...findWords(t, opts.banned).map((r) => ({ kind: 'banned', ...r })),
  ].sort((a, b) => a.start - b.start || a.end - b.end);
  const count = countChars(t);
  const limit = Number.isInteger(opts.limit) && opts.limit > 0 ? opts.limit : null;
  const over = limit !== null && count > limit ? count - limit : 0;
  if (over) issues.push({ kind: 'length', start: t.length, end: t.length });
  return { issues, count, limit, over };
}
