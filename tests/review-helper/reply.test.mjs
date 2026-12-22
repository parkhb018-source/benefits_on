// 답글 조립·점검 순수 함수 시험 — 실행: node --test tests/review-helper/reply.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  countChars, findPhones, phoneDigits, removePhones, pickMenu, emojiValue, closingLine, composeReply, removeClosing, checkReply,
} from '../../pages/tools/review-helper/js/reply.js';
import { templateText, templateTexts, fillTemplate, EMOJI_TOKEN } from '../../pages/tools/review-helper/js/fill.js';

const load = (n) => JSON.parse(readFileSync(new URL(`../../data/review-helper/${n}`, import.meta.url), 'utf8'));
const tpl = load('templates.json');
const emoji = tpl.emoji;
const shopOn = { shopName: '바삭치킨', closing: '다음에도 맛있게 준비하겠습니다.', emojiOn: true, emojis: ['😊', '🍗'] };
const shopOff = { ...shopOn, emojiOn: false };

test('글자 수 — 공백·줄바꿈 1자, 이모티콘 2자', () => {
  assert.equal(countChars('가 나\n다'), 5);
  assert.equal(countChars('좋아요😊'), 5);
  assert.equal(countChars('좋아요✨'), 5, 'length 1 인 이모티콘도 2자');
  assert.equal(countChars(''), 0);
});

test('전화번호 찾기·지우기', () => {
  assert.equal(findPhones('010-1234-5678로 연락').length, 1);
  assert.equal(findPhones('01012345678').length, 1);
  assert.equal(findPhones('02-123-4567').length, 1);
  assert.equal(findPhones('주문번호 2024010112345678').length, 0, '더 긴 숫자의 일부는 제외');
  assert.equal(findPhones('3시간 10분').length, 0);
  assert.equal(removePhones('연락처 010-1234-5678 로 주세요'), '연락처 로 주세요');
});

test('대표 메뉴 → [메뉴명]: 먼저 나온 것, 공백 무시', () => {
  const menus = ['간장치킨', '치즈볼'];
  assert.equal(pickMenu(menus, '치즈볼이 맛있고 간장 치킨도 좋아요'), '치즈볼');
  assert.equal(pickMenu(menus, '간장 치킨 최고, 치즈볼도'), '간장치킨');
  assert.equal(pickMenu(menus, '맛있어요'), null);
  assert.equal(pickMenu(['치킨', '간장치킨'], '간장치킨 맛있어요'), '간장치킨');
  assert.equal(pickMenu([], '치즈볼'), null);
});

test('이모티콘 켜짐/꺼짐 — [이모티콘] 값과 두 번째 이모티콘', () => {
  assert.equal(emojiValue(emoji, shopOn), ' 😊');
  assert.equal(emojiValue(emoji, shopOff), emoji.whenOff);
  assert.equal(emojiValue(emoji, { ...shopOn, emojis: [] }), emoji.whenOff, '켰어도 고른 게 없으면 꺼짐');
  assert.equal(emojiValue(emoji, null), emoji.whenOff);
  assert.equal(closingLine(emoji, shopOn, 'T15'), '다음에도 맛있게 준비하겠습니다. 🍗', 'allowedTypes 는 맺음말 끝에 두 번째');
  assert.equal(closingLine(emoji, shopOn, 'T06'), '다음에도 맛있게 준비하겠습니다.');
  assert.equal(closingLine(emoji, shopOff, 'T15'), '다음에도 맛있게 준비하겠습니다.');
  assert.equal(closingLine(emoji, { closing: '  ' }, 'T15'), '');
});

test('이모티콘 꺼짐이면 복사 글에 [이모티콘] 자리가 마침표', () => {
  const raw = templateText(tpl, 'T14', 'polite');
  assert.ok(raw.includes(EMOJI_TOKEN));
  const off = fillTemplate(raw, { [EMOJI_TOKEN]: emojiValue(emoji, shopOff) });
  const on = fillTemplate(raw, { [EMOJI_TOKEN]: emojiValue(emoji, shopOn) });
  assert.ok(!off.includes(EMOJI_TOKEN) && !off.includes('😊'));
  assert.ok(on.includes(' 😊'));
});

