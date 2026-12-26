/**
 * arena-t6-core.ts · NumeriDuel 沉浸层纯函数核心（无 DOM / CSS 副作用，可直接单测）
 */

export const ARENA_STORAGE_KEY = 'nd-arena';
export const MOTION_STORAGE_KEY = 'arena-motion';
export const ARENA_MATCH_THEME_COLOR = '#0B0D1A';
export const ARENA_DEFAULT_THEME_COLOR = '#F4F5F9';
export const ARENA_DARK_THEME_COLOR = '#0E0F1E';

export interface ResolveArenaOptions {
  search?: string;
  stored?: string | null;
  defaultEnabled?: boolean;
}

function flagValue(raw: string | null | undefined): boolean | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (v === '0' || v === 'off' || v === 'false') return false;
  if (v === '1' || v === 'on' || v === 'true') return true;
  return null;
}

/** URL ?arena=0|off|false 或 ?arena=1|on|true 优先（不落盘），其次本地偏好，默认开启 */
export function resolveArenaEnabled(opts: ResolveArenaOptions): boolean {
  const search = opts.search || '';
  try {
    const q = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    const fromUrl = flagValue(q.get('arena'));
    if (fromUrl !== null) return fromUrl;
  } catch {
    // 解析异常时忽略 URL 参数，走偏好回落
  }
  const fromStored = flagValue(opts.stored ?? null);
  if (fromStored !== null) return fromStored;
  return opts.defaultEnabled !== false;
}

export interface MotionResolveOptions {
  stored?: string | null;
  systemReduced?: boolean;
}

export function resolveMotionPreference(opts: MotionResolveOptions): 'reduced' | 'full' {
  const v = (opts.stored || '').trim().toLowerCase();
  if (v === 'reduced' || v === '1' || v === 'true' || v === 'on') return 'reduced';
  if (v === 'full' || v === '0' || v === 'false' || v === 'off') return 'full';
  return opts.systemReduced ? 'reduced' : 'full';
}

/** 对局沉浸 CSS 作用域：html[data-arena="match"] 仅在 arena 开启且 body.in-match 时存在 */
export function planMatchDataArena(enabled: boolean, inMatch: boolean): string | null {
  return enabled && inMatch ? 'match' : null;
}

export function planMatchThemeColor(
  _original: string,
  enabled: boolean,
  inMatch: boolean,
  themeIsDark: boolean,
): string {
  if (enabled && inMatch) return ARENA_MATCH_THEME_COLOR;
  return themeIsDark ? ARENA_DARK_THEME_COLOR : ARENA_DEFAULT_THEME_COLOR;
}

export type EscapeAction = 'close-sheet' | 'close-leavecard' | 'open-leavecard' | 'pass';

export interface EscapeDecisionInput {
  arenaEnabled: boolean;
  inMatch: boolean;
  sheetOpen: boolean;
  leaveCardOpen: boolean;
  modalOpen: boolean;
  editingText: boolean;
}

/** Esc 分层裁决：Sheet > leaveCard > 原生弹窗/文本输入 > 对局内开 leaveCard（绝不 pushState） */
export function shouldInterceptEscape(opts: EscapeDecisionInput): EscapeAction {
  if (!opts.arenaEnabled) return 'pass';
  if (opts.sheetOpen) return 'close-sheet';
  if (opts.leaveCardOpen) return 'close-leavecard';
  if (opts.modalOpen || opts.editingText) return 'pass';
  if (opts.inMatch) return 'open-leavecard';
  return 'pass';
}

/** 清洗原计时/状态条的装饰 emoji，压缩空白并整理分隔点 */
export function cleanStatusText(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/[\u{1F000}-\u{1FAFF}\u{2300}-\u{23FF}\u{2600}-\u{27BF}\uFE0F]/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s*·\s*/g, ' · ')
    .replace(/^(?:·\s*|\s)+|(\s*·|\s)+$/g, '')
    .trim();
}

/** 焦点圈定：仅在首/尾/越界时返回需聚焦的索引，其余返回 null 交给浏览器默认顺序 */
export function trapTabTargetIndex(
  currentIndex: number,
  count: number,
  shiftKey: boolean,
): number | null {
  if (count <= 0) return null;
  if (currentIndex < 0 || currentIndex >= count) return shiftKey ? count - 1 : 0;
  if (shiftKey && currentIndex === 0) return count - 1;
  if (!shiftKey && currentIndex === count - 1) return 0;
  return null;
}
