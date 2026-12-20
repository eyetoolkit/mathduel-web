/**
 * NumeriDuel · 白天/夜晚主题切换
 * ------------------------------------------------------------
 * 整站纸感皮肤（首页 + 各游戏 lobby）都是 body.home-v2 浅色版，
 * 暗色层由本模块切换 html[data-theme="dark"] 触发（CSS 在
 * home-redesign.css 末尾定义）。本文件只负责：
 *   1. 启动时应用已保存/系统偏好的主题（无闪烁由各页 <head> 内联脚本兜底）
 *   2. 委托监听 .sb-theme 点击（首页 SPA 重渲染 / 各 lobby 静态页通用）
 *   3. 持久化到 localStorage('md-theme')，并同步切换按钮图标与 aria 状态
 *
 * 注意：游戏对局页（arena）本就不读 data-theme，保持深色对局区，不受影响。
 */

import { i18nT, onI18nChange } from './games/_shared/i18n-t';

const KEY = 'md-theme';
type Theme = 'dark' | 'light';

const ICON_MOON =
  '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 13A8 8 0 1 1 11 4a6.5 6.5 0 0 0 9 9z"/></svg>';
const ICON_SUN =
  '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4.2"/><path d="M12 2v2.4M12 19.6V22M4.2 4.2l1.7 1.7M18.1 18.1l1.7 1.7M2 12h2.4M19.6 12H22M4.2 19.8l1.7-1.7M18.1 5.9l1.7-1.7"/></svg>';

function getStored(): Theme | null {
  try {
    const t = localStorage.getItem(KEY);
    if (t === 'dark' || t === 'light') return t;
  } catch {
    /* private mode */
  }
  return null;
}

function systemPref(): Theme {
  try {
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
  } catch {
    /* no matchMedia */
  }
  return 'light';
}

function current(): Theme {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

/** 应用主题到 <html> 并同步所有切换按钮 + 地址栏主题色（不落盘） */
export function applyTheme(t: Theme, persist = true): void {
  const root = document.documentElement;
  if (t === 'dark') root.setAttribute('data-theme', 'dark');
  else root.removeAttribute('data-theme');

  if (persist) {
    try {
      localStorage.setItem(KEY, t);
    } catch {
      /* ignore */
    }
  }

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', t === 'dark' ? '#0E0F1E' : '#F4F5F9');

  document.querySelectorAll<HTMLElement>('.sb-theme').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(t === 'dark'));
    const lbl = i18nT(t === 'dark' ? 'common.theme_to_light' : 'common.theme_to_dark');
    btn.setAttribute('title', lbl);
    btn.setAttribute('aria-label', lbl);
    btn.innerHTML = t === 'dark' ? ICON_SUN : ICON_MOON;
  });
}

/** 启动时调用一次：应用已保存/系统偏好，并绑定委托点击监听 */
export function initTheme(): void {
  const stored = getStored();
  // 未设置档不落盘：跟随系统，并监听系统明暗切换实时生效（与 memoryduel / boardduel 三态一致）
  applyTheme(stored ?? systemPref(), false);

  if (!stored) {
    try {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const onChange = () => {
        if (!getStored()) applyTheme(systemPref(), false);
      };
      if (mq.addEventListener) mq.addEventListener('change', onChange);
      else if (mq.addListener) mq.addListener(onChange);
    } catch {
      /* no matchMedia */
    }
  }

  // 委托监听：.sb-theme 在首页 SPA 重渲染后依然存在，无需重复绑定
  document.addEventListener('click', (e: MouseEvent) => {
    const target = e.target as HTMLElement | null;
    const btn = target && target.closest('.sb-theme');
    if (!btn) return;
    e.preventDefault();
    applyTheme(current() === 'dark' ? 'light' : 'dark');
  });

  // 🔴 标题/aria-label 是 applyTheme() 里写进去的，切语言不会自动重写
  //    （它们不是 data-i18n* 属性，i18n.js 管不到），必须整段重跑一次。
  onI18nChange(() => applyTheme(current(), false));
}
