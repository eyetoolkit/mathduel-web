// UI v2 令牌守卫（numeriduel）—— 2026-12-19 三站 UI 统一（对齐 memoryduel UI v2）
// 覆盖：vendor 设计系统令牌/组件、四页纸感皮肤（daily/me/shop/worksheets）、公共内容页。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

test('设计系统令牌（vendor）对齐 memoryduel UI v2：冷纸 / Sora / 半径 / 阴影 / 动效 / 暗色', () => {
  const css = read('vendor/tri-design-system/src/styles/tokens.css');
  for (const token of [
    '--bg:             #F4F5F9;',
    '--bg-subtle:      #F1F2FA;',
    '--border:         #E3E6F0;',
    '--border-strong:  #C7CBEE;',
    '--text-strong:    #15132E;',
    '--text:           #1E1B39;',
    '--text-muted:     #5B6079;',
    '--r-btn: 11px; --r-card: 18px;',
    '--e-1: 0 1px 2px rgba(30, 27, 57, 0.05);',
    '--dur-fast: 140ms; --dur-base: 240ms; --dur-slow: 360ms; --dur-slower: 520ms;',
    '--focus-ring: 0 0 0 2px var(--surface), 0 0 0 4px var(--brand-ring);',
    // 暗色 v2
    '--bg: #12131F;',
    '--surface: #1A1B2E;',
    '--surface-raised: #222336;',
    '--border: #2D2E48;',
    '--brand-50:  #1D1F45;',
    '--brand-text: #A5B4FC;',
    // 正文 Sora / 标题 Space Grotesk
    "--font-sans:    'Sora', 'Space Grotesk',",
    "--font-display: 'Space Grotesk', 'Sora',",
  ]) {
    assert.ok(css.includes(token), `vendor tokens.css 缺少: ${token}`);
  }
  // 注释里会记载历史值（如「原琥珀 #EA580C 弃用」），只检查真实声明
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const stale of ['#F7F8FA', '#F1F4F8', '#0B1120', '#1E293B', '#EA580C', '#C2410C', 'rgba(15, 23, 42']) {
    assert.ok(!cssNoComments.includes(stale), `vendor tokens.css 仍残留旧世代色值: ${stale}`);
  }
});

test('设计系统组件层 components.css：立体主按钮 / 次按钮 / 卡片 18px / 暗色', () => {
  const css = read('vendor/tri-design-system/src/styles/components.css');
  for (const sel of [
    '.btn {',
    '.btn-primary {',
    '.btn-outline {',
    '.btn-ghost {',
    '.card {',
    'html[data-theme="dark"] .btn-primary',
    'html[data-theme="dark"] .btn-ghost',
  ]) {
    assert.ok(css.includes(sel), `components.css 缺少: ${sel}`);
  }
  assert.ok(css.includes('box-shadow: 0 3px 0 var(--brand-800), 0 8px 20px rgba(79, 70, 229, .20);'), '主按钮需 3D 底边（与 memoryduel v2 同参）');
  assert.ok(css.includes('border-radius: var(--r-btn);'), '.btn 半径应为 --r-btn 11px');
  assert.ok(css.includes('border-radius: var(--r-card);'), '.card 半径应为 --r-card 18px');
  assert.ok(!css.includes('linear-gradient(140deg, var(--brand-600), var(--brand-700))'), '主按钮不应再用旧渐变药丸');
});

test('四页纸感皮肤（daily/me/shop/worksheets）：冷纸调色板 + Sora 字体 + 暗色 v2', () => {
  const brand = read('src/pages/brand-tokens.css');
  assert.ok(brand.includes("@import '../../vendor/tri-design-system/src/styles/tokens.css';"), 'brand-tokens.css 应直接消费共享 tokens（vendor 派生）');
  assert.ok(brand.includes('--indigo-deep: var(--brand-700);'), '主按钮深靛别名应指向 --brand-700（白字 6.29:1）');
  assert.ok(brand.includes('--indigo-deepest: var(--brand-800);'));
  assert.ok(!/#[0-9a-f]{6}/i.test(brand.replace(/\/\*[\s\S]*?\*\//g, '')), 'brand-tokens.css 不应再写死色值或 @font-face');
  const tokens = read('vendor/tri-design-system/src/styles/tokens.css');
  assert.ok(tokens.includes("font-family: 'Sora'"), '字体声明统一在共享 tokens v3');
  assert.ok(tokens.includes('space-grotesk-latin-400.woff2') && tokens.includes('space-grotesk-latin-700.woff2'), 'Space Grotesk 应双档 400/700');

  const daily = read('src/pages/daily.css');
  assert.ok(daily.includes('--ui: var(--font-sans);'), 'daily 正文应走 Sora（--font-sans）');
  assert.ok(daily.includes('--disp: var(--font-display);'), 'daily 标题应走 Space Grotesk（--font-display）');

  for (const [file, dark] of [
    ['src/pages/me.css', true],
    ['src/pages/shop.css', true],
    ['src/pages/worksheets.css', false],
  ]) {
    const css = read(file);
    assert.ok(css.includes('--paper: #F4F5F9;'), `${file} 底色应为冷纸 #F4F5F9`);
    assert.ok(css.includes('--ink: #1E1B39;'), `${file} 文字应为靛墨 #1E1B39`);
    assert.ok(css.includes('--line: #E3E6F0;'), `${file} 描边应为 #E3E6F0`);
    assert.ok(css.includes('font-family: var(--font-sans);'), `${file} 正文应为 Sora（--font-sans）`);
    for (const stale of ['#F6F5EF', '#E3E7F0', '#10142A', '#6B7290', '#14162B', '#1C1F3A', '#2C2F55', '#9AA1B9']) {
      assert.ok(!css.includes(stale), `${file} 仍残留暖纸世代色值: ${stale}`);
    }
    if (dark) {
      assert.ok(css.includes('--paper: #12131F;') && css.includes('--card: #1A1B2E;') && css.includes('--line: #2D2E48;') && css.includes('--muted: #9AA0BC;'), `${file} 暗色应使用 v2 色板`);
    }
  }
});

test('公共内容页与 join 页：字体角色对齐 v2、无暖纸残留', () => {
  for (const p of ['public/404.html', 'public/about/index.html', 'public/contact/index.html', 'public/privacy/index.html', 'public/terms/index.html']) {
    const html = read(p);
    assert.ok(html.includes("--ui:'Sora',"), `${p} 正文 --ui 应为 Sora`);
    assert.ok(html.includes("--disp:'Space Grotesk',"), `${p} 标题 --disp 应为 Space Grotesk`);
    assert.ok(html.includes('--paper:#F4F5F9'), `${p} 底色应为 #F4F5F9`);
  }
  const join = read('public/join/index.html');
  assert.ok(join.includes('--paper:#F4F5F9') && join.includes('--ink:#1E1B39') && join.includes('--line:#E3E6F0'), 'join 页应为冷纸色板');
  assert.ok(!join.includes('#F6F5EF'), 'join 页不应残留暖纸 #F6F5EF');
  assert.ok(join.includes('@font-face'), 'join 页需声明 Sora 字体');
});

test('设计系统同步状态一致（vendor = node_modules）', () => {
  const dst = 'node_modules/@tri-sites/design-system/src/styles/tokens.css';
  if (!existsSync(join(ROOT, dst))) return; // 未安装依赖时跳过
  assert.equal(read(dst), read('vendor/tri-design-system/src/styles/tokens.css'), 'vendor 与 node_modules 不一致，请运行 node scripts/sync-vendor-design-system.cjs');
});
