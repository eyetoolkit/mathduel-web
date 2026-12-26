import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  ARENA_MATCH_THEME_COLOR,
  ARENA_DEFAULT_THEME_COLOR,
  ARENA_DARK_THEME_COLOR,
  cleanStatusText,
  planMatchDataArena,
  planMatchThemeColor,
  resolveArenaEnabled,
  resolveMotionPreference,
  shouldInterceptEscape,
  trapTabTargetIndex,
} from '../src/games/_shared/arena-t6-core.ts';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('T6 arena 开关：URL 参数优先且不污染存储，默认开启', () => {
  assert.equal(resolveArenaEnabled({ search: '?arena=0', stored: '1' }), false);
  assert.equal(resolveArenaEnabled({ search: '?arena=off', stored: 'true' }), false);
  assert.equal(resolveArenaEnabled({ search: '?arena=false', stored: 'on' }), false);
  assert.equal(resolveArenaEnabled({ search: '?arena=1', stored: '0' }), true);
  assert.equal(resolveArenaEnabled({ search: '?mode=solo', stored: '0' }), false);
  assert.equal(resolveArenaEnabled({ search: '?mode=solo', stored: '1' }), true);
  assert.equal(resolveArenaEnabled({ search: '', stored: null }), true);
});

test('T6 动效偏好：本地显式设置优先于系统 prefers-reduced-motion', () => {
  assert.equal(resolveMotionPreference({ stored: 'reduced', systemReduced: false }), 'reduced');
  assert.equal(resolveMotionPreference({ stored: 'full', systemReduced: true }), 'full');
  assert.equal(resolveMotionPreference({ stored: null, systemReduced: true }), 'reduced');
  assert.equal(resolveMotionPreference({ stored: null, systemReduced: false }), 'full');
});

test('T6 data-arena 与 theme-color 计划：仅对局中开启深场，退出按主题还原', () => {
  assert.equal(planMatchDataArena(true, true), 'match');
  assert.equal(planMatchDataArena(true, false), null);
  assert.equal(planMatchDataArena(false, true), null);
  assert.equal(planMatchThemeColor('#F4F5F9', true, true, false), ARENA_MATCH_THEME_COLOR);
  assert.equal(planMatchThemeColor('#0B0D1A', true, false, false), ARENA_DEFAULT_THEME_COLOR);
  assert.equal(planMatchThemeColor('#0B0D1A', true, false, true), ARENA_DARK_THEME_COLOR);
  assert.equal(ARENA_MATCH_THEME_COLOR, '#0B0D1A');
  assert.equal(ARENA_DEFAULT_THEME_COLOR, '#F4F5F9');
});

test('T6 Esc 分层裁决优先级：Sheet > leaveCard > modal/输入态 > 对局 leaveCard', () => {
  const base = { arenaEnabled: true, inMatch: true, sheetOpen: false, leaveCardOpen: false, modalOpen: false, editingText: false };
  assert.equal(shouldInterceptEscape({ ...base, sheetOpen: true, leaveCardOpen: true }), 'close-sheet');
  assert.equal(shouldInterceptEscape({ ...base, leaveCardOpen: true, modalOpen: true }), 'close-leavecard');
  assert.equal(shouldInterceptEscape({ ...base, modalOpen: true }), 'pass');
  assert.equal(shouldInterceptEscape({ ...base, editingText: true }), 'pass');
  assert.equal(shouldInterceptEscape(base), 'open-leavecard');
  assert.equal(shouldInterceptEscape({ ...base, inMatch: false }), 'pass');
  assert.equal(shouldInterceptEscape({ ...base, arenaEnabled: false }), 'pass');
});

test('T6 状态文本清洗与 Tab 焦点圈定', () => {
  assert.equal(cleanStatusText('⏱  0:12 ✅ 3'), '0:12 3');
  assert.equal(cleanStatusText('  ⏱ 1:05  '), '1:05');
  assert.equal(trapTabTargetIndex(2, 3, false), 0);
  assert.equal(trapTabTargetIndex(0, 3, true), 2);
  assert.equal(trapTabTargetIndex(1, 3, false), null);
  assert.equal(trapTabTargetIndex(0, 0, false), null);
});

