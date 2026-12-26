/**
 * T8 跨页连续转场（Cross-document View Transitions）— NumeriDuel
 * ----------------------------------------------------------------
 *  1. 仅首页与 5 款稳定大厅路径（且非 in-match / 无 ?mode/?room/?join）启用；
 *     对局态（body.in-match 或 html[data-arena="match"]）与非白名单目的页一律 skipTransition 退回普通跳转。
 *  2. 不监听点击、不 preventDefault、不做 history 伪路由：不支持跨页 VT 的浏览器自然整页跳转。
 *  3. 品牌名 vt-brand 与主内容名 vt-main 全局唯一（仅选可见且在视口内的节点）；
 *     pagehide（含 bfcache persisted）、pagereveal 无 VT、reveal、finished（含 reject）统一清理。
 *  4. 系统 prefers-reduced-motion 或站内 data-motion="reduced" 主动 skipTransition()。
 */

export const VT_NAMES = {
  brand: 'vt-brand',
  main: 'vt-main',
} as const;

const VT_MARK = 'data-vt-name';
const LOCALE_PREFIX_RE = /^\/(?:en|zh|ja|es|fr|de)(?=\/)/;
const LOCALE_HOME_RE = /^\/(?:en|zh|ja|es|fr|de)$/;
const LOBBY_RE = /^\/games\/(?:sudoku|sudoku-6x6|sudoku-4x4|24-game|equation-pyramid)\/lobby$/;
const BLOCKED_PARAMS = ['mode', 'room', 'join'];

interface VTEventLike {
  viewTransition?: {
    ready?: Promise<unknown>;
    finished?: Promise<unknown>;
    skipTransition?: () => void;
  } | null;
  destination?: { url?: string } | null;
  url?: string;
}

interface WindowWithFlag extends Window {
  __ndT8ViewTransitionWired?: boolean;
}

export function isViewTransitionPath(pathname: string, search = ''): boolean {
  try {
    const q = new URLSearchParams(search || '');
    for (const key of BLOCKED_PARAMS) {
      if (q.get(key) !== null) return false;
    }
  } catch {
    return false;
  }
  let p = (pathname || '/').toLowerCase();
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  if (p === '') p = '/';
  if (p === '/' || LOCALE_HOME_RE.test(p)) return true;
  const stripped = p.replace(LOCALE_PREFIX_RE, '') || '/';
  return LOBBY_RE.test(stripped);
}

function isStableLobbyDom(doc: Document): boolean {
  const b = doc.body;
  if (b && b.classList.contains('in-match')) return false;
  const de = doc.documentElement;
  if (de && de.getAttribute('data-arena') === 'match') return false;
  return true;
}

export function isReducedMotion(doc: Document, win: Window): boolean {
  try {
    if (typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches) return true;
  } catch { /* ignore */ }
  try {
    if (doc.documentElement && doc.documentElement.getAttribute('data-motion') === 'reduced') return true;
  } catch { /* ignore */ }
  try {
    if (typeof win.localStorage !== 'undefined' && win.localStorage.getItem('arena-motion') === 'reduced') return true;
  } catch { /* ignore */ }
  return false;
}

function isNameable(el: Element | null | undefined, vw: number, vh: number, doc: Document): el is HTMLElement {
  if (!el || !(el as HTMLElement).style) return false;
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return false;
  const win = doc.defaultView;
  if (win && typeof win.getComputedStyle === 'function') {
    const cs = win.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
  }
  if (typeof el.getBoundingClientRect !== 'function') return false;
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return false;
  return r.right > 0 && r.bottom > 0 && r.left < vw && r.top < vh;
}

export function clearViewTransitionNames(doc: Document): void {
  const marked = Array.from(doc.querySelectorAll('[' + VT_MARK + ']'));
  for (const node of marked) {
    const el = node as HTMLElement;
    if (el.style && typeof el.style.removeProperty === 'function') el.style.removeProperty('view-transition-name');
    el.removeAttribute(VT_MARK);
  }
}

export function assignViewTransitionNames(doc: Document, win?: Window | null): string[] {
  clearViewTransitionNames(doc);
  const w = win || doc.defaultView;
  const vw = (w && w.innerWidth) || 1024;
  const vh = (w && w.innerHeight) || 768;
  const used = new Set<Element>();
  const names: string[] = [];
  const apply = (el: Element, name: string): void => {
    const h = el as HTMLElement;
    used.add(el);
    h.style.setProperty('view-transition-name', name);
    h.setAttribute(VT_MARK, name);
    names.push(name);
  };

  const brandCandidates = Array.from(
    doc.querySelectorAll('.pg-sidebar .logo, .sb-top .logo, header .logo, .logo'),
  );
  for (const c of brandCandidates) {
    if (isNameable(c, vw, vh, doc) && !used.has(c)) { apply(c, VT_NAMES.brand); break; }
  }
  for (const m of Array.from(doc.querySelectorAll('main'))) {
    if (!used.has(m) && isNameable(m, vw, vh, doc)) { apply(m, VT_NAMES.main); break; }
  }
  return names;
}

