/**
 * arena-match-hud.ts · NumeriDuel 5 款数学沉浸外挂 HUD / Sheet / 退出确认桥接
 *
 * 红线：
 *  · 不调用 enterMatchMode / history.pushState，不修改 match-guard.ts；
 *    返回与退出确认完全复用既有 #*-leavecard 与原生按钮（-stay / -yes / -close）。
 *  · 音效完全代理原 #*-sound 的 click()，状态读 sfxOn()，零状态机复制。
 *  · HUD 动态副标题不挂 data-i18n；静态文案全部 data-i18n + i18nT 双保险。
 */

import './arena-t6-tokens.css';
import './arena-t6.css';

import { i18nT, i18nDictReady, onI18nChange } from './i18n-t';
import { exitMatchToLobby } from './match-guard';
import { sfxOn } from '../../shared/sfx';
import { arenaIcon, type ArenaIconName } from './arena-t6-icons';
import {
  ARENA_STORAGE_KEY,
  MOTION_STORAGE_KEY,
  cleanStatusText,
  planMatchDataArena,
  planMatchThemeColor,
  resolveArenaEnabled,
  resolveMotionPreference,
  shouldInterceptEscape,
  trapTabTargetIndex,
} from './arena-t6-core';

export type ArenaGameId = 'g24' | 's9' | 's6' | 's4' | 'ep';

export interface ArenaMatchHudConfig {
  game: ArenaGameId;
  leaveCardId: string;
  soundBtnId: string;
  titleKey: string;
  lobbyUrl: string;
}

function readStored(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}

function writeStored(key: string, value: string): void {
  try { window.localStorage.setItem(key, value); } catch { /* 隐私模式忽略 */ }
}

export function isArenaEnabledInBrowser(): boolean {
  return resolveArenaEnabled({
    search: window.location.search,
    stored: readStored(ARENA_STORAGE_KEY),
    defaultEnabled: true,
  });
}

