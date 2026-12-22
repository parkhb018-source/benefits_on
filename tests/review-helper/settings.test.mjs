// 가게 설정 저장 시험 — 리뷰 글·빈칸 값·직접 고친 글은 저장되지 않는다. 실행: node --test tests/review-helper/settings.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { SETTINGS_KEY, saveSettings, loadSettings, clearSettings, normalizeSettings } from '../../pages/tools/review-helper/js/settings.js';

const opts = { emojiChoices: ['😊', '🙏', '✨', '🍗', '🍕'], platformIds: ['baemin', 'coupangeats', 'yogiyo', 'naver_place'], toneIds: ['polite', 'short', 'sincere'] };

function fakeStorage() {
  const m = new Map();
  return {
    m,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}

test('저장되는 것은 키 하나, 가게 설정 항목뿐 — 리뷰 글·빈칸 값·직접 고친 글은 없다', () => {
  const s = fakeStorage();
  const review = '치킨에서 머리카락이 나왔어요 010-1234-5678';
  const ok = saveSettings(s, {
    shopName: '바삭치킨', closing: '감사합니다.', menus: ['간장치킨'], banned: ['죄송'], emojiOn: true, emojis: ['😊', '🍗', '✨'], app: 'baemin', tone: 'polite',
    // 화면 상태가 섞여 들어와도 버려야 한다
    text: review, reviewText: review, blanks: { '[연락 방법]': '매장 전화' }, edited: '직접 고친 글', image: 'data:image/png;base64,AAAA',
  }, opts);
  assert.equal(ok, true);
  assert.deepEqual([...s.m.keys()], [SETTINGS_KEY]);
  assert.equal(SETTINGS_KEY, 'rh_shop_v1');
  const raw = s.m.get(SETTINGS_KEY);
  const saved = JSON.parse(raw);
  assert.deepEqual(Object.keys(saved).sort(), ['app', 'banned', 'closing', 'emojiOn', 'emojis', 'menus', 'shopName', 'tone', 'v']);
  assert.deepEqual(saved.emojis, ['😊', '🍗'], '이모티콘은 최대 2개');
  for (const bad of ['머리카락', '010-1234-5678', '매장 전화', '직접 고친 글', 'base64']) assert.ok(!raw.includes(bad), bad);
  assert.deepEqual(loadSettings(s, opts), normalizeSettings(saved, opts));
});

test('저장소를 못 쓰면 조용히 실패한다', () => {
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  assert.equal(saveSettings(broken, { shopName: 'a' }, opts), false);
  assert.equal(loadSettings(broken, opts), null);
  assert.equal(saveSettings(null, { shopName: 'a' }, opts), false);
  const s = fakeStorage();
  s.setItem(SETTINGS_KEY, '{망가진 JSON');
  assert.equal(loadSettings(s, opts), null);
});

test('모두 지우기 — 키가 실제로 없어진다(빈 값으로 덮지 않음)', () => {
  const s = fakeStorage();
  s.setItem('other_key', 'x');
  assert.equal(saveSettings(s, { shopName: '바삭치킨', closing: '감사합니다.', tone: 'short' }, opts), true);
  assert.equal(clearSettings(s), true);
  assert.equal(s.m.has(SETTINGS_KEY), false, '키가 남아 있지 않다');
  assert.equal(s.getItem(SETTINGS_KEY), null);
  assert.equal(loadSettings(s, opts), null, '다시 읽으면 설정 없음');
  assert.equal(s.m.get('other_key'), 'x', '다른 키는 건드리지 않는다');
  assert.equal(clearSettings(s), true, '이미 없으면 그대로 성공');
});

test('모두 지우기 — 저장소 오류면 실패(false)로 알린다', () => {
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } };
  assert.equal(clearSettings(broken), false);
  assert.equal(clearSettings(null), false);
  // 오류 없이 지나가도 키가 남아 있으면 지운 것이 아니다
  const stuck = fakeStorage();
  saveSettings(stuck, { shopName: '바삭치킨' }, opts);
  stuck.removeItem = () => {};
  assert.equal(clearSettings(stuck), false);
  assert.ok(stuck.m.has(SETTINGS_KEY));
});

test('도구 코드에서 저장소에 쓰는 곳은 settings.js 하나', () => {
  const dir = new URL('../../pages/tools/review-helper/', import.meta.url);
  const files = ['app.js', ...readdirSync(new URL('js/', dir)).filter((f) => f.endsWith('.js')).map((f) => `js/${f}`)];
  for (const f of files) {
    const code = readFileSync(new URL(f, dir), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    if (f !== 'js/settings.js') assert.ok(!/\.(setItem|removeItem)\s*\(/.test(code), `${f} 에 setItem/removeItem`);
    assert.ok(!/sessionStorage|document\.cookie/.test(code), `${f} 에 sessionStorage/cookie`);
  }
});
