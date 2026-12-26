import { initTheme } from '../../theme';
/**
 * 4×4 数独 · UI 编排（小朋友入门款）
 * 模式：solo / daily（每日种子题）/ timed（45s 连解）/ battle（好友对战）/ random（随机匹配，走竞赛外壳）
 * 视觉：24 ARENA 同款 token（body.arena remap），三级 SVG 网格线（2×2 宫粗线），
 *       大字号数字（clamp 1.8–2.7rem），2×2 数字键盘呼应宫结构。
 * 单档（无难度分级）；battle/random 由 mountCompetition 接管（CF DO 路径）。
 */

import '@tri-sites/design-system/styles';
import { recordDaily } from '../cross-game';
import '../../styles/game-shell.css';
import '../24-game/styles.css';
import '../24-game/arena.css';
import './s4.css';
import { initArenaMatchHud } from '../_shared/arena-match-hud';
import { initI18n, mountHeader, toast } from '@tri-sites/design-system';
import {
  colOf,
  findConflicts,
  generatePuzzle,
  boxOf,
  rowOf,
  mulberry32,
  dailyPuzzle4x4,
  shanghaiDateKey,
  type Grid,
  type Puzzle,
} from './engine';
import { mountCompetition } from '../_shared/mp-client';
import { createSudokuAdapter } from '../_shared/mp-adapters/sudoku';
import { playSfx } from '../../shared/sfx';
import { bindLeaveCard, enterMatchMode, exitMatchToLobby } from '../_shared/match-guard';
import { bindSoundButton, keepAudioAlive } from '../_shared/match-sound';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;

import { i18nT, escHtml, onI18nChange } from '../_shared/i18n-t';
initI18n();
mountHeader(($('header') as HTMLElement | null) ?? document.createElement('div'), {
  brandName: 'NumeriDuel',
  brandSub: 'Sudoku 4×4',
  brandSubKey: 'math_home.g_s4',
  mark: '▦',
  nav: [
    { labelKey: 'nav.home', href: '/' },
    { labelKey: 'nav.games', href: '/#games' },
    ],
});

type Mode = 'solo' | 'timed' | 'daily';

const TIMED_LIMIT = 45;
const MAX_MISTAKES = 3; // 累计 3 次错误即负

/* ─── 状态 ─── */
const st = {
  view: 'lobby' as 'lobby' | 'play',
  mode: 'solo' as Mode,
  puzzle: null as Puzzle | null,
  grid: new Array(16).fill(0) as Grid,
  filledBy: new Array(16).fill(0) as number[], // 1 玩家填（着色用）
  marks: Array.from({ length: 16 }, () => new Set<number>()), // pencil marks
  sel: -1,
  running: false,
  startTs: 0,
  elapsed: 0,
  timer: null as number | null,
  mistakes: 0,
  flash: new Set<number>(), // 临时错误高亮
  notes: false,
  undoStack: [] as UndoEntry[],
  // timed
  timedSolved: 0,
  timedDealt: 0,
  timedStreak: 0,
  timedStartTs: 0,
};

let conflictCache: Set<number> = new Set();
/** 「选格」初始文案跟踪：resetBoard 写入，renderMatchChrome 判定是否重写（P2-5，9×9/6×6 同款） */
let pickFirstText = '';