function applyMotionPreference(root: HTMLElement): 'reduced' | 'full' {
  let systemReduced = false;
  try { systemReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { /* noop */ }
  const pref = resolveMotionPreference({ stored: readStored(MOTION_STORAGE_KEY), systemReduced });
  root.dataset.motion = pref;
  return pref;
}

function isElementActionable(el: HTMLElement | null): el is HTMLButtonElement {
  if (!el) return false;
  const btn = el as HTMLButtonElement;
  if (btn.disabled || el.hidden || el.classList.contains('hidden')) return false;
  if (el.style.display === 'none' || el.style.visibility === 'hidden') return false;
  const cs = window.getComputedStyle(el);
  return cs.display !== 'none' && cs.visibility !== 'hidden' && el.getClientRects().length > 0;
}

function makeButton(cls: string, label: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  if (label) b.setAttribute('aria-label', label);
  return b;
}

export function initArenaMatchHud(cfg: ArenaMatchHudConfig): void {
  const root = document.documentElement;
  if (!isArenaEnabledInBrowser()) return;

  applyMotionPreference(root);
  try {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    mq.addEventListener('change', () => applyMotionPreference(root));
  } catch { /* 老内核忽略 */ }
  window.addEventListener('storage', (e) => {
    if (e.key === MOTION_STORAGE_KEY || e.key === ARENA_STORAGE_KEY) applyMotionPreference(root);
  });

  root.dataset.arenaGame = cfg.game;

  const leaveCard = document.getElementById(cfg.leaveCardId);
  const soundBtn = document.getElementById(cfg.soundBtnId) as HTMLButtonElement | null;
  if (!leaveCard) return;
  const lc: HTMLElement = leaveCard;

  // 初始 HTML 只有 class="hidden" 没有 hidden 属性，先把 hidden 属性归一化为 true。
  lc.hidden = true;
  lc.classList.add('hidden');

  // hidden 属性与 .hidden class 双向同步（以 hidden 属性为准），修复原生守卫只改属性的不一致。
  new MutationObserver(() => {
    const shouldHideByAttr = lc.hidden;
    const hasHiddenClass = lc.classList.contains('hidden');
    if (shouldHideByAttr !== hasHiddenClass) {
      lc.classList.toggle('hidden', shouldHideByAttr);
    }
  }).observe(lc, { attributes: true, attributeFilter: ['hidden', 'class'] });

  const isLeaveCardOpen = (): boolean => !lc.hidden;

  // ── HUD 骨架 ──
  const hud = document.createElement('div');
  hud.className = 'arena-hud';
  hud.id = 'arena-hud';

  const backBtn = makeButton('arena-hud-btn arena-hud-back', i18nT('common.back'));
  backBtn.innerHTML = arenaIcon('back');
  backBtn.setAttribute('data-i18n-aria-label', 'common.back');

  const mainBox = document.createElement('div');
  mainBox.className = 'arena-hud-main';
  const titleEl = document.createElement('span');
  titleEl.className = 'arena-hud-title';
  titleEl.dataset.i18n = cfg.titleKey;
  if (i18nDictReady()) titleEl.textContent = i18nT(cfg.titleKey);
  const subEl = document.createElement('span');
  subEl.className = 'arena-hud-sub';
  mainBox.append(titleEl, subEl);

  const hudSoundBtn = makeButton('arena-hud-btn arena-hud-sound', i18nT('common.sound'));
  hudSoundBtn.setAttribute('aria-pressed', String(sfxOn()));
  hudSoundBtn.innerHTML = arenaIcon(sfxOn() ? 'soundOn' : 'soundOff');

  const moreBtn = makeButton('arena-hud-btn arena-hud-more', i18nT('mg.arena_more'));
  moreBtn.setAttribute('aria-haspopup', 'dialog');
  moreBtn.setAttribute('aria-expanded', 'false');
  moreBtn.setAttribute('data-i18n-aria-label', 'mg.arena_more');
  moreBtn.innerHTML = arenaIcon('more');

  hud.append(backBtn, mainBox, hudSoundBtn, moreBtn);

  const mountHud = (): boolean => {
    if (hud.isConnected) return true;
    const host = cfg.game === 'ep'
      ? document.querySelector<HTMLElement>('main.ep-arena') || document.querySelector<HTMLElement>('main')
      : document.querySelector<HTMLElement>('main > section.board') || document.querySelector<HTMLElement>('main');
    if (!host) return false;
    host.prepend(hud);
    return true;
  };
  if (!mountHud()) {
    window.setTimeout(() => { mountHud(); }, 300);
  }

  // ── 状态镜像（纯 JS 文本，无 data-i18n） ──
  const lastModeKey = { mode: '' };
  const updateBodyMode = (): void => {
    const active = document.querySelector<HTMLElement>('#tabs .tab.active, #tabs .ep-tab.active, .tabs .tab.active');
    const mode = active?.dataset.mode || new URLSearchParams(window.location.search).get('mode') || '';
    if (mode !== lastModeKey.mode) {
      lastModeKey.mode = mode;
      document.body.dataset.ndMode = mode;
    }
  };
  updateBodyMode();

  const cleanInline = (s: string | null | undefined): string => (s || '').replace(/\s+/g, ' ').trim();

  const updateHudSub = (): void => {
    const active = document.querySelector<HTMLElement>('#tabs .tab.active, #tabs .ep-tab.active, .tabs .tab.active');
    const modeText = cleanInline(active?.textContent);
    const parts: string[] = [];
    if (modeText) parts.push(modeText);

    if (cfg.game === 's9' || cfg.game === 's6' || cfg.game === 's4') {
      const st = cleanStatusText(document.getElementById('stMain')?.textContent || '');
      if (st && st !== modeText) parts.push(st);
    } else if (cfg.game === 'g24') {
      const pracWrap = document.getElementById('pracTimerWrap');
      const pracTimer = document.getElementById('practiceTimer');
      const pracText = pracWrap && !pracWrap.hidden && pracTimer ? cleanStatusText(pracTimer.textContent || '') : '';
      if (pracText) parts.push(pracText);
      const solved = cleanInline(document.getElementById('stSolved')?.textContent);
      if (solved) parts.push(`${i18nT('mg.sg_st_solved')} ${solved}`);
    } else if (cfg.game === 'ep') {
      const t = cleanStatusText(document.getElementById('hudTime')?.textContent || '');
      if (t) parts.push(t);
    }
    const next = parts.join(' · ');
    if (subEl.textContent !== next) subEl.textContent = next;
  };
  updateHudSub();

  // ── 音效代理 ──
  let lastSoundState = sfxOn();
  const syncSoundUi = (): void => {
    const on = sfxOn();
    if (on !== lastSoundState || hudSoundBtn.getAttribute('aria-pressed') !== String(on)) {
      lastSoundState = on;
      hudSoundBtn.setAttribute('aria-pressed', String(on));
      hudSoundBtn.innerHTML = arenaIcon(on ? 'soundOn' : 'soundOff');
    }
    const lbl = i18nT(on ? 'common.sound_on' : 'common.sound_off');
    hudSoundBtn.setAttribute('aria-label', lbl);
    refreshSwitchRow('sound');
  };
  hudSoundBtn.addEventListener('click', () => {
    soundBtn?.click();
    window.setTimeout(syncSoundUi, 0);
    syncSoundUi();
  });
  if (soundBtn) {
    new MutationObserver(() => syncSoundUi()).observe(soundBtn, { attributes: true, attributeFilter: ['aria-pressed'] });
  }

  // ── 设置 Sheet（懒构建、持久节点不重建，切换开关不丢焦点） ──
  let sheetRoot: HTMLElement | null = null;
  let sheetList: HTMLElement | null = null;
  let sheetCloseBtn: HTMLButtonElement | null = null;
  let lastFocusBeforeSheet: HTMLElement | null = null;

  const rowRefs: Partial<Record<'sound' | 'motion' | 'new' | 'hint' | 'answer' | 'fullscreen' | 'leave', HTMLButtonElement>> = {};
  const labelRefs: Record<string, HTMLElement> = {};

  const canUseFullscreen = (): boolean => {
    try {
      return Boolean(document.fullscreenEnabled) && typeof document.documentElement.requestFullscreen === 'function';
    } catch { return false; }
  };

  const buildRow = (
    key: keyof typeof rowRefs,
    icon: ArenaIconName,
    labelKey: string,
    kind: 'switch' | 'action' | 'danger',
  ): HTMLButtonElement => {
    const row = makeButton(`arena-sheet-row arena-sheet-row-${key}${kind === 'danger' ? ' arena-sheet-row-danger' : ''}`, '');
    if (kind === 'switch') {
      row.setAttribute('role', 'switch');
      row.setAttribute('aria-checked', 'false');
    }
    const iconSpan = document.createElement('span');
    iconSpan.className = 'arena-sheet-row-icon';
    iconSpan.setAttribute('aria-hidden', 'true');
    iconSpan.innerHTML = arenaIcon(icon);
    const labelSpan = document.createElement('span');
    labelSpan.className = 'arena-sheet-row-label';
    labelSpan.dataset.i18n = labelKey;
    if (i18nDictReady()) labelSpan.textContent = i18nT(labelKey);
    labelRefs[key] = labelSpan;
    row.append(iconSpan, labelSpan);
    if (kind === 'switch') {
      const pill = document.createElement('span');
      pill.className = 'arena-sheet-pill';
      pill.setAttribute('aria-hidden', 'true');
      row.append(pill);
    }
    rowRefs[key] = row;
    return row;
  };

  const ensureSheet = (): void => {
    if (sheetRoot) return;
    const s = document.createElement('div');
    s.className = 'arena-sheet';
    s.id = 'arena-sheet';
    s.hidden = true;
    s.setAttribute('role', 'dialog');
    s.setAttribute('aria-modal', 'true');
    s.setAttribute('aria-labelledby', 'arena-sheet-title');

    const backdrop = makeButton('arena-sheet-backdrop', i18nT('common.close'));
    backdrop.tabIndex = -1;
    backdrop.addEventListener('click', () => closeSheet(true));

    const panel = document.createElement('div');
    panel.className = 'arena-sheet-panel';
    const head = document.createElement('div');
    head.className = 'arena-sheet-head';
    const title = document.createElement('b');
    title.className = 'arena-sheet-title';
    title.id = 'arena-sheet-title';
    title.dataset.i18n = 'common.settings';
    if (i18nDictReady()) title.textContent = i18nT('common.settings');
    labelRefs.sheetTitle = title;

    sheetCloseBtn = makeButton('arena-sheet-close', i18nT('common.close'));
    sheetCloseBtn.setAttribute('data-i18n-aria-label', 'common.close');
    sheetCloseBtn.innerHTML = arenaIcon('close');
    sheetCloseBtn.addEventListener('click', () => closeSheet(true));
    head.append(title, sheetCloseBtn);

    const list = document.createElement('div');
    list.className = 'arena-sheet-list';
    sheetList = list;

    const soundRow = buildRow('sound', 'soundOn', 'common.sound', 'switch');
    soundRow.addEventListener('click', () => {
      soundBtn?.click();
      window.setTimeout(() => { syncSoundUi(); refreshSheet(); }, 0);
      syncSoundUi();
      refreshSheet();
    });

    const motionRow = buildRow('motion', 'motion', 'mg.arena_reduced_motion', 'switch');
    motionRow.addEventListener('click', () => {
      const next = root.dataset.motion === 'reduced' ? 'full' : 'reduced';
      writeStored(MOTION_STORAGE_KEY, next);
      applyMotionPreference(root);
      refreshSheet();
    });

    const newRow = buildRow('new', 'new', 'common.new_game', 'action');
    newRow.addEventListener('click', () => runSourceAction('#newBtn'));

    const hintRow = buildRow('hint', 'hint', 'mg.arena_hint', 'action');
    hintRow.addEventListener('click', () => runSourceAction('#hintBtn'));

    const answerRow = buildRow('answer', 'answer', 'mg.arena_answer', 'action');
    answerRow.addEventListener('click', () => runSourceAction('#answerBtn'));

    const leaveRow = buildRow('leave', 'exit', 'mg.shared_leave', 'danger');
    leaveRow.addEventListener('click', () => {
      closeSheet(false);
      openLeaveCard();
    });

    list.append(soundRow, motionRow, newRow, hintRow);
    if (cfg.game === 'g24') list.append(answerRow);
    if (canUseFullscreen()) {
      const fsRow = buildRow('fullscreen', 'fullscreen', 'mg.arena_fullscreen', 'action');
      fsRow.addEventListener('click', () => {
        closeSheet(false);
        toggleFullscreen();
      });
      list.append(fsRow);
    }
    list.append(leaveRow);

    panel.append(head, list);
    s.append(backdrop, panel);
    s.addEventListener('keydown', (e) => { e.stopPropagation(); });
    // 注意：上面冒泡 stopPropagation 在 window capture 之后执行，不影响 capture 阶段 Esc/Tab 处理。
    document.body.append(s);
    sheetRoot = s;
  };

  const runSourceAction = (sel: string): void => {
    const src = document.querySelector<HTMLButtonElement>(sel);
    const ok = isElementActionable(src);
    closeSheet(false);
    if (ok && src) src.click();
  };

  const toggleFullscreen = (): void => {
    try {
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => undefined);
      } else {
        void document.documentElement.requestFullscreen().catch(() => undefined);
      }
    } catch { /* 不支持时静默 */ }
  };
  document.addEventListener('fullscreenchange', () => refreshSheet());

  const refreshSwitchRow = (which: 'sound' | 'motion'): void => {
    const row = rowRefs[which];
    if (!row) return;
    const checked = which === 'sound' ? sfxOn() : root.dataset.motion === 'reduced';
    if (row.getAttribute('aria-checked') !== String(checked)) {
      row.setAttribute('aria-checked', String(checked));
    }
  };

  const refreshSheet = (): void => {
    if (!sheetRoot || sheetRoot.hidden) return;
    refreshSwitchRow('sound');
    refreshSwitchRow('motion');
    const sources: Array<['new' | 'hint' | 'answer', string]> = [
      ['new', '#newBtn'],
      ['hint', '#hintBtn'],
      ['answer', '#answerBtn'],
    ];
    for (const [key, sel] of sources) {
      const row = rowRefs[key];
      if (!row) continue;
      row.hidden = !isElementActionable(document.querySelector<HTMLElement>(sel));
    }
  };

  const isSheetOpen = (): boolean => Boolean(sheetRoot && !sheetRoot.hidden);

  const sheetFocusables = (): HTMLElement[] => {
    if (!sheetRoot) return [];
    return Array.from(sheetRoot.querySelectorAll<HTMLElement>('button')).filter((b) => b.tabIndex !== -1 && !b.hidden && b.getClientRects().length > 0);
  };

  function openSheet(): void {
    ensureSheet();
    if (!sheetRoot) return;
    lastFocusBeforeSheet = (document.activeElement as HTMLElement | null) ?? null;
    refreshSheet();
    sheetRoot.hidden = false;
    moreBtn.setAttribute('aria-expanded', 'true');
    window.requestAnimationFrame(() => {
      if (!sheetRoot || sheetRoot.hidden) return;
      const target = sheetFocusables()[0] || sheetCloseBtn;
      target?.focus({ preventScroll: true });
    });
  }

  function closeSheet(restoreFocus: boolean): void {
    if (!sheetRoot || sheetRoot.hidden) return;
    sheetRoot.hidden = true;
    moreBtn.setAttribute('aria-expanded', 'false');
    if (restoreFocus) {
      const target = lastFocusBeforeSheet && lastFocusBeforeSheet.isConnected ? lastFocusBeforeSheet : moreBtn;
      target.focus({ preventScroll: true });
    }
  }

  moreBtn.addEventListener('click', () => {
    if (isSheetOpen()) closeSheet(true);
    else openSheet();
  });

  // ── 返回确认卡桥接（复用原生 exitMatchToLobby 出口，不 pushState） ──
  // 原生 HTML 三键 id 是 g24-leave-stay 形态，而 match-guard 按 `${leaveCardId}-stay` 查找
  // 导致 4 款共享守卫三键未绑定。桥接层补齐正确 id 的绑定：stay/close 仅关框，
  // yes 走原生 exitMatchToLobby（保留原生 backGuard/popstate 消费语义）。
  const lcBase = cfg.leaveCardId.replace(/-leavecard$/, '');
  const stayBtn = (document.getElementById(`${lcBase}-leave-stay`) as HTMLButtonElement | null)
    || lc.querySelector<HTMLButtonElement>('.leave-acts .is-primary');
  const closeBtn = (document.getElementById(`${lcBase}-leave-close`) as HTMLButtonElement | null)
    || lc.querySelector<HTMLButtonElement>('.leave-h button');
  const yesBtn = (document.getElementById(`${lcBase}-leave-yes`) as HTMLButtonElement | null)
    || lc.querySelector<HTMLButtonElement>('.leave-acts .is-danger');

  const bindLcOnce = (el: HTMLElement | null, fn: () => void): void => {
    if (!el || el.dataset.arenaLcBound === '1') return;
    el.dataset.arenaLcBound = '1';
    el.addEventListener('click', fn);
  };
  const hideLc = (): void => {
    lc.hidden = true;
    lc.classList.add('hidden');
  };
  bindLcOnce(stayBtn, hideLc);
  bindLcOnce(closeBtn, hideLc);
  bindLcOnce(yesBtn, () => {
    hideLc();
    exitMatchToLobby({ leaveCardId: cfg.leaveCardId, lobbyUrl: cfg.lobbyUrl });
  });

  function openLeaveCard(): void {
    lc.hidden = false;
    lc.classList.remove('hidden');
    window.requestAnimationFrame(() => {
      if (isLeaveCardOpen()) stayBtn?.focus({ preventScroll: true });
    });
  }

  function closeLeaveCard(): void {
    hideLc();
    if (document.body.classList.contains('in-match')) {
      backBtn.focus({ preventScroll: true });
    }
  }

  backBtn.addEventListener('click', () => {
    openLeaveCard();
  });

  let leaveCardWasOpen = false;
  new MutationObserver(() => {
    const open = isLeaveCardOpen();
    if (open === leaveCardWasOpen) return;
    leaveCardWasOpen = open;
    if (open) {
      window.requestAnimationFrame(() => {
        if (isLeaveCardOpen() && !lc.contains(document.activeElement)) {
          stayBtn?.focus({ preventScroll: true });
        }
      });
    } else if (lc.contains(document.activeElement) || document.activeElement === document.body) {
      if (document.body.classList.contains('in-match')) backBtn.focus({ preventScroll: true });
    }
  }).observe(lc, { attributes: true, attributeFilter: ['hidden', 'class'] });

  // ── 原生弹窗与输入态探测（Esc 先让原生处理） ──
  const hasOpenNativeModal = (): boolean => {
    const sel = '#overlay.show, .overlay.show, #shareOverlay.show, #lobby.show, .modal.show, .sheet-backdrop.show';
    const nodes = document.querySelectorAll<HTMLElement>(sel);
    for (const n of nodes) {
      if (getComputedStyle(n).display !== 'none' && !n.hidden) return true;
    }
    if (cfg.game === 'ep') {
      const ov = document.getElementById('overlay');
      if (ov && !ov.hidden) return true;
    }
    return false;
  };

  const isEditingText = (t: EventTarget | null): boolean => {
    if (!(t instanceof HTMLElement)) return false;
    if (t.isContentEditable) return true;
    const tag = t.tagName;
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'INPUT') {
      const type = (t as HTMLInputElement).type;
      return type !== 'button' && type !== 'submit' && type !== 'checkbox' && type !== 'radio';
    }
    return false;
  };

  // ── 全局 Esc / Tab（capture 阶段，抢在原生 window 冒泡 Esc 硬跳之前裁决） ──
  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      const action = shouldInterceptEscape({
        arenaEnabled: true,
        inMatch: document.body.classList.contains('in-match'),
        sheetOpen: isSheetOpen(),
        leaveCardOpen: isLeaveCardOpen(),
        modalOpen: hasOpenNativeModal(),
        editingText: isEditingText(e.target),
      });
      if (action === 'pass') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (action === 'close-sheet') closeSheet(true);
      else if (action === 'close-leavecard') closeLeaveCard();
      else openLeaveCard();
      return;
    }

    if (e.key === 'Tab') {
      if (isSheetOpen()) {
        const items = sheetFocusables();
        const cur = items.indexOf(document.activeElement as HTMLElement);
        const target = trapTabTargetIndex(cur, items.length, e.shiftKey);
        if (target !== null) {
          e.preventDefault();
          items[target]?.focus({ preventScroll: true });
        }
        return;
      }
      if (isLeaveCardOpen()) {
        const items = Array.from(lc.querySelectorAll<HTMLElement>('button:not([disabled])')).filter((b) => b.getClientRects().length > 0);
        const cur = items.indexOf(document.activeElement as HTMLElement);
        const target = cur === -1 ? 0 : trapTabTargetIndex(cur, items.length, e.shiftKey);
        if (target !== null) {
          e.preventDefault();
          items[target]?.focus({ preventScroll: true });
        }
      }
    }
  }, true);

  // ── 对局态 data-arena / theme-color 同步 ──
  const syncMatchState = (): void => {
    const inMatch = document.body.classList.contains('in-match');
    const da = planMatchDataArena(true, inMatch);
    if (da) root.dataset.arena = da;
    else root.removeAttribute('data-arena');
    updateBodyMode();
    if (inMatch) updateHudSub();
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) {
      const nextColor = planMatchThemeColor(
        meta.content,
        true,
        inMatch,
        root.getAttribute('data-theme') === 'dark',
      );
      if (meta.content !== nextColor) meta.content = nextColor;
    }
  };
  new MutationObserver(() => syncMatchState()).observe(document.body, {
    attributes: true,
    attributeFilter: ['class'],
  });
  new MutationObserver(() => syncMatchState()).observe(root, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });
  const themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (themeMeta) {
    new MutationObserver(() => {
      const desired = planMatchThemeColor(
        themeMeta.content,
        true,
        document.body.classList.contains('in-match'),
        root.getAttribute('data-theme') === 'dark',
      );
      if (themeMeta.content !== desired) themeMeta.content = desired;
    }).observe(themeMeta, { attributes: true, attributeFilter: ['content'] });
  }
  syncMatchState();
  window.setTimeout(syncMatchState, 800);

  onI18nChange(() => {
    if (!i18nDictReady()) return;
    const backLbl = i18nT('common.back');
    backBtn.setAttribute('aria-label', backLbl);
    moreBtn.setAttribute('aria-label', i18nT('mg.arena_more'));
    sheetCloseBtn?.setAttribute('aria-label', i18nT('common.close'));
    for (const node of Object.values(labelRefs)) {
      if (!node.dataset.i18n) continue;
      node.textContent = i18nT(node.dataset.i18n);
    }
    syncSoundUi();
    updateHudSub();
  });

  window.setInterval(() => {
    if (document.hidden) return;
    if (document.body.classList.contains('in-match')) updateHudSub();
    if (isSheetOpen()) refreshSheet();
    if (sheetList) refreshSwitchRow('sound');
  }, 400);
}
