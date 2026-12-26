import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VT_NAMES, isViewTransitionPath, isReducedMotion,
  assignViewTransitionNames, clearViewTransitionNames,
  handlePageSwap, handlePageReveal, handlePageHide, initViewTransitions,
} from '../src/shared/view-transition.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LANGS = ['en', 'zh', 'ja', 'es', 'fr', 'de'];
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;

function fakeEl(opts = {}) {
  const props = {}, attrs = {};
  if (opts.hidden) attrs['hidden'] = '';
  return {
    style: {
      setProperty(k, v) { props[k] = v; },
      removeProperty(k) { delete props[k]; },
      getPropertyValue(k) { return props[k] || ''; },
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return k in attrs ? attrs[k] : null; },
    hasAttribute(k) { return k in attrs; },
    removeAttribute(k) { delete attrs[k]; },
    getBoundingClientRect() {
      const x = opts.x ?? 10, y = opts.y ?? 10, w = opts.w ?? 200, h = opts.h ?? 60;
      return { x, y, width: w, height: h, left: x, top: y, right: x + w, bottom: y + h };
    },
    _props: props, _attrs: attrs, _display: opts.display || 'block',
  };
}

function fakeDoc({ inMatch = false, sidebarVisible = false } = {}) {
  const topLogo = fakeEl(sidebarVisible ? { x: 0, y: 0, w: 0, h: 0 } : { x: 20, y: 8, w: 120, h: 32 });
  const sbLogo = fakeEl(sidebarVisible ? { x: 20, y: 20, w: 120, h: 32 } : { x: -260, y: 10, w: 120, h: 32 });
  const main = fakeEl({ x: 0, y: 80, w: 1200, h: 700 });
  const all = [topLogo, sbLogo, main];
  return {
    body: { classList: { contains: (c) => inMatch && c === 'in-match' } },
    documentElement: { getAttribute: (k) => (k === 'data-arena' && inMatch ? 'match' : null) },
    defaultView: { getComputedStyle: (el) => ({ display: el._display, visibility: 'visible' }) },
    querySelectorAll(sel) {
      if (sel === '[data-vt-name]') return all.filter((e) => e.hasAttribute('data-vt-name'));
      if (sel.includes('.logo')) return [sbLogo, topLogo];
      if (sel === 'main') return [main];
      return [];
    },
    _els: { topLogo, sbLogo, main },
  };
}

function fakeWin(pathname = '/', search = '') {
  const handlers = {};
  return {
    location: { pathname, search, href: `https://www.numeriduel.com${pathname}${search}` },
    innerWidth: 1440, innerHeight: 900,
    addEventListener(t, fn) { (handlers[t] ||= []).push(fn); },
    matchMedia(q) { return { matches: false, media: q }; },
    _handlers: handlers,
  };
}

test('T8 N VT 白名单仅首页与 5 大厅稳定路径，排除对局参数与 in-match', () => {
  assert.equal(isViewTransitionPath('/'), true);
  assert.equal(isViewTransitionPath('/zh/'), true);
  assert.equal(isViewTransitionPath('/games/sudoku/lobby/'), true);
  assert.equal(isViewTransitionPath('/games/24-game/lobby/'), true);
  assert.equal(isViewTransitionPath('/games/equation-pyramid/lobby/'), true);
  for (const bad of ['/daily/', '/me/', '/worksheets/', '/shop/', '/games/sudoku-9x9/', '/games/sudoku/', '/games/24-game', '/games/equation-pyramid']) {
    assert.equal(isViewTransitionPath(bad), false, bad);
  }
  for (const q of ['?mode=solo', '?room=ABC', '?join=1', '?lang=zh&mode=daily']) {
    assert.equal(isViewTransitionPath('/games/sudoku/lobby/', q), false, q);
  }
  const doc = fakeDoc({ inMatch: true });
  assert.equal(initViewTransitions(fakeWin('/games/sudoku/lobby/'), doc), false);
});

