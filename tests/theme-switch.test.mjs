/**
 * NumeriDuel · 明/暗主题切换守卫（2026-12-20）
 * ------------------------------------------------------------
 * 覆盖本轮补齐的暗色切换闭环：
 *  1) 根 HTML（首页 / daily / me / shop / worksheets / 5 游戏对局+lobby）均带 md-theme 早脚本
 *  2) 静态内容页（about/contact/privacy/terms/join/404）引用共享 theme-static + 暗色 CSS
 *  3) 首页由 home-redesign.ts 渲染 .sb-theme；hub 4 页与 5 arena 页有静态按钮 + initTheme()
 *  4) game-shell.css 壳层暗色（对局区保持深色）；daily/worksheets/me 暗色补全
 *  5) theme.ts 未设置档跟随系统（不落盘）并监听系统变化
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const GAMES = ['24-game', 'equation-pyramid', 'sudoku', 'sudoku-4x4', 'sudoku-6x6'];
const ROOT_PAGES = [
  'index.html',
  'daily/index.html',
  'me/index.html',
  'shop/index.html',
  'worksheets/index.html',
  ...GAMES.map((g) => `games/${g}/index.html`),
  ...GAMES.map((g) => `games/${g}/lobby/index.html`),
];
const STATIC_PAGES = [
  'public/about/index.html',
  'public/contact/index.html',
  'public/privacy/index.html',
  'public/terms/index.html',
  'public/join/index.html',
  'public/404.html',
];

test('numeriduel 主题：根 HTML 带 md-theme 早脚本与 theme-color', () => {
  const bad = [];
  for (const p of ROOT_PAGES) {
    const s = read(p);
    if (!/localStorage\.getItem\("md-theme"\)/.test(s)) bad.push(`${p} 缺 md-theme 早脚本`);
    if (!/prefers-color-scheme: dark/.test(s)) bad.push(`${p} 早脚本未跟随系统`);
    if (!/#0E0F1E/.test(s)) bad.push(`${p} 早脚本未同步暗色 theme-color`);
    if (!/<meta name="theme-color" content="#F4F5F9"/.test(s)) bad.push(`${p} 缺浅色 theme-color meta`);
  }
  assert.deepEqual(bad, [], bad.slice(0, 10).join('\n'));
});

test('numeriduel 主题：hub 4 页与 5 arena 页有 .sb-theme 静态按钮', () => {
  const pages = [
    'daily/index.html',
    'me/index.html',
    'shop/index.html',
    'worksheets/index.html',
    ...GAMES.map((g) => `games/${g}/index.html`),
    ...GAMES.map((g) => `games/${g}/lobby/index.html`),
  ];
  const bad = pages.filter((p) => !read(p).includes('class="sb-theme"'));
  assert.deepEqual(bad, [], `缺切换按钮：${bad.join(', ')}`);
  assert.ok(read('src/pages/home-redesign.ts').includes('class="sb-theme"'), '首页按钮模板丢失');
});

test('numeriduel 主题：静态内容页引用共享主题脚本并带暗色 CSS', () => {
  const bad = [];
  for (const p of STATIC_PAGES) {
    const s = read(p);
    if (!/localStorage\.getItem\("md-theme"\)/.test(s)) bad.push(`${p} 缺早脚本`);
    if (!/\/shared\/theme-toggle\.css\?v=1/.test(s)) bad.push(`${p} 缺 theme-toggle.css`);
    if (!/\/shared\/theme-static\.js\?v=1[^>]*data-key="md-theme"/.test(s)) bad.push(`${p} 缺 theme-static.js`);
    if (!s.includes('html[data-theme="dark"]')) bad.push(`${p} 缺暗色 CSS`);
  }
  assert.deepEqual(bad, [], bad.join('\n'));
  const js = read('public/shared/theme-static.js');
  for (const k of ["'md-theme'", '.sb-theme', 'prefers-color-scheme: dark', 'matchMedia', 'sb-theme-float']) {
    assert.ok(js.includes(k), `theme-static.js 缺少 ${k}`);
  }
  const css = read('public/shared/theme-toggle.css');
  for (const k of ['width: 44px', 'height: 44px', 'html[data-theme="dark"] .sb-theme']) {
    assert.ok(css.includes(k), `theme-toggle.css 缺少 ${k}`);
  }
});

test('numeriduel 主题：hub 4 页暗色样式与 initTheme 接入', () => {
  const hub = ['daily', 'me', 'shop', 'worksheets'];
  for (const x of hub) {
    assert.ok(read(`src/pages/${x}.ts`).includes('initTheme();'), `${x}.ts 未调用 initTheme()`);
    assert.ok(/from '\.\.\/theme'/.test(read(`src/pages/${x}.ts`)), `${x}.ts 未引入 theme`);
    assert.ok(read(`src/pages/${x}.css`).includes("@import './hub-theme.css';"), `${x}.css 未引入 hub-theme.css`);
  }
  const hubCss = read('src/pages/hub-theme.css');
  assert.ok(hubCss.includes('.sb-theme') && hubCss.includes('html[data-theme="dark"]'));
  assert.ok(/html\[data-theme=["']dark["']\] body\.dhub/.test(read('src/pages/daily.css')));
  assert.ok(/html\[data-theme=["']dark["']\] body\.ws/.test(read('src/pages/worksheets.css')));
  assert.ok(/html\[data-theme=["']dark["']\] body\.mehub\s+\.dh-streak/.test(read('src/pages/me.css')));
});

test('numeriduel 主题：arena 壳层暗色（对局区保持深色）', () => {
  for (const g of GAMES) {
    const ts = read(`src/games/${g}/index.ts`);
    assert.ok(/import\s*\{\s*initTheme\s*\}\s*from\s*'\.\.\/\.\.\/theme'/.test(ts), `${g}/index.ts 未引入 initTheme`);
    assert.ok(ts.includes('initTheme();'), `${g}/index.ts 未调用 initTheme()`);
  }
  const shell = read('src/styles/game-shell.css');
  assert.ok(shell.includes('html[data-theme="dark"] body.has-papergames-shell'));
  assert.ok(shell.includes('.pg-sidebar .sb-theme'));
  assert.ok(shell.includes('--pg-paper: #12131F;'));
});

test('numeriduel 主题：theme.ts 未设置档跟随系统且不落盘', () => {
  const ts = read('src/theme.ts');
  assert.ok(ts.includes('applyTheme(stored ?? systemPref(), false)'));
  assert.ok(ts.includes("matchMedia('(prefers-color-scheme: dark)')"));
  assert.ok(ts.includes('if (!getStored()) applyTheme(systemPref(), false);'));
});
