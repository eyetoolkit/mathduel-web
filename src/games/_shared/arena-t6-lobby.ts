/**
 * arena-t6-lobby.ts · NumeriDuel 大厅与首页 Featured 海报层接线
 * 由 lobby-chrome.ts 的 wireLobbyChrome() 调用（覆盖首页 + 5 个大厅，hub 4 页不受影响）。
 */

import './arena-t6-tokens.css';
import './arena-t6-lobby.css';

import { i18nT, i18nDictReady, onI18nChange } from './i18n-t';
import { arenaIcon } from './arena-t6-icons';
import {
  ARENA_STORAGE_KEY,
  MOTION_STORAGE_KEY,
  resolveArenaEnabled,
  resolveMotionPreference,
} from './arena-t6-core';

function readStored(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}

const LOBBY_PLAY_HREFS: Record<string, string> = {
  '/games/24-game': '/games/24-game/?mode=practice',
  '/games/sudoku': '/games/sudoku/?mode=solo',
  '/games/sudoku-6x6': '/games/sudoku-6x6/?mode=solo',
  '/games/sudoku-4x4': '/games/sudoku-4x4/?mode=solo',
  '/games/equation-pyramid': '/games/equation-pyramid/?mode=solo',
};

function resolvePlayHref(pathname: string): string {
  const clean = pathname.replace(/\/+$/, '');
  for (const [base, href] of Object.entries(LOBBY_PLAY_HREFS)) {
    if (clean === `${base}/lobby` || clean === base) return href;
  }
  const solo = document.querySelector<HTMLAnchorElement>('#modeGrid a.mode[data-mode="solo"]');
  const first = document.querySelector<HTMLAnchorElement>('#modeGrid a.mode');
  return (solo || first)?.getAttribute('href') || '/games/24-game/?mode=practice';
}

export function initArenaLobby(): void {
  const root = document.documentElement;
  const enabled = resolveArenaEnabled({
    search: window.location.search,
    stored: readStored(ARENA_STORAGE_KEY),
    defaultEnabled: true,
  });
  if (!enabled) return;

  const applyMotion = (): void => {
    let systemReduced = false;
    try { systemReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { /* noop */ }
    root.dataset.motion = resolveMotionPreference({
      stored: readStored(MOTION_STORAGE_KEY),
      systemReduced,
    });
  };
  applyMotion();
  try {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    mq.addEventListener('change', applyMotion);
  } catch { /* noop */ }
  window.addEventListener('storage', (e) => {
    if (e.key === MOTION_STORAGE_KEY || e.key === ARENA_STORAGE_KEY) applyMotion();
  });

  root.dataset.arena = 'lobby';

  const heroWrap = document.querySelector<HTMLElement>('.g-hero > .wrap') || document.querySelector<HTMLElement>('.g-hero .wrap');
  if (heroWrap && !heroWrap.querySelector('.arena-lobby-play')) {
    const link = document.createElement('a');
    link.className = 'arena-lobby-play';
    link.href = resolvePlayHref(window.location.pathname);
    const text = document.createElement('span');
    text.dataset.i18n = 'mp.play_now';
    if (i18nDictReady()) text.textContent = i18nT('mp.play_now');
    const icoWrap = document.createElement('span');
    icoWrap.style.display = 'inline-flex';
    icoWrap.setAttribute('aria-hidden', 'true');
    icoWrap.innerHTML = arenaIcon('play');
    link.append(text, icoWrap);

    const chips = heroWrap.querySelector('.chips');
    if (chips) heroWrap.insertBefore(link, chips);
    else heroWrap.append(link);

    onI18nChange(() => {
      if (i18nDictReady()) text.textContent = i18nT('mp.play_now');
    });
  }
}