test('맺음말 붙이기/빼기', () => {
  const body = '안녕하세요.\n감사합니다.';
  const closing = '다음에도 맛있게 준비하겠습니다.';
  const full = composeReply(body, closing);
  assert.equal(full, `${body}\n${closing}`);
  assert.equal(composeReply(body, ''), body);
  assert.equal(removeClosing(full, closing), body);
  assert.equal(removeClosing(body, closing), body, '없으면 그대로');
  assert.equal(countChars(full) - countChars(removeClosing(full, closing)), closing.length + 1, '줄바꿈까지 빠진다');
});

test('다른 문안 보기 — 순환', () => {
  const list = templateTexts(tpl, 'T15', 'polite');
  assert.ok(list.length >= 2);
  assert.equal(templateText(tpl, 'T15', 'polite', list.length), list[0]);
  assert.equal(templateText(tpl, 'T15', 'polite', 1), list[1]);
});

test('답글 점검 — 다섯 가지', () => {
  const kinds = (t, o) => checkReply(t, o).issues.map((i) => i.kind);
  assert.deepEqual(kinds('010-1234-5678로 연락 주세요.'), ['phone']);
  assert.deepEqual(kinds('리뷰를 지워 주시면 서비스 드릴게요.'), ['condition']);
  assert.deepEqual(kinds('리뷰 삭제해 주시면 환불해 드립니다.'), ['condition']);
  assert.deepEqual(kinds('리뷰를 지워 주시면 좋겠어요. 서비스는 늘 드려요.'), [], '다른 문장이면 아님');
  assert.deepEqual(kinds('허위 리뷰로 보입니다.'), ['assert']);
  assert.deepEqual(kinds('정말 죄송합니다.', { banned: ['죄송'] }), ['banned']);
  assert.equal(checkReply('정말 죄송합니다.', { banned: ['죄송'] }).issues[0].word, '죄송');
  const long = checkReply('가'.repeat(301), { limit: 300 });
  assert.equal(long.over, 1);
  assert.deepEqual(long.issues.map((i) => i.kind), ['length']);
  const ok = checkReply('맛있게 드셔 주셔서 감사합니다.', { banned: [], limit: 300 });
  assert.deepEqual(ok.issues, []);
  assert.equal(ok.over, 0);
});

test('가게 번호 예외 — [연락 방법]에 넣은 번호는 phone 에서 뺌', () => {
  const phones = (t, o) => checkReply(t, o).issues.filter((i) => i.kind === 'phone').map((i) => t.slice(i.start, i.end));
  const shopPhones = phoneDigits('031-123-4567');
  assert.deepEqual(shopPhones, ['0311234567']);
  assert.deepEqual(phoneDigits('가게 전화'), [], '번호가 없으면 빈 목록');

  // 처음 문안: 빈칸 자리 안의 번호만 뺀다
  const t = '불편하시면 031-123-4567로 연락 주세요. 손님 번호 010-1234-5678 확인했어요.';
  const at = t.indexOf('031');
  const shopRanges = [{ start: at, end: at + '031-123-4567'.length }];
  assert.deepEqual(phones(t, { shopPhones, shopRanges }), ['010-1234-5678'], '다른 번호는 그대로 경고');
  assert.deepEqual(phones(t, {}), ['031-123-4567', '010-1234-5678'], '예외 없으면 둘 다');
  const twice = '031-123-4567로 연락 주세요. 031-123-4567';
  assert.deepEqual(phones(twice, { shopPhones, shopRanges: [{ start: 0, end: 12 }] }), ['031-123-4567'], '빈칸 밖에 있는 같은 번호는 경고');

  // 직접 고친 글(shopRanges 없음): 같은 번호면 어디 있든, 표기가 달라도 뺀다
  assert.deepEqual(phones('연락은 031 123 4567 로 주세요.', { shopPhones, shopRanges: null }), []);
  assert.deepEqual(phones('연락은 031-123-4568 로 주세요.', { shopPhones, shopRanges: null }), ['031-123-4568'], '다른 번호는 경고');
});

test('점검 위치는 글 안의 범위', () => {
  const t = '안녕하세요. 리뷰를 지워 주시면 쿠폰 드려요.';
  const [c] = checkReply(t).issues;
  assert.equal(t.slice(c.start, c.end), '지워 주시면 쿠폰');
});