test('T8 N VT 命名唯一、pageswap 对局目的页 skip、bfcache/低动效清理', async () => {
  const doc = fakeDoc({ sidebarVisible: true });
  const names = assignViewTransitionNames(doc, fakeWin());
  assert.deepEqual(names, [VT_NAMES.brand, VT_NAMES.main]);
  assert.equal(doc._els.sbLogo._props['view-transition-name'], 'vt-brand');
  assert.equal(doc._els.topLogo._props['view-transition-name'] || '', '');
  clearViewTransitionNames(doc);
  assert.equal(doc._els.main.hasAttribute('data-vt-name'), false);

  let skipped = 0;
  const win = fakeWin('/games/sudoku/lobby/');
  handlePageSwap({ viewTransition: { ready: Promise.reject(new Error('aborted')), finished: Promise.resolve(), skipTransition() { skipped++; } }, destination: { url: 'https://www.numeriduel.com/games/sudoku/lobby/?mode=solo' } }, win, doc);
  assert.equal(skipped, 1);
  assert.equal(doc._els.main._props['view-transition-name'] || '', '');
  await new Promise((r) => setTimeout(r, 20)); // ready rejection 必须已被兜底

  handlePageReveal({ viewTransition: { finished: Promise.resolve() } }, win, doc);
  assert.equal(doc._els.main._props['view-transition-name'], 'vt-main');
  handlePageHide(doc);
  assert.equal(doc._els.main._props['view-transition-name'] || '', '');
  handlePageReveal({}, win, doc);
  assert.equal(doc._els.main._props['view-transition-name'] || '', '');

  const src = read('src/shared/view-transition.ts');
  assert.ok(!src.includes("addEventListener('click'") && !src.includes('addEventListener("click"'));
  assert.ok(src.includes('Transition was aborted') && src.includes('unhandledrejection'));
  assert.ok(!/\.pushState\s*\(/.test(src));
});

test('T8 N 内联 VT opt-in 只挂 6 个纯大厅/首页 HTML，共用对局 HTML 与非白名单均不 opt-in', () => {
  assert.ok(!fs.existsSync(path.join(ROOT, 'public/css/view-transition.css')));
  const allowed = new Set([
    'index.html', 'games/sudoku/lobby/index.html',
    'games/sudoku-6x6/lobby/index.html', 'games/sudoku-4x4/lobby/index.html',
    'games/24-game/lobby/index.html', 'games/equation-pyramid/lobby/index.html',
  ]);
  const shared = new Set([
    'games/sudoku/index.html', 'games/sudoku-6x6/index.html', 'games/sudoku-4x4/index.html',
    'games/24-game/index.html', 'games/equation-pyramid/index.html',
  ]);
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return ['node_modules', 'dist', '.git'].includes(e.name) ? [] : walk(p);
    return e.name.endsWith('.html') ? [p] : [];
  });
  let optInCount = 0;
  for (const f of walk(ROOT)) {
    const rel = path.relative(ROOT, f).replace(/\\/g, '/');
    const html = read(rel);
    assert.ok(!html.includes('view-transition.css'), `${rel} 不得引用外链 view-transition.css`);
    const m = html.match(/<style data-vt-opt-in>([\s\S]*?)<\/style>/);
    assert.equal(!!m, allowed.has(rel), `${rel} 内联 opt-in 挂载与白名单不符`);
    if (m) {
      optInCount++;
      assert.ok(m[1].includes('@view-transition') && m[1].includes('navigation: auto'));
      assert.ok(m[1].includes('prefers-reduced-motion'));
    }
    if (shared.has(rel)) assert.ok(!m && !html.includes('data-vt-opt-in'), `${rel} 大厅/对局共用 HTML 不得 opt-in`);
  }
  assert.equal(optInCount, 6);
});

test('T8 N Cookie 胶囊 CSS 挂在共享 consent.css 之后且合规', () => {
  const css = read('public/css/consent-pill.css');
  assert.ok(/border-radius:\s*999px/.test(css) && /min-height:\s*44px/.test(css));
  assert.ok(/\.dc-reject[\s\S]*?opacity:\s*1\s*!important/.test(css));
  assert.ok(!/\.dc-reject[^{]*\{[^}]*opacity:\s*0\./.test(css));
  let count = 0;
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return ['node_modules', 'dist', '.git', 'legacy'].includes(e.name) ? [] : walk(p);
    return e.name.endsWith('.html') ? [p] : [];
  });
  for (const f of walk(ROOT)) {
    const s = fs.readFileSync(f, 'utf8');
    if (!s.includes('/shared/consent.css')) continue;
    const ic = s.indexOf('/shared/consent.css'), ip = s.indexOf('/css/consent-pill.css');
    assert.ok(ip > ic, `${path.relative(ROOT, f)} 胶囊 CSS 必须晚于共享 consent.css`);
    count++;
  }
  assert.ok(count >= 20, `consent-pill 覆盖页数过少：${count}`);
});

test('T8 N 铬层词典键无彩色 emoji 且 dictVersion=72 全站一致', () => {
  const keys = ['mp.coin_shop', 'mp.mp_daily_foot_myjourney', 'mp.mp_daily_foot_worksheets', 'mp.mp_daily_rank_elo',
    'mp.mp_me_foot_daily', 'mp.mp_me_foot_worksheets', 'mp.mp_me_privacy', 'mp.mp_ws_btn_print',
    'mg.shared_lobby', 'mg.shared_hint', 'mg.shared_auto_marks', 'mg.shared_notes'];
  const get = (o, k) => k.split('.').reduce((a, p) => a && a[p], o);
  for (const lang of LANGS) {
    const d = JSON.parse(read(`public/i18n/${lang}.json`));
    for (const k of keys) {
      const v = get(d, k);
      assert.ok(typeof v === 'string' && v.length > 0, `${lang} ${k} 为空`);
      assert.ok(!EMOJI.test(v), `${lang} ${k} 仍含 emoji: ${v}`);
    }
  }
  for (const f of ['index.html', 'daily/index.html', 'me/index.html', 'games/sudoku/index.html', 'shop/index.html']) {
    assert.ok(read(f).includes('dictVersion:72'), `${f} dictVersion 未同步到 72`);
  }
  const gate = read('scripts/check-inmatch-geometry.mjs');
  assert.ok(gate.includes('GATE_COOKIE_STATES') && gate.includes("localStorage.setItem('duel_consent','granted')"));
  assert.ok(gate.includes('cookieCovered=') && gate.includes('cookieRejectOpacity='));
});


test('T8 N unhandledrejection 精准兜底仅拦截跨页 VT 中止异常', () => {
  const doc = fakeDoc();
  const win = fakeWin('/games/sudoku/lobby/');
  assert.equal(initViewTransitions(win, doc), true);
  const fns = win._handlers.unhandledrejection || [];
  assert.equal(fns.length, 1);
  let prevented = 0;
  fns[0]({ reason: { name: 'InvalidStateError', message: 'Transition was aborted because of invalid state. Page already revealed' }, preventDefault() { prevented++; } });
  assert.equal(prevented, 1);
  fns[0]({ reason: { name: 'InvalidStateError', message: 'Transition was aborted because of invalid state. ViewTransition opt-in disabled' }, preventDefault() { prevented++; } });
  assert.equal(prevented, 2);
  fns[0]({ reason: new Error('real app bug'), preventDefault() { prevented++; } });
  fns[0]({ reason: { name: 'InvalidStateError', message: 'Some other state error' }, preventDefault() { prevented++; } });
  assert.equal(prevented, 2);
});