function safeSkip(vt: NonNullable<VTEventLike['viewTransition']>): void {
  try { if (typeof vt.skipTransition === 'function') vt.skipTransition(); } catch { /* ignore */ }
}

function settleCleanup(vt: NonNullable<VTEventLike['viewTransition']>, doc: Document): void {
  const done = (): void => clearViewTransitionNames(doc);
  const noop = (): void => {};
  // Attach rejection handlers on both ready and finished before any branch/skipTransition.
  try {
    if (vt.ready && typeof vt.ready.then === 'function') vt.ready.then(noop, noop);
    if (vt.finished && typeof vt.finished.then === 'function') vt.finished.then(done, done);
  } catch { /* ignore */ }
}

function resolveDestUrl(ev: VTEventLike): string {
  if (ev.destination && typeof ev.destination.url === 'string') return ev.destination.url;
  if (typeof ev.url === 'string') return ev.url;
  return '';
}

export function handlePageSwap(ev: VTEventLike, win: Window, doc: Document): void {
  const vt = ev ? ev.viewTransition : null;
  if (!vt) { clearViewTransitionNames(doc); return; }
  settleCleanup(vt, doc);
  if (!isViewTransitionPath(win.location.pathname, win.location.search) || !isStableLobbyDom(doc)) {
    clearViewTransitionNames(doc);
    safeSkip(vt);
    return;
  }
  const rawDest = resolveDestUrl(ev);
  if (rawDest) {
    try {
      const u = new URL(rawDest, win.location.href);
      if (!isViewTransitionPath(u.pathname, u.search)) {
        clearViewTransitionNames(doc);
        safeSkip(vt);
        return;
      }
    } catch { /* keep conservative naming */ }
  }
  if (isReducedMotion(doc, win)) {
    clearViewTransitionNames(doc);
    safeSkip(vt);
    return;
  }
  assignViewTransitionNames(doc, win);
}

export function handlePageReveal(ev: VTEventLike, win: Window, doc: Document): void {
  clearViewTransitionNames(doc);
  const vt = ev ? ev.viewTransition : null;
  if (!vt) return;
  settleCleanup(vt, doc);
  if (!isViewTransitionPath(win.location.pathname, win.location.search) || !isStableLobbyDom(doc)) return;
  if (isReducedMotion(doc, win)) { safeSkip(vt); return; }
  assignViewTransitionNames(doc, win);
}

export function handlePageHide(doc: Document): void {
  clearViewTransitionNames(doc);
}

function onUnhandledRejection(ev: PromiseRejectionEvent): void {
  try {
    const reason = ev.reason as { name?: string; message?: string } | null | undefined;
    const name = reason && reason.name ? String(reason.name) : '';
    const msg = reason && typeof reason.message === 'string' ? reason.message : String(reason || '');
    // Cross-document VT aborts (destination opted out after pageswap, or page already revealed)
    // reject a browser-internal promise not exposed as ready/finished. Suppress only that abort.
    if (name === 'InvalidStateError' && msg.indexOf('Transition was aborted') !== -1) {
      ev.preventDefault();
    }
  } catch { /* ignore */ }
}

export function initViewTransitions(win?: Window, doc?: Document): boolean {
  const w = (win || (typeof window !== 'undefined' ? window : null)) as WindowWithFlag | null;
  const d = doc || (typeof document !== 'undefined' ? document : null);
  if (!w || !d) return false;
  if (w.__ndT8ViewTransitionWired) return true;
  if (!isViewTransitionPath(w.location.pathname, w.location.search) || !isStableLobbyDom(d)) return false;

  w.addEventListener('pageswap', (ev) => handlePageSwap(ev as unknown as VTEventLike, w, d));
  w.addEventListener('pagereveal', (ev) => handlePageReveal(ev as unknown as VTEventLike, w, d));
  w.addEventListener('pagehide', () => handlePageHide(d));
  w.addEventListener('reveal', () => clearViewTransitionNames(d));
  w.addEventListener('unhandledrejection', onUnhandledRejection);
  w.__ndT8ViewTransitionWired = true;
  return true;
}