const LS_BEST = 's4_best_v1';
const LS_DAILY = 's4_daily_v1';
const readJSON = <T>(k: string, fb: T): T => {
  try {
    const v = localStorage.getItem(k);
    return v ? (JSON.parse(v) as T) : fb;
  } catch {
    return fb;
  }
};
const writeJSON = (k: string, v: unknown): void => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch { /* ignore */ }
};
const fmt = (sec: number): string => `${sec.toFixed(1)}s`;
const fmtClock = (sec: number): string => {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/* ═══ 模式选择页（独立 MPA 入口）═══ */
const LOBBY_URL = '/games/sudoku-4x4/lobby/';
const goLobby = (): void => {
  location.href = LOBBY_URL;
};

/* ═══ 退出守卫 + 沉浸态（24-game 第 1/4/6 轮范式 · 2026-10-03 接入）═══ */
const MATCH_GUARD_OPTS = { leaveCardId: 's4-leavecard', lobbyUrl: LOBBY_URL };
bindLeaveCard(MATCH_GUARD_OPTS);
bindSoundButton('s4-sound');
keepAudioAlive();

function enterMode(m: Mode): void {
  stopAll();
  st.view = 'play';
  st.mode = m;
  document.querySelectorAll<HTMLButtonElement>('#tabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.mode === m));
  startRound();
  // 进对局统一入口
  enterMatchMode(MATCH_GUARD_OPTS);
  playSfx('start');
}

function stopAll(): void {
  if (st.timer) window.clearInterval(st.timer);
  st.timer = null;
  st.running = false;
}

/* ═══ 开局 ═══ */
/* 🔴 横幅必须独立成函数：enterMode() 发生在 dict 异步就绪之前，
   直接把 i18nT() 的结果写进 DOM 会把裸 key 固化下来（RULES-FE-D.md #88/#133 同类）。
   字典就绪或语言切换后用 renderModeBanner() 重画。
   ⚠️ timed 的「已解/连对」由 tick() 每秒写入 #tmSolved/#tmStreak，
      所以标签与数值必须分开成节点，不能把整句拍平成字符串。 */
function renderModeBanner(): void {
  const inner = (() => {
    if (st.mode === 'timed') {
      return `<div class="b-title">${escHtml(i18nT('mg.sd_banner_timed', { limit: TIMED_LIMIT }))}</div>`
        + `<div class="b-sub">${escHtml(i18nT('mg.pyr_lbl_solved'))} <b id="tmSolved">${st.timedSolved}</b> · `
        + `${escHtml(i18nT('mg.pyr_lbl_streak'))} <b id="tmStreak">${st.timedStreak}</b> · `
        + `${escHtml(i18nT('mg.sd_mistakes_end', { max: MAX_MISTAKES }))}</div>`;
    }
    if (st.mode === 'daily') {
      return `<div class="b-title">📅 ${escHtml(i18nT('ml.mt_s4_daily'))} · ${escHtml(shanghaiDateKey())}</div>`
        + `<div class="b-sub">${escHtml(i18nT('mg.sd_banner_daily_sub'))}</div>`;
    }
    return `<div class="b-title">${escHtml(i18nT('mg.sd_banner_solo'))}</div>`
      + `<div class="b-sub">${escHtml(i18nT('mg.sd_banner_solo_sub'))}</div>`;
  })();
  banner(`<div class="banner${st.mode === 'timed' ? ' daily timed' : ''}"><div class="daily-top"><div class="daily-meta">${inner}</div></div></div>`);
}

function startRound(): void {
  stopAll();
  st.undoStack.length = 0;
  if (st.mode === 'timed') {
    st.timedStartTs = Date.now();
    st.timedDealt = 1;
    st.timedSolved = 0;
    st.timedStreak = 0;
  }
  st.puzzle = newRoundPuzzle();
  renderModeBanner();
  resetBoard();
  renderBoard();
  renderSide();
  beginTimer();
}

/* 🔴 字典就绪前 enterMode() 已经把裸 key 写进 #modeBanner 了，
   这里补一次重画（alsoReady 默认 true 会同时覆盖 ready 与 change）。 */
onI18nChange(() => {
  renderModeBanner();
  renderSide();
  renderMatchChrome();
});

let roundNonce = 0;
function newRoundPuzzle(): Puzzle {
  roundNonce = (roundNonce + 1) | 0;
  if (st.mode === 'daily') return dailyPuzzle4x4(shanghaiDateKey());
  return generatePuzzle(mulberry32((Date.now() ^ (roundNonce * 0x9e3779b9)) >>> 0));
}

function resetBoard(keepClock = false): void {
  const p = st.puzzle!;
  st.grid = p.puzzle.slice();
  st.filledBy = new Array(16).fill(0);
  st.marks = Array.from({ length: 16 }, () => new Set<number>());
  st.sel = -1;
  st.mistakes = 0;
  st.notes = false;
  $('notesBtn')!.classList.remove('on');
  if (!keepClock) {
    st.elapsed = 0;
    st.startTs = Date.now();
  }
  st.running = true;
  conflictCache = findConflicts(st.grid);
  pickFirstText = i18nT('mg.sg_pick_first');
  $('result')!.textContent = pickFirstText;
}

/** P2-5：仅在 result 还空、还是裸 key、或仍显示「选格」初始文案时才重写 ——
 *  字典就绪晚于玩家操作 / 切语言时，不得把 hint 输出、落子提示冲回初始文案。 */
function renderMatchChrome(): void {
  const cur = $('result')!.textContent ?? '';
  if (cur && !/^(mg|ml)\./.test(cur) && cur !== pickFirstText) return;
  pickFirstText = i18nT('mg.sg_pick_first');
  $('result')!.textContent = pickFirstText;
}

/* ═══ 计时 ═══ */
function beginTimer(): void {
  if (st.timer) window.clearInterval(st.timer);
  st.timer = window.setInterval(tick, 100);
  tick();
}

function tick(): void {
  if (!st.running) return;
  st.elapsed = (Date.now() - st.startTs) / 1000;
  if (st.mode === 'timed') {
    const left = Math.max(0, TIMED_LIMIT - (Date.now() - st.timedStartTs) / 1000);
    $('stMain')!.innerHTML = `⏱ <b>${left.toFixed(1)}s</b> · ✅ ${st.timedSolved}`;
    const tms = $('tmSolved');
    if (tms) tms.textContent = String(st.timedSolved);
    const tmsk = $('tmStreak');
    if (tmsk) tmsk.textContent = String(st.timedStreak);
    if (left <= 0) endTimed();
  } else {
    $('stMain')!.innerHTML = `⏱ <b>${fmtClock(st.elapsed)}</b>`;
  }
}

/* ═══ 棋盘渲染 ═══ */
function cellClass(i: number): string {
  const cls = ['c4cell'];
  const v = st.grid[i];
  if (st.puzzle!.puzzle[i]) cls.push('given');
  else if (v) cls.push('entry');
  if (st.sel === i) cls.push('sel');
  if (conflictCache.has(i) || st.flash.has(i)) cls.push('conflict');
  if (!v && st.marks[i].size) cls.push('marks');
  if (st.sel >= 0 && st.grid[st.sel]) {
    if (i !== st.sel && (rowOf(i) === rowOf(st.sel) || colOf(i) === colOf(st.sel) || boxOf(i) === boxOf(st.sel))) cls.push('peer');
    if (i !== st.sel && v && v === st.grid[st.sel]) cls.push('same');
  }
  return cls.join(' ');
}

function renderBoard(): void {
  const el = $('s4board')!;
  if (!el.dataset.built) {
    let html = '';
    for (let r = 0; r < 4; r++) {
      html += `<div class="s4-row" role="row" aria-rowindex="${r + 1}">`;
      for (let c = 0; c < 4; c++) {
        const i = r * 4 + c;
        html += `<div class="c4cell" data-i="${i}" role="gridcell" tabindex="-1" aria-colindex="${c + 1}"></div>`;
      }
      html += `</div>`;
    }
    el.innerHTML = html;
    el.dataset.built = '1';
    el.addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).closest<HTMLElement>('[data-i]');
      if (t) selectCell(Number(t.dataset.i));
    });
    // 首次构建棋盘后注入 SVG 网格线覆盖层（2×2 宫粗线 + 细线），并监听尺寸/DPR 变化
    buildGridLines(el);
  }
  conflictCache = findConflicts(st.grid);
  el.querySelectorAll<HTMLElement>('.c4cell').forEach((c) => {
    const i = Number(c.dataset.i);
    const cls = cellClass(i);
    if (c.className !== cls) c.className = cls;
    let html: string;
    if (st.grid[i]) html = `<span>${st.grid[i]}</span>`;
    else if (st.marks[i].size) {
      let cells = '';
      for (let n = 1; n <= 4; n++) cells += `<i class="${st.marks[i].has(n) ? 'on' : ''}">${n}</i>`;
      html = `<div class="n4">${cells}</div>`;
    } else html = '';
    if (c.innerHTML !== html) c.innerHTML = html;
    // 读屏可用 —— 数值/空态同步到 aria-label（纯格式，不新增词典键）
    const aria = st.grid[i] ? `R${rowOf(i) + 1}C${colOf(i) + 1}=${st.grid[i]}` : `R${rowOf(i) + 1}C${colOf(i) + 1}`;
    if (c.getAttribute('aria-label') !== aria) c.setAttribute('aria-label', aria);
    if (c.tabIndex !== (i === st.sel ? 0 : -1)) c.tabIndex = i === st.sel ? 0 : -1;
  });
  updateSideStats();
}