test('T6 源码接线契约：5 款游戏 + 大厅 + 首页 Featured', () => {
  const games = [
    ['src/games/24-game/index.ts', "game: 'g24'"],
    ['src/games/sudoku/index.ts', "game: 's9'"],
    ['src/games/sudoku-6x6/index.ts', "game: 's6'"],
    ['src/games/sudoku-4x4/index.ts', "game: 's4'"],
    ['src/games/equation-pyramid/index.ts', "game: 'ep'"],
  ];
  for (const [file, marker] of games) {
    const ts = read(file);
    assert.ok(ts.includes("from '../_shared/arena-match-hud'"), `${file} 缺 HUD import`);
    assert.ok(ts.includes('initArenaMatchHud({'), `${file} 未调用 initArenaMatchHud`);
    assert.ok(ts.includes(marker), `${file} 缺 ${marker}`);
  }
  const chrome = read('src/pages/lobby-chrome.ts');
  assert.ok(chrome.includes('initArenaLobby();'), 'lobby-chrome 未接入 initArenaLobby');
  const home = read('src/pages/home-redesign.ts');
  assert.ok(home.includes('arena-featured-card'), '首页缺 Featured 卡');
  assert.ok(home.includes('HOME_CARDS.map(cardHtml).join(\'\')'), '首页 .wall-grid 5 卡契约被破坏');

  // match-guard.ts 与锁文件未被修改：桥接代码不 pushState、不调 enterMatchMode
  const hudTs = read('src/games/_shared/arena-match-hud.ts');
  assert.ok(!/history\.pushState\s*\(/.test(hudTs), 'arena-match-hud 不得自行 pushState');
  assert.ok(!/\benterMatchMode\s*\(/.test(hudTs), 'arena-match-hud 不得调用 enterMatchMode');
});

test('T6 CSS 红线：无 @layer、无 --brand-* 声明，非核心卡片物理 display:none', () => {
  const files = [
    'src/games/_shared/arena-t6-tokens.css',
    'src/games/_shared/arena-t6.css',
    'src/games/_shared/arena-t6-lobby.css',
  ];
  for (const f of files) {
    const css = read(f);
    assert.ok(!/@layer\b/.test(css), `${f} 不得使用 @layer`);
    assert.ok(!/--brand-[a-z0-9-]+\s*:/i.test(css), `${f} 不得声明 --brand-*`);
  }
  const stageCss = read('src/games/_shared/arena-t6.css');
  assert.ok(stageCss.includes('.pg-sidebar') && stageCss.includes('display: none !important'), '侧栏必须物理隐藏');
});

test('T6 i18n：6 语新增 mg.arena_* 词条齐全、真翻无漏翻、静态 theme-color 不变', () => {
  const keys = [
    'arena_more', 'arena_reduced_motion', 'arena_fullscreen',
    'arena_hint', 'arena_answer', 'arena_featured',
  ];
  const enDict = JSON.parse(read('public/i18n/en.json'));
  for (const lang of ['en', 'zh', 'ja', 'es', 'fr', 'de']) {
    const dict = JSON.parse(read(`public/i18n/${lang}.json`));
    for (const k of keys) {
      const val = dict.mg?.[k];
      assert.equal(typeof val, 'string', `${lang} mg.${k} 缺失`);
      assert.ok(val.trim().length > 0, `${lang} mg.${k} 为空`);
      if (lang !== 'en') assert.notEqual(val, enDict.mg[k], `${lang} mg.${k} 与英文完全相同`);
    }
  }
  const gameHtmls = [
    'games/24-game/index.html',
    'games/sudoku/index.html',
    'games/sudoku-6x6/index.html',
    'games/sudoku-4x4/index.html',
    'games/equation-pyramid/index.html',
  ];
  for (const h of gameHtmls) {
    const html = read(h);
    assert.ok(html.includes('<meta name="theme-color" content="#F4F5F9"'), `${h} 静态 theme-color 被改`);
    assert.ok(html.includes('dictVersion:71'), `${h} dictVersion 未 bump 到 71`);
  }
});
