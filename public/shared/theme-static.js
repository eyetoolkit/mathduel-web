/* ============================================================
 * NumeriDuel · 静态内容页主题切换（.sb-theme）
 * ------------------------------------------------------------
 * 供不走 Vite 打包的静态页（/about/ /contact/ /privacy/ /terms/
 * /join/ /404.html）使用；SPA / lobby / 对局页走 src/theme.ts。
 *
 * 语义与 src/theme.ts 一致（localStorage 'md-theme'）：
 *   未设置 → 跟随系统 prefers-color-scheme（不落盘）
 *   'light' → 用户显式要浅色（落盘）
 *   'dark'  → 用户显式要深色（落盘）
 *
 * 防 FOUC：各页 <head> 内联早脚本已先行设好 data-theme；本脚本负责
 *   注入切换按钮（.top-in 顶栏；无顶栏的 /join/ 浮在右上角）、
 *   绑定点击、同步 aria/图标/地址栏 theme-color、跟随系统实时变更。
 * ============================================================ */
(function () {
  'use strict';

  var scriptEl = document.currentScript;
  var KEY = (scriptEl && scriptEl.getAttribute('data-key')) || 'md-theme';
  var DARK_TC = (scriptEl && scriptEl.getAttribute('data-dark')) || '#0E0F1E';

  var ICON_MOON =
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 13A8 8 0 1 1 11 4a6.5 6.5 0 0 0 9 9z"/></svg>';
  var ICON_SUN =
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2v2.4M12 19.6V22M4.2 4.2l1.7 1.7M18.1 18.1l1.7 1.7M2 12h2.4M19.6 12H22M4.2 19.8l1.7-1.7M18.1 5.9l1.7 1.7"/></svg>';

  // 记录页面原始浅色 theme-color，切回浅色时精确还原
  var LIGHT_TC = '#F4F5F9';
  try {
    var m0 = document.querySelector('meta[name="theme-color"]');
    if (m0 && m0.getAttribute('content')) LIGHT_TC = m0.getAttribute('content');
  } catch (e) {}

  function getStored() {
    try {
      var t = localStorage.getItem(KEY);
      if (t === 'dark' || t === 'light') return t;
    } catch (e) {}
    return null;
  }

  function current() {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  }

  function prefersDark() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    } catch (e) {
      return false;
    }
  }

  function paint(t) {
    var root = document.documentElement;
    if (t === 'dark') root.setAttribute('data-theme', 'dark');
    else root.removeAttribute('data-theme');

    try {
      var meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', t === 'dark' ? DARK_TC : LIGHT_TC);
    } catch (e) {}

    var label = t === 'dark' ? 'Switch to light' : 'Switch to dark';
    var btns = document.querySelectorAll('.sb-theme');
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      b.setAttribute('aria-pressed', String(t === 'dark'));
      b.setAttribute('title', label);
      b.setAttribute('aria-label', label);
      b.innerHTML = t === 'dark' ? ICON_SUN : ICON_MOON;
    }
  }

  function applyTheme(t) {
    paint(t);
    try {
      localStorage.setItem(KEY, t);
    } catch (e) {}
  }

  /* 自动注入切换按钮：
   *   1) 内容页顶栏 .top-in（append 在 .links 之后；≤560px .links 隐藏时按钮仍可见）
   *   2) 无顶栏（/join/ 居中卡片页）→ 浮在视口右上角
   * 页面已自带 .sb-theme 则不重复注入。 */
  function ensureButton() {
    if (document.querySelector('.sb-theme')) return;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sb-theme';
    btn.setAttribute('aria-pressed', 'false');
    btn.setAttribute('aria-label', 'Switch to dark');
    btn.setAttribute('title', 'Switch to dark');
    btn.innerHTML = ICON_MOON;

    var topIn = document.querySelector('.top-in');
    if (topIn) {
      topIn.appendChild(btn);
      return;
    }
    btn.className = 'sb-theme sb-theme-float';
    document.body.appendChild(btn);
  }

  function initTheme() {
    var stored = getStored();
    ensureButton();

    if (stored) {
      paint(stored);
    } else {
      paint(prefersDark() ? 'dark' : 'light');
      try {
        var mq = window.matchMedia('(prefers-color-scheme: dark)');
        var onChange = function (e) {
          if (getStored()) return;
          paint(e.matches ? 'dark' : 'light');
        };
        if (mq.addEventListener) mq.addEventListener('change', onChange);
        else if (mq.addListener) mq.addListener(onChange);
      } catch (e) {}
    }

    document.addEventListener('click', function (e) {
      var target = e.target;
      var btn = target && target.closest ? target.closest('.sb-theme') : null;
      if (!btn) return;
      e.preventDefault();
      applyTheme(current() === 'dark' ? 'light' : 'dark');
    });
  }

  if (document.readyState === 'complete') {
    initTheme();
  } else {
    document.addEventListener('DOMContentLoaded', initTheme);
  }
})();