/** 三级网格线的中间两级（细线 + 2×2 宫粗线），SVG crispEdges 按 1/dpr 折算物理像素；
 *  外框最粗一级由 .s4-board 的 CSS border 承担。ResizeObserver + matchMedia(resolution) 监听重建。 */
function buildGridLines(board: HTMLElement): void {
  const build = (): void => {
    const old = board.querySelector('.grid-lines');
    if (old) old.remove();
    const dpr = window.devicePixelRatio || 1;
    const W = board.clientWidth;
    if (!W) return;
    const cell = W / 4;
    const thin = 1 / dpr, thick = 2 / dpr;
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'grid-lines');
    svg.setAttribute('viewBox', `0 0 ${W} ${W}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('shape-rendering', 'crispEdges');
    svg.setAttribute('aria-hidden', 'true');
    const rect = (x: number, y: number, w: number, h: number, cls: string): void => {
      const r = document.createElementNS(NS, 'rect');
      r.setAttribute('x', String(x));
      r.setAttribute('y', String(y));
      r.setAttribute('width', String(w));
      r.setAttribute('height', String(h));
      r.setAttribute('class', cls); // 颜色由 CSS token 驱动（.l-cell / .l-box），主题切换免重建
      svg.appendChild(r);
    };
    for (let i = 1; i <= 3; i++) {
      // 2×2 宫线：i=2（第 2 格后）为粗线，其余为细线
      const box = i % 2 === 0;
      const w = box ? thick : thin;
      const cls = box ? 'l-box' : 'l-cell';
      rect(i * cell - w / 2, 0, w, W, cls);
      rect(0, i * cell - w / 2, W, w, cls);
    }
    board.appendChild(svg);
  };
  const schedule = (): void => { requestAnimationFrame(build); };
  schedule();
  window.addEventListener('resize', schedule);
  if ('ResizeObserver' in window) new ResizeObserver(schedule).observe(board);
  // DPR/缩放变化监听：resolution 媒体查询一次性监听链
  const watchDpr = (): void => {
    const mq = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    mq.addEventListener('change', () => { schedule(); watchDpr(); }, { once: true });
  };
  watchDpr();
}

/* ═══ 侧栏实时刷新 + 数字键盘剩余计数 ═══ */
function updateSideStats(): void {
  const filled = $('statFilled');
  if (filled) filled.textContent = `${st.grid.filter((v) => v).length}/16`;
  const lv = $('sideLives');
  if (lv) [...lv.children].forEach((el, idx) => (el as HTMLElement).classList.toggle('off', idx < st.mistakes));
  updatePad();
}

function updatePad(): void {
  const pad = $('s4pad');
  if (!pad) return;
  pad.querySelectorAll<HTMLButtonElement>('.pk[data-v]').forEach((b) => {
    const v = Number(b.dataset.v);
    const left = 4 - st.grid.filter((x) => x === v).length;
    const badge = b.querySelector('.pk-left');
    if (badge) badge.textContent = left > 0 ? String(left) : '';
    b.classList.toggle('done', left <= 0);
    // 置灰必须真禁用：此前只加 .done 样式，click handler 仍会 place() → 白扣一命
    b.disabled = left <= 0;
  });
}

function selectCell(i: number): void {
  if (!st.running) return;
  st.sel = i; // given 也允许选中做 peer/same 高亮
  renderBoard();
}

/* ═══ 填数 / 笔记 ═══ */
let padNudgeAt = 0;
function nudgePick(): void {
  const now = Date.now();
  if (now - padNudgeAt < 2000) return;
  padNudgeAt = now;
  toast(i18nT('mg.sg_pick_cell'));
}

/** 落子/错误的一次性动效（直接挂 class，下一次 renderBoard 自然移除） */
function flashCell(i: number, cls: string, ms: number): void {
  const el = $('s4board')!.querySelector<HTMLElement>(`.c4cell[data-i="${i}"]`);
  if (!el) return;
  el.classList.add(cls);
  window.setTimeout(() => el.classList.remove(cls), ms);
}

/* ─── Undo：经典数独的高频功能，撤销当前格上一步 ─── */
interface UndoEntry { i: number; grid: number; filledBy: number; marks: number[]; }

function pushUndo(i: number): void {
  st.undoStack.push({ i, grid: st.grid[i], filledBy: st.filledBy[i], marks: [...st.marks[i]] });
  if (st.undoStack.length > 200) st.undoStack.shift(); // 防御性上限
}

function undo(): void {
  if (!st.running) return;
  const e = st.undoStack.pop();
  if (!e) {
    toast(i18nT('mg.sg_nothing_undo'));
    return;
  }
  st.grid[e.i] = e.grid;
  st.filledBy[e.i] = e.filledBy;
  st.marks[e.i] = new Set(e.marks);
  renderBoard();
  checkWin();
}

function place(v: number): void {
  if (!st.running) return;
  if (st.sel < 0) {
    nudgePick();
    return;
  }
  const i = st.sel;
  if (st.puzzle!.puzzle[i]) return;
  // 笔记模式：切换候选标记
  if (st.notes) {
    if (st.grid[i]) return;
    pushUndo(i);
    const m = st.marks[i];
    if (m.has(v)) m.delete(v);
    else m.add(v);
    renderBoard();
    return;
  }
  // 普通模式：填入并即时校验对错（有解 → 与解比对）
  const correct = v === st.puzzle!.solution[i];
  if (!correct) {
    st.mistakes++;
    pushUndo(i);
    st.grid[i] = v;
    st.filledBy[i] = 1;
    st.flash.add(i);
    renderBoard();
    flashCell(i, 'shake', 400);
    if (st.mistakes >= MAX_MISTAKES) {
      window.setTimeout(() => endMistakes(), 500);
    }
    window.setTimeout(() => {
      if (st.grid[i] === v) {
        st.grid[i] = 0;
        st.filledBy[i] = 0;
      }
      st.flash.delete(i);
      renderBoard();
    }, 650);
    return;
  }
  // 正确
  pushUndo(i);
  st.grid[i] = v;
  st.filledBy[i] = 1;
  st.marks[i].clear();
  // 填对后自动跳到下一空格，连解提速
  let nx = -1;
  for (let k = 1; k <= 16; k++) {
    const j = (i + k) % 16;
    if (st.grid[j] || st.puzzle!.puzzle[j]) continue;
    nx = j;
    break;
  }
  st.sel = nx >= 0 ? nx : i;
  renderBoard();
  flashCell(i, 'pop', 320);
  checkWin();
}

function erase(): void {
  if (!st.running) return;
  if (st.sel < 0) {
    nudgePick();
    return;
  }
  const i = st.sel;
  if (st.puzzle!.puzzle[i]) return;
  if (st.notes && !st.grid[i]) {
    pushUndo(i);
    st.marks[i].clear();
    renderBoard();
    return;
  }
  pushUndo(i);
  st.grid[i] = 0;
  st.filledBy[i] = 0;
  renderBoard();
}

function toggleNotes(): void {
  st.notes = !st.notes;
  $('notesBtn')!.classList.toggle('on', st.notes);
}

/* ─── 自动候选：一键为所有空格填入铅笔标记（对齐 9×9 / 6×6） ─── */
function autoMarks(): void {
  if (!st.running || !st.puzzle) return;
  let n = 0;
  for (let i = 0; i < st.grid.length; i++) {
    if (st.grid[i] || st.puzzle.puzzle[i]) continue;
    pushUndo(i);
    st.marks[i] = new Set(candidatesOf(i));
    n++;
  }
  renderBoard();
  toast(n ? i18nT('mg.sd_toast_candidates', { n }) : i18nT('mg.sd_toast_committed'));
}

/* ═══ 胜负 ═══ */
function checkWin(): void {
  if (!st.puzzle) return;
  const complete = st.grid.every((v, i) => v === st.puzzle!.solution[i]);
  if (!complete) return;
  st.running = false;
  if (st.timer) window.clearInterval(st.timer);
  if (st.mode === 'timed') winTimed();
  else winSolo();
}

function winSolo(): void {
  const t = st.elapsed;
  let extra = '';
  const b = readJSON<Record<string, number>>(LS_BEST, {});
  const k = st.mode; // 'solo' | 'daily'
  if (!b[k] || t < b[k]) {
    b[k] = Math.round(t * 10) / 10;
    writeJSON(LS_BEST, b);
    extra = `<div class="s4-newbest">${escHtml(i18nT('mg.sd_newbest'))}</div>`;
  }
  if (st.mode === 'daily') {
    // 每日一次口径（对齐 6×6/9×9）：同日重复通关不重复上报 recordDaily，防跨游戏统计污染
    const dk = shanghaiDateKey();
    const d = readJSON<Record<string, number>>(LS_DAILY, {});
    if (!d[dk]) {
      d[dk] = Math.round(t * 10) / 10;
      writeJSON(LS_DAILY, d);
      recordDaily('sudoku-4x4', { durationSec: t });
      extra = `<div class="s4-newbest">${escHtml(i18nT('mg.sd_daily_logged'))}</div>`;
    } else {
      extra = `<div class="s4-newbest">${escHtml(i18nT('mg.sd_daily_already'))}</div>`;
    }
  }
  $('result')!.innerHTML = `${i18nT('mg.sd_solved_in_html', { time: escHtml(fmt(t)) })}${extra}`;
  showModal(
    `<div class="s4-verdict">${escHtml(i18nT('mg.sd_verdict_complete'))}</div>` +
      `<div class="s4-scores"><div class="me num">${fmt(t)}<small>${escHtml(i18nT('mg.sd_lbl_your_time'))}</small></div></div>` +
      extra +
      `<div class="s4-acts"><button class="btn primary" id="mAgain">${escHtml(i18nT('mg.shared_new_grid'))}</button>`
      + `<button class="btn ghost" id="mLobby">${escHtml(i18nT('mg.shared_lobby'))}</button></div>`,
    () => {
      $('mAgain')!.onclick = () => {
        hideModal();
        startRound();
      };
      $('mLobby')!.onclick = () => {
        hideModal();
        goLobby();
      };
    },
  );
}

function endMistakes(): void {
  if (!st.running) return;
  stopAll();
  $('stMain')!.innerHTML = i18nT('mg.sg_too_many_mistakes');
  showModal(
    `<div class="s4-verdict">${escHtml(i18nT('mg.sd_verdict_out_of_lives'))}</div>` +
      `<div class="s4-scores"><div class="op num">${MAX_MISTAKES}<small>${escHtml(i18nT('mg.sd_lbl_mistakes'))}</small></div></div>` +
      `<div class="s4-acts"><button class="btn primary" id="mAgain">${escHtml(i18nT('mg.sd_btn_try_again'))}</button>`
      + `<button class="btn ghost" id="mLobby">${escHtml(i18nT('mg.shared_lobby'))}</button></div>`,
    () => {
      $('mAgain')!.onclick = () => {
        hideModal();
        startRound();
      };
      $('mLobby')!.onclick = () => {
        hideModal();
        goLobby();
      };
    },
  );
}

/* ═══ Timed ═══ */
function winTimed(): void {
  st.timedSolved++;
  st.timedStreak++;
  window.setTimeout(() => {
    if (st.mode === 'timed' && (Date.now() - st.timedStartTs) / 1000 < TIMED_LIMIT && st.puzzle) {
      st.puzzle = newRoundPuzzle();
      st.timedDealt++;
      resetBoard(true);
      renderBoard();
      renderSide();
      beginTimer();
      $('result')!.innerHTML = escHtml(i18nT('mg.sd_timed_next_streak', { n: st.timedSolved, streak: st.timedStreak }));
    }
  }, 1500); // 留足时间看清完成盘面
  $('result')!.innerHTML = i18nT('mg.sd_timed_next_incoming_html', {
    n: st.timedSolved,
    time: escHtml(fmt(st.elapsed)),
  });
}

function endTimed(): void {
  stopAll();
  $('stMain')!.innerHTML = i18nT('mg.sg_timeout');
  const unsolved = Math.max(0, st.timedDealt - st.timedSolved);
  showModal(
    `<div class="s4-verdict">${escHtml(i18nT('mg.sd_verdict_timeup'))}</div>` +
      `<div class="s4-scores"><div class="me num">${st.timedSolved}<small>${escHtml(i18nT('mg.sd_lbl_solved'))}</small></div>` +
      `<div class="op num">${st.timedStreak}<small>${escHtml(i18nT('mg.sd_lbl_best_streak'))}</small></div>` +
      `<div class="op num">${unsolved}<small>${escHtml(i18nT('mg.sd_lbl_unsolved'))}</small></div></div>` +
      `<div class="s4-acts"><button class="btn primary" id="mAgain">${escHtml(i18nT('mg.sd_btn_run_again'))}</button>`
      + `<button class="btn ghost" id="mLobby">${escHtml(i18nT('mg.shared_lobby'))}</button></div>`,
    () => {
      $('mAgain')!.onclick = () => {
        hideModal();
        startRound();
      };
      $('mLobby')!.onclick = () => {
        hideModal();
        goLobby();
      };
    },
  );
}

/* ═══ 侧栏 ═══ */
function renderSide(): void {
  const el = $('side')!;
  const p = st.puzzle;
  const filled = st.grid.filter((v) => v).length;
  const holes = p ? p.holes.length : 0;
  let bestRow = '';
  if (st.mode !== 'timed') {
    const b = readJSON<Record<string, number>>(LS_BEST, {});
    const label = st.mode === 'daily' ? i18nT('mg.sd_panel_daily') : i18nT('mg.sd_lbl_solo_short');
    bestRow =
      `<div class="panel"><h3>${escHtml(i18nT('mg.sd_panel_best_time'))}</h3>` +
      `<div class="stat-row"><span>${escHtml(label)}</span><b>${b[st.mode] ? escHtml(fmt(b[st.mode])) : '—'}</b></div>` +
      '</div>';
  }
  el.innerHTML =
    `<div class="panel"><h3>${escHtml(i18nT('mg.sd_panel_grid_status'))}</h3>` +
    `<div class="stat-row"><span>${escHtml(i18nT('mg.sd_lbl_cells_filled'))}</span><b id="statFilled">${filled}/16</b></div>` +
    `<div class="stat-row"><span>${escHtml(i18nT('mg.sd_lbl_empty'))}</span><b>${holes}</b></div>` +
    `<div class="stat-row"><span>${escHtml(i18nT('mg.sd_lbl_mistakes'))}</span><span class="lives" id="sideLives"><i class="${st.mistakes < 1 ? '' : 'off'}"></i><i class="${st.mistakes < 2 ? '' : 'off'}"></i><i class="${st.mistakes < 3 ? '' : 'off'}"></i></span></div>` +
    `<div class="hint-step"><b>·</b><span>${escHtml(i18nT('mg.sd_hint_click4'))}</span></div></div>` +
    bestRow;
}

/* ═══ banner / modal / toast ═══ */
function banner(html: string): void {
  $('modeBanner')!.innerHTML = html;
}

function showModal(html: string, bind: () => void): void {
  $('modal')!.innerHTML = html;
  $('overlay')!.classList.add('show');
  bind();
}

function hideModal(): void {
  $('overlay')!.classList.remove('show');
}

/* ═══ 事件绑定 ═══ */
document.querySelectorAll<HTMLButtonElement>('#tabs .tab').forEach((t) => {
  t.addEventListener('click', () => enterMode(t.dataset.mode as Mode));
});

$('s4pad')!.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('button');
  if (!b) return;
  if (b.dataset.act === 'undo') undo();
  else if (b.dataset.act === 'erase') erase();
  else if (b.dataset.act === 'notes') toggleNotes();
  else if (b.dataset.v) place(Number(b.dataset.v));
});

$('backLobby')!.addEventListener('click', () => exitMatchToLobby(MATCH_GUARD_OPTS));
$('newBtn')!.addEventListener('click', () => startRound());
$('hintBtn')!.addEventListener('click', giveHint);
$('autoBtn')!.addEventListener('click', autoMarks);

/** 方向键在棋盘上移动选格（环绕） */
function moveSel(dr: number, dc: number): void {
  let r = st.sel >= 0 ? rowOf(st.sel) : 0;
  let c = st.sel >= 0 ? colOf(st.sel) : 0;
  r = (r + dr + 4) % 4;
  c = (c + dc + 4) % 4;
  st.sel = r * 4 + c;
  renderBoard();
}

window.addEventListener('keydown', (e) => {
  if (st.view !== 'play') return;
  if (e.key >= '1' && e.key <= '4') place(Number(e.key));
  else if (e.key === 'Backspace' || e.key === 'Delete') erase();
  else if (e.key === 'n' || e.key === 'N') toggleNotes();
  else if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault(); // 阻止页面滚动
    moveSel(
      e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0,
      e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0,
    );
  } else if (e.key === 'Escape') {
    if ($('overlay')!.classList.contains('show')) hideModal();
    else goLobby();
  }
});

/* ═══ Hint（naked-single 逻辑提示）═══ */
/** 当前盘面下 i 格的候选数字（错误格 650ms 内自清，所以一般 ≥1） */
function candidatesOf(i: number): number[] {
  const used = new Set<number>();
  for (let j = 0; j < 16; j++) {
    if (j === i || !st.grid[j]) continue;
    if (rowOf(j) === rowOf(i) || colOf(j) === colOf(i) || boxOf(j) === boxOf(i)) used.add(st.grid[j]);
  }
  return [1, 2, 3, 4].filter((v) => !used.has(v));
}

/** 解释「为什么必须是 n」：n 是该行/列/宫唯一缺席的数字 */
function nakedReason(i: number, n: number): string {
  const unitVals = (pred: (j: number) => boolean): Set<number> =>
    new Set(
      [...Array(16).keys()].filter((j) => j !== i && pred(j) && st.grid[j]).map((j) => st.grid[j]),
    );
  const onlyMissing = (s: Set<number>): boolean => {
    for (let v = 1; v <= 4; v++) {
      if (v === n) { if (s.has(v)) return false; }
      else if (!s.has(v)) return false;
    }
    return true;
  };
  if (onlyMissing(unitVals((j) => rowOf(j) === rowOf(i)))) return i18nT('mg.sd_reason_row', { n: rowOf(i) + 1 });
  if (onlyMissing(unitVals((j) => colOf(j) === colOf(i)))) return i18nT('mg.sd_reason_col', { n: colOf(i) + 1 });
  if (onlyMissing(unitVals((j) => boxOf(j) === boxOf(i)))) return i18nT('mg.sd_reason_box2');
  return i18nT('mg.sd_reason_nearby');
}

function giveHint(): void {
  if (!st.running || !st.puzzle) return;
  const empties = [...Array(16).keys()].filter((i) => !st.grid[i] && !st.puzzle!.puzzle[i]);
  if (!empties.length) return;
  // 1) 先找 naked single（唯一候选格）——最像「逻辑推理」的提示
  let best = -1;
  let cands: number[] = [];
  for (const i of empties) {
    const c = candidatesOf(i);
    if (c.length === 1) {
      best = i;
      cands = c;
      break;
    }
  }
  // 2) 退而求其次：候选最少的格（揭示可能性而非答案）
  if (best < 0) {
    let min = 10;
    for (const i of empties) {
      const c = candidatesOf(i);
      if (c.length && c.length < min) {
        min = c.length;
        best = i;
        cands = c;
      }
    }
  }
  if (best < 0 || !cands.length) return;
  // 兜底修正：候选与唯一解不符（玩家错格污染候选，极少见）时，改找一个
  // 「单候选且等于解」的真格；找不到就退化为「单候选 = 解」缺失的格。
  // 目的：提示永不指向错误数字（旧实现直接取 cands[0] 落盘，可能填错且不计 mistakes）。
  if (cands[0] !== st.puzzle!.solution[best]) {
    const honest = empties.find((i) => {
      const c = candidatesOf(i);
      return c.length === 1 && c[0] === st.puzzle!.solution[i];
    });
    if (honest !== undefined) {
      best = honest;
      cands = [st.puzzle!.solution[best]];
    } else {
      return; // 无可靠提示 → 宁可不提示，也不给可能错误的数字
    }
  }
  // 只提示、不落子（与 6×6 / 9×9 语义一致）：4×4 此前直接写盘等于代打。
  st.sel = best;
  renderBoard();
  flashCell(best, 'pulse', 900);
  // 提示文案走字典 toast（与 6×6 / 9×9 同款键），不得裸英文 innerHTML
  const n = cands[0];
  if (cands.length === 1) {
    toast(i18nT('mg.sd_hint_must_be', {
      row: rowOf(best) + 1,
      col: colOf(best) + 1,
      value: n,
      reason: nakedReason(best, n),
    }));
  } else {
    toast(i18nT('mg.sd_hint_only_fit', {
      row: rowOf(best) + 1,
      col: colOf(best) + 1,
      cands: cands.join(' / '),
    }));
  }
}

/* ═══ boot：深链 ?mode= ═══ */
const isMode = (x: string): x is Mode => x === 'solo' || x === 'timed' || x === 'daily';
const qs = new URLSearchParams(location.search);
const modeFromUrl = qs.get('mode') || '';

// 好友对战 / 随机匹配 → 走通用竞赛外壳（CF DO 路径，worker 端出题）
if (modeFromUrl === 'battle' || modeFromUrl === 'random' || (new URLSearchParams(location.search).get('room') || '').trim()) {
  mountCompetition({
    adapter: createSudokuAdapter({ gameType: 'sudoku-4x4', label: 'Sudoku 4×4', size: 4, rounds: 3, timeLimit: 240 }),
    tabsEl: document.querySelector('#tabs') as HTMLElement | null,
    tabLabelKey: 'mg.shared_tab_competition',
    hideOnOpen: ['#playView'],
  });
} else if (isMode(modeFromUrl)) {
  enterMode(modeFromUrl);
} else {
  location.replace(LOBBY_URL);
}

renderSide();

/* 昼夜主题：应用已保存/系统偏好 + 绑定侧栏 .sb-theme（壳层翻转，对局区保持深色） */
initTheme();
initArenaMatchHud({ game: 's4', leaveCardId: 's4-leavecard', soundBtnId: 's4-sound', titleKey: 'math_home.g_s4', lobbyUrl: '/games/sudoku-4x4/lobby/' });
