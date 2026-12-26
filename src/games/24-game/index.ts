import { initTheme } from '../../theme';
/**
 * 24 点游戏 · UI 编排
 * 保留原实现全部行为（练习 / 每日挑战 5题·60s / 多人竞赛 99 人 / 分享），
 * 仅重组为模块化结构：engine（纯函数） + competition（联机） + share（分享） + 本文件（DOM 与状态机）。
 */

import '@tri-sites/design-system/styles';
import '../../styles/game-shell.css';
// 24-game 公式区需要严格等宽对齐（formula / race-row / db-clock 等），保留 JetBrains Mono
import '@tri-sites/design-system/styles/mono';
import '../24-game/styles.css';
import { markDailyDone, markGamePlayed } from '../cross-game';
import './arena.css';
import './social.css';
import { initArenaMatchHud } from '../_shared/arena-match-hud';
import { initI18n, mountHeader, toast } from '@tri-sites/design-system';
import {
  countSolutions,
  dailyKeyStr,
  generate24Puzzle,
  hashString,
  isCompleteExpr,
  normalize24,
  safeEval,
  SeededRandom,
  shanghaiDateKey,
  solve,
  type Difficulty,
} from './engine';
import { Competition, isProdEnv, type RaceEntry, type EloEntry, type ChatMsg } from './competition';
import { initShareBindings, openShareOverlay, renderQR } from './share';
import { normalizeRoomCode, isValidRoomCode } from '../_shared/room-code';
import { i18nT, escHtml, onI18nChange } from '../_shared/i18n-t';
import { playSfx, sfxOn, setSfx, unlockSfx } from '../../shared/sfx';
import { labelSoundButton } from '../_shared/match-sound';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;

initI18n();
mountHeader(($('header') as HTMLElement | null) ?? document.createElement('div'), {
  brandName: 'NumeriDuel',
  brandSub: '24 · Card Table',
  brandSubKey: 'mg.brand_sub_24',
  mark: '24',
  nav: [
    { labelKey: 'nav.home', href: '/' },
    { labelKey: 'nav.games', href: '/games/24-game/' },
    ],
});

/* ===================== 状态 ===================== */
const SUITS = ['♠', '♥', '♦', '♣'];
// 🔴 修复 (2026-10-28 审计 P2)：牌面 1–13 原样显示成数字，10–13 应为 A/J/Q/K（K=13）。
// 仅作用于牌面与读屏 aria-label；公式区仍展示真实数字参与运算，不受影响。
const cardLabel = (v: number): string =>
  v === 1 ? 'A' : v === 11 ? 'J' : v === 12 ? 'Q' : v === 13 ? 'K' : String(v);
let difficulty: Difficulty = (localStorage.getItem('24_diff') as Difficulty) || 'standard';
let numbers: number[] = [];
let formula = '';
let historyStack: string[] = [];
// 🔴 修复 (2026-10-28 审计 P3)：撤销栈原无上限，极端交互可无限增长占用内存。
// 单点最长 37 tokens，理论栈长不限；cap 64 足够覆盖任何真实操作序列。
const MAX_HISTORY = 64;
const usedCardIndices = new Set<number>();
let timer = 0;
let interval: number | null = null;
let scores = { solved: 0, skipped: 0 };
let combo = 0;
let mode = 'practice';
let dailySeedVal = 0;

const cardsEl = $('cards')!;
const formulaEl = $('formula')!;
const resultEl = $('result')!;
const sideEl = $('side')!;

/* ===================== 本地统计 ===================== */
function loadScores(): void {
  try {
    scores = JSON.parse(localStorage.getItem('twentyfour_scores') || '{"solved":0,"skipped":0}');
  } catch {
    scores = { solved: 0, skipped: 0 };
  }
}
const saveScores = () => {
  try { localStorage.setItem('twentyfour_scores', JSON.stringify(scores)); } catch {}
};
const loadCombo = () => (combo = parseInt(localStorage.getItem('twentyfour_combo') || '0', 10) || 0);
const saveCombo = () => {
  try { localStorage.setItem('twentyfour_combo', String(combo)); } catch {}
};
function refreshTop(): void {
  const s = $('stSolved');
  const c = $('stCombo');
  if (s) s.textContent = String(scores.solved);
  if (c) c.textContent = String(combo);
}

/* ===================== 发牌与渲染 ===================== */
function deal(override?: number[]): void {
  numbers = override ? override.slice() : generate24Puzzle(undefined, difficulty);
  formula = '';
historyStack = [];
usedCardIndices.clear();
lastClickIndex = -1;
if (lastClickTimeout != null) {
  window.clearTimeout(lastClickTimeout);
  lastClickTimeout = null;
}
dealingAnim = true;
timer = 0;
  // 新发牌 = 清掉「答案已揭晓」锁
  document.body.classList.remove('answer-revealed');
  if (interval) window.clearInterval(interval);
  interval = window.setInterval(() => {
    if (comp.active) return;
    timer++;
    if (mode === 'practice') paintPracticeTimer();
  }, 1000);
  render();
  resultEl.className = 'result';
  resultEl.textContent = i18nT('mg.g24_pick_first');
  // 进对局：进入沉浸态（gomoku 第 1 轮范式 · 2026-10-03）
  enterMatchMode();
}

/* ===================== 退出守卫（gomoku 第 4/6 轮范式 · 2026-10-03 接入）=====================
 * 手机侧滑 / 浏览器返回键拦截 → 弹 #g24-leavecard 二次确认
 * · 进对局 deal() 末尾调 armBackGuard()：pushState 压占位条目
 * · popstate 触发 → 立刻 pushState 把条目补回去（URL 不变、页面不退）→ 显示 leaveCard
 * · 玩家点 "Keep playing" → 仅关框
 * · 玩家点 "Leave" 或确认离开 → exitMatchToLobby() 回大厅页 + 消费占位条目
 * 注：状态 + 函数必须在 init() 闭包**外**声明（deal()/compLeave() 也在闭包外），
 *     addEventListener 监听器在 module 顶层执行（Vite module script 默认 defer）。
 */
const leaveCard = $<HTMLDivElement>('g24-leavecard');
let backGuard = false;        // 是否已武装（占位条目在栈里）
let backLeaving = false;      // 玩家已确认离开 → 放行这一次 popstate
let pendingLobbyNav = false;

/* ===================== 进对局统一入口（gomoku 第 1 轮范式 · 2026-10-03）=====================
 * 之前只在 deal() 末尾加 body.in-match，导致 daily/timed/battle 模式走另一条路径时
 * 沉浸态没被加上（如 Daily Challenge 走 startDaily() → 玩家点"开始挑战"才进对局）。
 * 现在抽 helper：所有"开始对局"的入口（deal / startDailyTimer / battle 进对局）
 * 都调 enterMatchMode()，统一触发 body.in-match + 退出守卫 + 开局音。
 */
function enterMatchMode(): void {
  document.body.classList.add('in-match');
  armBackGuard();
  playSfx('start');
}

function armBackGuard(): void {
  // 仅在"对局中"武装：lobby / mode=以外不拦
  if (!document.body.classList.contains('in-match')) return;
  try {
    history.pushState({ g24Match: 1 }, '');
    backGuard = true;
  } catch (e) { /* history 不可用则放弃拦截 */ }
}

window.addEventListener('popstate', () => {
  if (backLeaving) {
    // 已确认离开：消费占位条目，URL 回到对局页本身
    backLeaving = false;
    backGuard = false;
    return;
  }
  if (!backGuard) return;     // 没武装过（不在对局中）→ 不拦
  if (!document.body.classList.contains('in-match')) {
    // 对局已结束 → 不拦
    backGuard = false;
    return;
  }
  // 用户侧滑 / 返回 → 立刻 pushState 补回条目（URL 不变、页面不退）+ 弹 leaveCard
  try { history.pushState({ g24Match: 1 }, ''); } catch (e) { /* noop */ }
  if (leaveCard) leaveCard.hidden = false;
});

function exitMatchToLobby(): void {
  if (leaveCard) leaveCard.hidden = true;
  backGuard = false;
  document.body.classList.remove('in-match');
  // 回大厅页（gomoku 第 6 轮范式：占位条目经 popstate 放行后 replace 掉对局页历史）
  backLeaving = true;
  pendingLobbyNav = true;
  // 兜底：若 back() 没有触发 popstate，600ms 后直接走
  window.setTimeout(() => {
    if (pendingLobbyNav) {
      pendingLobbyNav = false;
      backLeaving = false;
      window.location.replace('/games/24-game/lobby/');
    }
  }, 600);
  try { history.back(); } catch (e) {
    pendingLobbyNav = false;
    backLeaving = false;
    window.location.replace('/games/24-game/lobby/');
  }
}

// leaveCard 三键绑定
$('g24-leave-close')?.addEventListener('click', () => { if (leaveCard) leaveCard.hidden = true; });
$('g24-leave-stay')?.addEventListener('click', () => { if (leaveCard) leaveCard.hidden = true; });
$('g24-leave-yes')?.addEventListener('click', exitMatchToLobby);

/* ===================== 音效键（gomoku 第 2/7 轮范式 · 2026-10-03 接入）===================== */
const soundBtn = $<HTMLButtonElement>('g24-sound');
if (soundBtn) {
  soundBtn.setAttribute('aria-pressed', String(sfxOn()));
  labelSoundButton(soundBtn, sfxOn());
  onI18nChange(() => labelSoundButton(soundBtn, sfxOn()));
  soundBtn.addEventListener('click', () => {
    const next = !sfxOn();
    setSfx(next);
    soundBtn.setAttribute('aria-pressed', String(next));
    labelSoundButton(soundBtn, next);
    // 手动开声时立刻解锁（iOS Safari 必须在手势里 resume）
    if (next) {
      unlockSfx();
      playSfx('place');
    }
  });
}

/* ===================== 音频保活（gomoku 第 7 轮范式 · 2026-10-03）===================== */
// iOS / 鸿蒙浏览器要求 AudioContext 在真实手势里 resume 多次（中断后会重新挂起），
// 常驻监听 pointerdown + touchstart + mousedown + visibilitychange；解锁幂等。
const keepAudioAlive = (): void => unlockSfx();
document.addEventListener('pointerdown', keepAudioAlive, { passive: true });
document.addEventListener('touchstart', keepAudioAlive, { passive: true });
document.addEventListener('mousedown', keepAudioAlive, { passive: true });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) keepAudioAlive();
});

const prettyFormula = (f: string) => f.replace(/\*/g, ' × ').replace(/\//g, ' ÷ ').replace(/-/g, ' − ');

/** 只在真正发牌那一刻播 dealIn 动画；此后每次点击重渲染不再复播
    —— 否则每次点击都会让整排牌重播发牌动画，看起来就是"点一下闪一下" */
let dealingAnim = false;
/** 最后点击的牌（用于 .selected 高亮，纯视觉反馈） */
let lastClickIndex = -1;
let lastClickTimeout: number | null = null;

function render(): void {
  const dealing = dealingAnim;
  dealingAnim = false;
  cardsEl.innerHTML = numbers
    .map((n, i) => {
      const used = usedCardIndices.has(i);
      const red = i === 1 || i === 3;
      const dealCls = dealing && !used ? 'dealing' : '';
      const selCls = !used && i === lastClickIndex ? 'selected' : '';
      const delay = dealing ? ` style="animation-delay:${i * 70}ms"` : '';
      return (
        `<div class="card ${used ? 'used' : ''} ${red ? 'red' : ''} ${dealCls} ${selCls}" data-i="${i}"` +
        ` role="button" tabindex="0" aria-label="${i18nT('mg.g24_card_aria', { n: cardLabel(n) })}"${delay}>` +
        `<div class="suit">${SUITS[i]}</div>` +
        `<div class="num">${cardLabel(n)}</div>` +
        `<div class="suit br">${SUITS[i]}</div></div>`
      );
    })
    .join('');

  // Practice 模式：刷新本局用时显示
  if (mode === 'practice') updatePracticeTimer();

  if (formula) {
    formulaEl.innerHTML = prettyFormula(formula)
      .split('')
      .map((c) => {
        if ('+-*/'.includes(c)) {
          const sym = ({ '+': '+', '-': '−', '*': '×', '/': '÷' } as Record<string, string>)[c];
          return `<span class="op">${sym}</span>`;
        }
        return `<span class="tok">${c}</span>`;
      })
      .join('');
  } else {
    formulaEl.classList.remove('success');
    formulaEl.innerHTML = `<span class="ph">${i18nT('mg.g24_formula_ph')}</span>`;
  }

  document.querySelectorAll('#diffPick button').forEach((b) => {
    b.classList.toggle('active', (b as HTMLElement).dataset.d === difficulty);
  });
}

function computeUsedIndices(): void {
  usedCardIndices.clear();
  const runs = (formula.match(/[0-9]+/g) || []).map(Number);
  const need: Record<number, number> = {};
  for (const n of runs) {
    if (isNaN(n)) continue;
    need[n] = (need[n] || 0) + 1;
  }
  for (let i = 0; i < numbers.length; i++) {
    const n = numbers[i];
    if ((need[n] || 0) > 0) {
      usedCardIndices.add(i);
      need[n]--;
    }
  }
}

function append(text: string): void {
  historyStack.push(formula);
  if (historyStack.length > MAX_HISTORY) historyStack.shift();
  formula += text;
  computeUsedIndices();
  render();
  checkAnswer();
  // 落子音（gomoku 第 2 轮范式 · 2026-10-03）— 数字 / 运算符 / 括号唯一出口
  playSfx('place');
}

const endsWithDigit = (s: string) => /\d$/.test(s);
const endsWithOp = (s: string) => /[+\-*/]$/.test(s);

/** 点数字：算式以数字或「)」结尾时自动补一个「+」再入数
    —— 连点数字即自动相加，不用先按运算符（旧版便捷行为，恢复） */
function appendNumber(n: string): void {
  if (endsWithDigit(formula) || formula.endsWith(')')) {
    append('+' + n);
    return;
  }
  append(n);
}

/** 点运算符：开头或「(」后无效（忽略）；连点运算符 = 替换上一个；其余正常追加 */
function appendOp(op: string): void {
  if (!formula || formula.endsWith('(')) return;
  if (endsWithOp(formula)) {
    historyStack.push(formula);
    if (historyStack.length > MAX_HISTORY) historyStack.shift();
    formula = formula.slice(0, -1) + op;
    computeUsedIndices();
    render();
    checkAnswer();
    return;
  }
  append(op);
}

/** 点「(」：紧跟数字或「)」时自动补「×」（数学上相邻即乘，如 3×(4+5) 只需点 3 再点 ( ） */
function appendOpenParen(): void {
  if (endsWithDigit(formula) || formula.endsWith(')')) {
    append('*(');
    return;
  }
  append('(');
}

/** 点「)」：存在未闭合括号且前一个字符是数字或「)」时才闭合，否则忽略（杜绝空括号/乱闭合） */
function appendCloseParen(): void {
  const opens = (formula.match(/\(/g) || []).length;
  const closes = (formula.match(/\)/g) || []).length;
  if (opens <= closes) return;
  if (endsWithDigit(formula) || formula.endsWith(')')) append(')');
}
function undo(): void {
  if (!historyStack.length) return;
  formula = historyStack.pop()!;
  computeUsedIndices();
  render();
  checkAnswer();
}
function clearFormula(): void {
  formula = '';
  historyStack = [];
  computeUsedIndices();
  render();
  resultEl.className = 'result';
  resultEl.textContent = i18nT('mg.g24_pick_first');
}

const trim = (r: number) => (Math.round(r * 100) / 100).toString();

function checkAnswer(): void {
  if (!formula) return;
  const f = normalize24(formula);

  const fVals = (f.match(/[0-9]+/g) || []).map(Number);
  for (const v of fVals) {
    if (numbers.indexOf(v) === -1) {
      resultEl.className = 'result';
      resultEl.textContent = i18nT('mg.g24_invalid_card', { value: v });
      return;
    }
  }
  if (!isCompleteExpr(f)) return; // 还没写完：保持安静，不打断输入节奏
  const uniq = [...new Set(numbers)];
  const cnt: Record<number, number> = {};
  for (const v of fVals) cnt[v] = (cnt[v] || 0) + 1;
  for (const n of uniq) {
    if ((cnt[n] || 0) !== numbers.filter((x) => x === n).length) {
      resultEl.className = 'result';
      resultEl.textContent = i18nT('mg.g24_each_once');
      return;
    }
  }
  try {
    const r = safeEval(f);
    if (Math.abs(r - 24) < 0.0001) onWin();
    else {
      resultEl.className = 'result';
      resultEl.textContent = `= ${trim(r)} — ${i18nT('mg.g24_away_from', { delta: trim(24 - r) })}`;
    }
  } catch {
    resultEl.className = 'result';
    resultEl.textContent = i18nT('mg.g24_incomplete');
  }
}

function onWin(): void {
  resultEl.className = 'result ok';
  resultEl.textContent = i18nT('mg.g24_solved');
  formulaEl.classList.add('success');
  scores.solved++;
  saveScores();
  combo++;
  saveCombo();
  refreshTop();
  if (interval) {
    window.clearInterval(interval);
    interval = null;
  }
  const sols = countSolutions(numbers);
  if (comp.active) {
    // 记录本轮真实用时（DEMO 排名用；真实环境由服务端计时为准）
    comp.myTime = Math.max(0, (Date.now() - raceStartTs) / 1000);
    comp.submit(true, formula);
    return;
  }
  if (daily.active) {
    void dailySolve();
    return;
  }
  if (timed.active) {
    timedSolve();
    return;
  }
  window.setTimeout(() => showResult({ win: true, sols }), 600);
}

function showResult(o: { win: boolean; sols?: number; answer?: string | null }): void {
  const m = $('modal');
  if (!m) return;
  let html = '<h2 class="win-c">🎉 Solved!</h2>';
  if (o.sols != null) html += `<p class="sub">${o.sols} solution${o.sols === 1 ? '' : 's'} for this puzzle</p>`;
  if (o.answer) {
    let p = o.answer;
    if (p.startsWith('(') && p.endsWith(')')) p = p.slice(1, -1);
    html += `<div class="sol">${p.replace(/\*/g, '×').replace(/\//g, '÷').replace(/-/g, '−')} = 24</div>`;
  }
  html += '<div class="row"><button class="btn primary" id="mNext">🂠 New Deal</button></div>';
  $('overlay')?.classList.add('show');
  m.innerHTML = html;
  $('mNext')!.onclick = () => {
    $('overlay')?.classList.remove('show');
    deal();
  };
}

function giveHint(): void {
  const ans = solve(numbers.map((n) => ({ value: n, expr: String(n) })));
  if (!ans) {
    toast(i18nT('mg.gs_no_hint'));
    return;
  }
  // 去掉最外层括号，再按从左到右优先级拆出"算一步即可"的最小子表达式
  // 例: "(1 + 3) × (12 - 6)" → 先看 "1 + 3 = 4"，再算 "4 × 6 = 24"
  const e = ans[1].replace(/^\(|\)$/g, '');
  // 匹配形如 "-?d+ ×/÷/+/− -?d+" 的最小二元组（× ÷ 优先于 + −，按出现顺序抓最早的非 + - 项）
  const bin = e.match(/-?\d+\s*[×÷÷\*\/]\s*-?\d+/);
  const step = bin ? bin[0] : e;
  // 算这一步的近似结果（仅做"该多大"提示；具体数字精度由玩家自行核算）
  let approx = '';
  try {
    const v = safeEval(step.replace(/[×]/g, '*').replace(/[÷]/g, '/').replace(/[−]/g, '-'));
    approx = ` → ~${Math.round(v)}`;
  } catch { /* 拆不出来也不强算 */ }
  const kindKey = difficulty === 'hard' ? 'mg.g24_hint_from' : 'mg.g24_hint_try';
  toast(`${i18nT(kindKey)} ${step.replace(/\*/g, '×').replace(/\//g, '÷').replace(/-/g, '−')}${approx}`);
}

function showAnswer(): void {
  const ans = solve(numbers.map((n) => ({ value: n, expr: String(n) })));
  if (!ans) {
    toast(i18nT('mg.gs_no_solution'));
    return;
  }
  let p = ans[1];
  if (p.startsWith('(') && p.endsWith(')')) p = p.slice(1, -1);
  showResult({ win: true, answer: ans[1] });
  resultEl.className = 'result ok';
  const _ans = p.replace(/\*/g, '×').replace(/\//g, '÷').replace(/-/g, '−');
  resultEl.textContent = i18nT('mg.g24_answer', { formula: _ans });
  // 答案揭晓后锁定输入：清空式子与已用牌状态，并拒绝后续 append，防止"接着上一题往下算"
  // —— 同时把已用牌保留为视觉提示，玩家可点 New Deal 重新发牌
  formula = '';
historyStack = [];
usedCardIndices.clear();
lastClickIndex = -1;
if (lastClickTimeout != null) {
  window.clearTimeout(lastClickTimeout);
  lastClickTimeout = null;
}
document.body.classList.add('answer-revealed');
render();
}

/* ===================== 每日挑战（服务端权威：/api/daily24/* · 全球同题 5 题 · 每题 60s · 连续制）
   线上契约（照 worker 实现，勿臆造）：
   · GET  /api/account/me             无 cookie 时自动建号并下发签名 cookie（HttpOnly; Secure）
   · GET  /api/daily24/puzzle?d=      → {date, puzzles:[[4 张牌]×5], times:[秒|null ×5], serverTime, windowSec}
                                       ★ 拉题即开 Q1 计时 → 必须等玩家点「开始」才拉题，否则白耗时间
   · POST /api/daily24/answer         {d,q,formula} → {ok,correct,elapsed,done,total,rank,times}
                                       超时不报错：{correct:false,timeout:true,elapsed:60} 且服务端推进下一题
   · GET  /api/daily24/leaderboard?d= → {date,count,top:[{rank,nickname,avatar,total,times}],me:{...}}
   接不上时（离线，或本地 http 下 Secure cookie 被浏览器拒收）→ 自动降级为本地确定性出题，不上全球榜。 */
const DAILY_N = 5; // 与服务端 dailyHands() 固定 5 题一致
const DAILY_WINDOW = 60; // 与服务端 D24_WINDOW_SEC 一致
// 必须与服务端 dailyHands 的分层计划对齐（T1,T1,T2,T2,T3）——标签要反映真实分层，否则误导玩家
const DAILY_DIFFS: Difficulty[] = ['easy', 'easy', 'standard', 'standard', 'hard'];
const diffForIndex = (i: number): Difficulty => DAILY_DIFFS[i % DAILY_DIFFS.length];
// 🔴 难度名一律走字典。英文直写会在切到 de/es/fr 时被 diff-chip、每日挑战副标题
//    这些 innerHTML 拼接处漏出去（HTML 按钮有 data-i18n，但 JS 拼的不受管）。
const DIFF_KEY: Record<string, string> = {
  easy: 'difficulty.easy',
  standard: 'difficulty.standard',
  medium: 'difficulty.medium',
  hard: 'difficulty.hard',
};
const diffLabel = (d: Difficulty): string => i18nT(DIFF_KEY[d] || `difficulty.${d}`);
// 上海时间(UTC+8)的 YYYYMMDD：确保全球玩家"同一天"一致，不依赖浏览器本地时区
function seedFromDateKey(dk: string): number {
  const y = parseInt(dk.slice(0, 4), 10);
  const m = parseInt(dk.slice(4, 6), 10);
  const d = parseInt(dk.slice(6, 8), 10);
  return (y * 10000 + m * 100 + d) * 1000 + (hashString('24-game') % 1000);
}
const daily = {
  active: false,
  started: false,
  canSubmit: false, // true = 已接入服务端，本局可上全球榜
  total: DAILY_N,
  idx: 0,
  limit: DAILY_WINDOW,
  timeLeft: DAILY_WINDOW,
  solved: 0,
  times: [] as (number | null)[],
  puzzles: [] as { idx: number; diff: Difficulty; cards: number[] }[],
  submits: [] as ({ solved: boolean; solution: string | null; time: number } | null)[],
  curDiff: 'standard' as Difficulty,
  key: '',
  dateKey: '',
  session: '',
  startTs: 0,
  qStartTs: 0, // 本题开始时刻（对齐服务端 qStartAt；连续制 = 上一题提交那一刻起跳）
  _iv: null as number | null,
};

const genSession = () => Math.random().toString(36).slice(2, 10);
const fmtClock = (s: number) => {
  s = Math.max(0, Math.round(s));
  const m = Math.floor(s / 60);
  const ss = s % 60;
  return m + ':' + (ss < 10 ? '0' : '') + ss;
};

/** Practice 模式：本局用时 mm:ss（与 timed/daily 共用 fmtClock，便于在窄屏一致） */
function paintPracticeTimer(): void {
  const el = document.getElementById('practiceTimer');
  if (!el) return;
  el.textContent = '⏱ ' + fmtClock(timer);
}
function updatePracticeTimer(): void {
  if (mode === 'practice') paintPracticeTimer();
}

const dailyCompletedToday = () => {
  try {
    // 与 cross-game 的 todayKey() 同口径（上海日 YYYYMMDD）：避免「本地日」与
    // 「上海日」在跨午夜/跨时区时让 lobby 徽标与 /daily/ 中心环各说各话
    return JSON.parse(localStorage.getItem('twentyfour_daily') || '{}')[shanghaiDateKey()] === true;
  } catch {
    return false;
  }
};
function dailyComplete(): void {
  const o: Record<string, boolean> = {};
  try {
    Object.assign(o, JSON.parse(localStorage.getItem('twentyfour_daily') || '{}'));
  } catch {
    /* ignore */
  }
  o[shanghaiDateKey()] = true;
  try { localStorage.setItem('twentyfour_daily', JSON.stringify(o)); } catch {}
}

function startDaily(): void {
  daily.active = true;
  mode = 'daily';
  daily.total = DAILY_N;
  daily.limit = DAILY_WINDOW;
  daily.idx = 0;
  daily.solved = 0;
  daily.times = [];
  daily.submits = [];
  daily.puzzles = [];
  daily.session = genSession();
  daily.key = dailyKeyStr();
  daily.dateKey = shanghaiDateKey();
  dailySeedVal = seedFromDateKey(daily.dateKey);
  daily.started = false;
  daily.canSubmit = false;
  daily.qStartTs = 0;

  $('diffPick')!.style.display = 'none';
  $('hintBtn')!.style.display = 'none';
  $('answerBtn')!.style.display = '';
  $('enterBtn')!.classList.add('hidden');
  $('newBtn')!.classList.add('hidden');

  // 🔴 修复 (2026-10-09)：开局前不是对局，必须退出沉浸态。
  // 页面加载即 Practice 发牌（in-match 常驻），此时切到 Daily 标签，styles.css 的
  // 移动端沉浸规则 `body.arena.in-match #modeBanner { display:none !important }`
  // 会把渲染在 #modeBanner 里的「Start Challenge」按钮藏掉 → 玩家永远无法开始。
  // 计时本来就等到点「开始」（beginDaily → startDailyTimer → enterMatchMode）才进沉浸态。
  document.body.classList.remove('in-match');
  backGuard = false;

  // 这里刻意不拉题：线上是「拉题即开 Q1 计时」，拉题必须推迟到玩家点「开始挑战」那一刻
  renderDailyPreStart();
  renderSide();
}

/* ─── 匿名身份 ───
   线上 /api/daily24/* 需要 md_uuid cookie；该端点在没有 cookie 时会自动建号并下发签名 cookie，
   所以前端只需在首次需要时调一次。本地 http 下 cookie 带 Secure 会被浏览器拒收 → 返回 false（走降级）。 */
let identityReady = false;
async function ensureIdentity(): Promise<boolean> {
  if (identityReady) return true;
  try {
    const res = await fetch('/api/account/me', { credentials: 'include' });
    if (res.ok) {
      identityReady = true;
      return true;
    }
  } catch {
    /* 离线 */
  }
  return false;
}

/** 取今日 5 题（全球同题）。成功 → canSubmit=true（可上全球榜）；失败 → 返回 false 由调用方降级。 */
async function loadDailyPuzzles(): Promise<boolean> {
  try {
    if (!(await ensureIdentity())) return false;
    const res = await fetch(`/api/daily24/puzzle?d=${daily.dateKey}`, { credentials: 'include' });
    if (!res.ok) return false;
    const data = await res.json();
    const raw: unknown = data.puzzles;
    if (!Array.isArray(raw) || raw.length !== DAILY_N) return false;
    const mapped = raw.map((cards: unknown, i: number) => ({
      idx: i,
      diff: DAILY_DIFFS[i] || ('standard' as Difficulty),
      cards: (Array.isArray(cards) ? cards : []).map(Number),
    }));
    if (mapped.some((p) => p.cards.length !== 4 || p.cards.some((n) => !Number.isFinite(n)))) return false;
    daily.puzzles = mapped;
    daily.times = Array.isArray(data.times) ? (data.times as (number | null)[]) : [];
    daily.limit = Number(data.windowSec) > 0 ? Number(data.windowSec) : DAILY_WINDOW;
    daily.timeLeft = daily.limit;
    daily.canSubmit = true;
    return true;
  } catch {
    return false;
  }
}

/** 离线兜底：同一天同一套题的确定性出题（照常可玩，但不参与全球榜）。 */
function buildLocalPuzzles(): void {
  daily.puzzles = [];
  for (let i = 0; i < DAILY_N; i++) {
    const diff = diffForIndex(i);
    const rng = SeededRandom(dailySeedVal + i * 7919 + 1);
    let cards = generate24Puzzle(rng, diff);
    let guard = 0;
    while (!solve(cards.map((n) => ({ value: n, expr: String(n) }))) && guard++ < 80) cards = generate24Puzzle(rng, diff);
    daily.puzzles.push({ idx: i, diff, cards });
  }
  daily.times = [];
  daily.limit = DAILY_WINDOW;
  daily.timeLeft = DAILY_WINDOW;
  daily.canSubmit = false;
}

function renderDailyPreStart(): void {
  // 题面尚未拉取（要等点「开始」），难度标签直接用服务端分层计划渲染
  const diffChips = DAILY_DIFFS.map((d) => `<span class="diff-chip d-${d}">${diffLabel(d)}</span>`).join('');
  $('modeBanner')!.innerHTML =
    '<div class="banner daily">' +
    '<div class="daily-top"><div class="daily-meta">' +
    `<div class="b-title">📅 Daily Challenge ${daily.key}</div>` +
    `<div class="b-sub">${DAILY_N} puzzles · same set worldwide · ${DAILY_WINDOW}s each · server-timed</div>` +
    '</div></div>' +
    '<div class="db-diffs">' + diffChips + '</div>' +
    '<button class="btn primary db-start" id="dbStart">🂠 Start Challenge</button>' +
    `<p class="db-hint">Cards reveal and the timer starts when you begin; solve all ${DAILY_N} to win</p>` +
    '</div>';
  // 占位卡渲染 4 张（与每题实际发牌数一致）。注意 DAILY_N=5 是「每日题数」，
  // 之前按它渲染 5 张 "?" 被玩家误读成一手 5 张牌。
  cardsEl.innerHTML = Array.from({ length: 4 }, () => '<div class="cb"><span class="cb-q">?</span></div>').join('');
  resultEl.className = 'result';
  resultEl.textContent = i18nT('mg.g24_ready_daily');
  const sb = $('dbStart');
  if (sb) sb.onclick = beginDaily;
}

let dailyFetching = false;
async function beginDaily(): Promise<void> {
  if (!daily.active || daily.started || dailyFetching) return;
  dailyFetching = true;
  const sb = $('dbStart') as HTMLButtonElement | null;
  if (sb) {
    sb.disabled = true;
    sb.textContent = i18nT('mg.gs_fetching');
  }
  const online = await loadDailyPuzzles();
  if (!online) buildLocalPuzzles();
  dailyFetching = false;
  if (!daily.active) return; // 取题期间用户切走了模式
  if (!online) toast(i18nT('mg.gs_offline_board'));
  daily.started = true;
  daily.startTs = Date.now();
  daily.qStartTs = Date.now(); // 与服务端「拉题即开 Q1」对齐（响应延迟百毫秒级，对 60s 窗口无感）
  renderSide();
  dealDailyPuzzle();
}

function renderDailyBanner(): void {
  // 题数/时长由服务端固定（5 题 × 60s），不再提供选择器，避免「选了 90s 却被服务端按 60s 判超时」
  $('modeBanner')!.innerHTML =
    '<div class="banner daily">' +
    '<div class="daily-top"><div class="daily-meta">' +
    `<div class="b-title">📅 Daily Challenge ${daily.key}</div>` +
    `<div class="b-sub">${i18nT('mg.g24_daily_puzzle_of', { n: daily.idx + 1, total: daily.total })} · <b>${diffLabel(daily.curDiff)}</b> · ${i18nT('mg.g24_daily_global_same')}` +
    (daily.canSubmit ? '' : ` · <b>${i18nT('mg.g24_daily_offline')}</b>`) +
    '</div></div></div>' +
    '<div class="db-timer"><div class="db-timer-fill" id="dbTimerFill"></div></div>' +
    `<div class="db-clock" id="dbClock">${fmtClock(daily.timeLeft)}</div>`;
}

function dealDailyPuzzle(): void {
  const p = daily.puzzles[daily.idx];
  if (!p) return;
  daily.curDiff = p.diff;
  if (!daily.qStartTs) daily.qStartTs = Date.now();
  renderDailyBanner();
  deal(p.cards);
  startDailyTimer();
}

/** 倒计时以「本题开始时刻」实时推算（与服务端权威计时同源），而不是本地逐秒自减。 */
function startDailyTimer(): void {
  if (daily._iv) window.clearInterval(daily._iv);
  if (!daily.qStartTs) daily.qStartTs = Date.now();
  const tick = () => {
    if (!daily.active) return;
    daily.timeLeft = Math.max(0, daily.limit - (Date.now() - daily.qStartTs) / 1000);
    updateDailyClock();
    if (daily.timeLeft <= 0) {
      if (daily._iv) window.clearInterval(daily._iv);
      daily._iv = null;
      void dailyTimeUp();
    }
  };
  tick();
  daily._iv = window.setInterval(tick, 200);
  // Daily 模式真正"开始对局"时刻：进沉浸态（gomoku 极简范式 · 2026-10-03）
  enterMatchMode();
}

function updateDailyClock(): void {
  const f = $('dbTimerFill');
  const c = $('dbClock');
  if (!f || !c) return;
  const pct = Math.max(0, (daily.timeLeft / daily.limit) * 100);
  f.style.width = pct + '%';
  f.classList.toggle('low', pct < 30);
  c.textContent = fmtClock(daily.timeLeft);
  c.classList.toggle('low', pct < 30);
}

/** 推进到下一题（或结算）。qStartTs 必须立刻对齐 —— 服务端在收到本题提交的当下就让下一题起跳。 */
function advanceDaily(ok: boolean): void {
  daily.qStartTs = Date.now();
  if (daily.idx >= daily.total - 1) window.setTimeout(finishDaily, ok ? 650 : 1500);
  else
    window.setTimeout(
      () => {
        daily.idx++;
        dealDailyPuzzle();
      },
      ok ? 800 : 1700,
    );
}

async function dailySolve(): Promise<void> {
  if (daily._iv) {
    window.clearInterval(daily._iv);
    daily._iv = null;
  }
  // 用户可能在 await 服务端结果期间切到其它模式；如已切走，不写 resultEl、不推进题
  if (!daily.active) return;
  const q = daily.idx;
  const localT = Math.max(0, daily.limit - daily.timeLeft);
  // 先本地记账（离线兜底用），随后用服务端权威用时覆盖
  daily.times[q] = localT;
  daily.submits[q] = { solved: true, solution: formula, time: localT };
  daily.solved++;
  formulaEl.classList.add('success');
  resultEl.className = 'result ok';

  let elapsed = localT;
  if (daily.canSubmit) {
    const r = await submitDailyAnswer(q, normalize24(formula));
    if (r && typeof r.elapsed === 'number') {
      elapsed = r.elapsed;
      daily.times[q] = r.elapsed;
      const prev = daily.submits[q];
      if (prev) prev.time = r.elapsed;
    }
    if (r && r.timeout) {
      // 服务端判超时（本地倒计时略快 / 网络延迟）→ 以服务端为准，本题按失败收尾
      daily.times[q] = null;
      daily.solved = Math.max(0, daily.solved - 1);
      daily.submits[q] = { solved: false, solution: null, time: daily.limit };
      resultEl.className = 'result bad';
      resultEl.textContent = i18nT('mg.g24_server_timeout');
      advanceDaily(false);
      return;
    }
  }
  resultEl.textContent = i18nT('mg.g24_solved_in', { seconds: elapsed.toFixed(1) });
  combo++;
  saveCombo();
  refreshTop();
  advanceDaily(true);
}

async function dailyTimeUp(): Promise<void> {
  if (daily._iv) {
    window.clearInterval(daily._iv);
    daily._iv = null;
  }
  // 计时器回调可能在用户切走模式后才触发；daily.active 已是 false 时不写 DOM、不推进题
  if (!daily.active) return;
  const q = daily.idx;
  daily.times[q] = null;
  daily.submits[q] = { solved: false, solution: null, time: daily.limit };
  resultEl.className = 'result bad';
  resultEl.textContent = i18nT('mg.gs_timeup_unsolved');
  const ans = solve(numbers.map((n) => ({ value: n, expr: String(n) })));
  if (ans) {
    let p = ans[1];
    if (p.startsWith('(') && p.endsWith(')')) p = p.slice(1, -1);
    toast(i18nT('mg.g24_answer', { formula: p.replace(/\*/g, '×').replace(/\//g, '÷').replace(/-/g, '−') }));
  }
  // 必须主动告知服务端本题超时（空公式 → 服务端判 timedOut 记满窗并推进），否则对局卡死在本题
  if (daily.canSubmit) await submitDailyAnswer(q, '');
  advanceDaily(false);
}

function finishDaily(): void {
  daily.active = false;
  if (daily._iv) {
    window.clearInterval(daily._iv);
    daily._iv = null;
  }
  $('diffPick')!.style.display = '';
  $('hintBtn')!.style.display = '';
  $('answerBtn')!.style.display = '';
  $('newBtn')!.classList.remove('hidden');
  $('modeBanner')!.innerHTML = '';

  // 总用时：完成题取实际秒数，未完成题计满分惩罚（保证"全完成"才最快）
  const totalTime = daily.times.reduce<number>((a, t) => a + (t == null ? daily.limit : t), 0);
  const solvedTimes = daily.times.filter((x): x is number => x != null);
  const avg = solvedTimes.length ? solvedTimes.reduce<number>((a, b) => a + b, 0) / solvedTimes.length : 0;
  const best = solvedTimes.length ? Math.min(...solvedTimes) : 0;
  const success = daily.solved === daily.total;

  // 供「模式选择页」展示我今天的最好成绩（本机，仅用于入门页的"You"行）
  try {
    localStorage.setItem(
      'twentyfour_daily_last',
      JSON.stringify({ dateKey: daily.dateKey, solved: daily.solved, total: daily.total, totalTime }),
    );
  } catch {
    /* localStorage 不可用时忽略 */
  }

  if (!dailyCompletedToday()) {
    dailyComplete();
    markDailyDone('24-game');   // 跨游戏进度（/daily/ 中心 streak 数据源，此前从未接线）
    markGamePlayed('24-game', 'daily');
    combo++;
    saveCombo();
    refreshTop();
    toast(i18nT('mg.g24_daily_streak', { n: combo }));
  }
  openShareOverlay(
    {
      daily: true,
      key: daily.key,
      session: daily.session,
      solved: daily.solved,
      total: daily.total,
      totalTime,
      avg,
      best,
      success,
    },
    combo,
  );
  setMode('practice');
}

interface DailyAnswerResp {
  ok?: boolean;
  correct?: boolean;
  already?: boolean;
  timeout?: boolean;
  q?: number;
  elapsed?: number;
  done?: boolean;
  total?: number | null;
  rank?: { position: number; count: number; total: number | null } | null;
  times?: (number | null)[];
  leftSec?: number;
  error?: string;
}

/** 逐题提交（服务端权威校验 + 计时）。超时用空公式提交 —— 服务端会记满窗并推进下一题。 */
async function submitDailyAnswer(q: number, f: string): Promise<DailyAnswerResp | null> {
  try {
    const res = await fetch('/api/daily24/answer', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ d: daily.dateKey, q, formula: f }),
    });
    if (!res.ok) return null;
    return (await res.json()) as DailyAnswerResp;
  } catch {
    return null;
  }
}

interface DailyRankRow {
  rank?: number;
  nickname?: string;
  avatar?: string | null;
  total?: number;
  times?: (number | null)[];
}

/* 每日挑战完成速度徽章（金 ≤30s / 银 ≤60s / 铜 ≤120s，超出无）—— 与 PvP Elo 段位严格区分 */
const dailySpeedBadge = (total: unknown): string => {
  const t = Number(total);
  if (!Number.isFinite(t) || t <= 0) return '';
  if (t <= 30) return `<span class="rr-badge gold" title="${i18nT('mg.gs_medal_gold')}">🥇</span>`;
  if (t <= 60) return `<span class="rr-badge silver" title="${i18nT('mg.gs_medal_silver')}">🥈</span>`;
  if (t <= 120) return `<span class="rr-badge bronze" title="${i18nT('mg.gs_medal_bronze')}">🥉</span>`;
  return '';
};

const dailyRow = (rankLabel: string, name: string, score: string, extraCls = '', avatarGlyph = '🐱', badgeHtml = ''): string =>
  `<div class="race-row ${extraCls}">` +
  `<span class="rr-avatar md-av">${avatarGlyph}</span>` +
  `<span class="rr-rank">${rankLabel}</span>` +
  `<span class="rr-name">${escHtml(name)}</span>` +
  `<span class="rr-time">${score}${badgeHtml}</span></div>`;

const dailyScoreText = (times: unknown, total: unknown): string => {
  const solved = Array.isArray(times) ? times.filter((x) => x != null).length : 0;
  return `${solved}/${DAILY_N} · ${Number(total ?? 0).toFixed(1)}s`;
};

async function loadDailyBoard(): Promise<void> {
  const el = $('dailyBoard');
  if (!el) return;
  if (!daily.canSubmit) {
    el.innerHTML = `<div class="race-empty">🌐 ${i18nT('mg.gs_offline_board')}</div>`;
    return;
  }
  try {
    const res = await fetch(`/api/daily24/leaderboard?d=${daily.dateKey}`, { credentials: 'include' });
    if (!res.ok) throw new Error();
    const data = await res.json();
    const top: DailyRankRow[] = Array.isArray(data.top) ? data.top : [];
    if (!top.length) {
      el.innerHTML = `<div class="race-empty">${i18nT('mg.g24_daily_empty')}</div>`;
      return;
    }
    let html = top
      .slice(0, 20)
      .map((e, i) =>
        dailyRow(
          String(e.rank ?? i + 1),
          e.nickname || 'Player',
          dailyScoreText(e.times, e.total),
          i === 0 ? 'r1' : '',
          avatarIcon(e.avatar),
          dailySpeedBadge(e.total),
        ),
      )
      .join('');
    const me = data.me as DailyRankRow | null;
    if (me && me.rank)
      html += dailyRow(String(me.rank), 'You', dailyScoreText(me.times, me.total), 'me', avatarIcon(profile.avatar), dailySpeedBadge(me.total));
    el.innerHTML = html;
  } catch {
    el.innerHTML = `<div class="race-empty">🌐 ${i18nT('mg.g24_board_failed')}</div>`;
  }
}

/* ===================== 限时练习（每题 60s · 超时自动换题 · 记录个人最快） ===================== */
const TIMED_LIMIT = 60;
const timed = {
  active: false,
  limit: TIMED_LIMIT,
  timeLeft: TIMED_LIMIT,
  solved: 0,
  best: 0,
  _iv: null as number | null,
};

function startTimed(): void {
  timed.active = true;
  mode = 'timed';
  timed.timeLeft = timed.limit;
  timed.solved = 0;
  timed.best = 0;

  $('diffPick')!.style.display = '';
  $('hintBtn')!.style.display = '';
  $('answerBtn')!.style.display = 'none';
  $('newBtn')!.classList.remove('hidden');
  $('enterBtn')!.classList.add('hidden');

  renderTimedBanner();
  deal();  // deal 末尾已加 enterMatchMode（in-match + 退出守卫 + 开局音）
  startTimedTimer();
  renderSide();
}

function renderTimedBanner(): void {
  $('modeBanner')!.innerHTML =
    '<div class="banner daily timed">' +
    '<div class="daily-top"><div class="daily-meta">' +
    `<div class="b-title">⏱ Timed Practice · ${timed.limit}s per deal</div>` +
    '<div class="b-sub">Solved <b id="tmSolved">' +
    timed.solved +
    '</b> · Best <b id="tmBest">' +
    (timed.best ? timed.best.toFixed(1) + 's' : '—') +
    '</b> · unsolved deals just move on</div>' +
    '</div></div>' +
    '<div class="db-timer"><div class="db-timer-fill" id="dbTimerFill"></div></div>' +
    `<div class="db-clock" id="dbClock">${fmtClock(timed.timeLeft)}</div>`;
}

function startTimedTimer(): void {
  if (timed._iv) window.clearInterval(timed._iv);
  timed.timeLeft = timed.limit;
  updateTimedClock();
  timed._iv = window.setInterval(() => {
    if (!timed.active) return;
    timed.timeLeft--;
    updateTimedClock();
    if (timed.timeLeft <= 0) {
      if (timed._iv) window.clearInterval(timed._iv);
      timed._iv = null;
      timedTimeUp();
    }
  }, 1000);
}

function updateTimedClock(): void {
  const f = $('dbTimerFill');
  const c = $('dbClock');
  if (!f || !c) return;
  const pct = Math.max(0, (timed.timeLeft / timed.limit) * 100);
  f.style.width = pct + '%';
  f.classList.toggle('low', pct < 30);
  c.textContent = fmtClock(timed.timeLeft);
  c.classList.toggle('low', pct < 30);
}

function stopTimedTimer(): void {
  if (timed._iv) {
    window.clearInterval(timed._iv);
    timed._iv = null;
  }
}

/** 解出当前题：记时 → 刷新最快 → 1500ms 后自动换题（足够读完"X.Xs"，且不拖慢速度党） */
function timedSolve(): void {
  const t = Math.max(0, timed.limit - timed.timeLeft);
  stopTimedTimer();
  timed.solved++;
  if (!timed.best || t < timed.best) timed.best = t;
  resultEl.className = 'result ok';
  // 用 toFixed(1) 保留 1 位小数让 "5.3s" 更有成就感
  resultEl.textContent = i18nT('mg.g24_solved_in_best', {
    seconds: t.toFixed(1),
    best: timed.best.toFixed(1),
  });
  renderSide();
  window.setTimeout(() => {
    if (!timed.active) return;
    renderTimedBanner();
    deal();
    startTimedTimer();
  }, 1500);
}

/** 本题超时：揭晓答案 → 1700ms 后自动换题（让玩家看清答案 + 表情反馈） */
function timedTimeUp(): void {
  resultEl.className = 'result bad';
  resultEl.textContent = i18nT('mg.gs_timeup_reveal');
  scores.skipped++;
  saveScores();
  refreshTop();
  renderSide();
  const ans = solve(numbers.map((n) => ({ value: n, expr: String(n) })));
  if (ans) {
    let p = ans[1];
    if (p.startsWith('(') && p.endsWith(')')) p = p.slice(1, -1);
    toast(i18nT('mg.g24_answer', { formula: p.replace(/\*/g, '×').replace(/\//g, '÷').replace(/-/g, '−') }));
  }
  window.setTimeout(() => {
    if (!timed.active) return;
    renderTimedBanner();
    deal();
    startTimedTimer();
  }, 1700);
}

/* ===================== 账号档案（头像 / 段位 / Elo / 金币） =====================
   服务端头像是 emoji id（FREE_AVATARS: a-dog → 🐶），映射同步自
   worker/src/sites/mathduel/stores/account.js；未知 id 兜底 🎭。
   ⚠️ 金币走会员体系（需 auth_sid 注册会话），匿名 md_uuid 拿不到 ⇒ 未登录时不渲染，不是 bug。 */
const AVATAR_ICON: Record<string, string> = {
  'a-cat': '🐱', 'a-dog': '🐶', 'a-frog': '🐸', 'a-owl': '🦉',
  'a-tiger': '🐯', 'a-bear': '🐻', 'a-penguin': '🐧', 'a-unicorn': '🦄',
  'a-robot': '🤖', 'a-ghost': '👻', 'a-turtle': '🐢', 'a-rabbit': '🐰',
  'a-fox': '🦊', 'a-panda': '🐼', 'a-lion': '🦁', 'a-octo': '🐙',
  /* P1-b 新增 4 头像（高档）—— 同步自 worker mathduel CATALOG，漏同步会渲染兜底 🎭（#86） */
  'a-dragon': '🐲', 'a-unicorn-s': '🦄', 'a-robot-s': '🤖', 'a-galaxy': '🌌',
};
const avatarIcon = (id?: string | null): string => (id && AVATAR_ICON[id]) || '🎭';

/* 段位表同步自 worker/src/shared/elo.js TIERS —— 仅用于把 elo 换算成本地展示用段位名。
   真实结算与升降段判定一律以服务端 game_over.elo[].tier / tierChange 为准。 */
const TIERS = [
  { name: 'Bronze', emoji: '🥉', min: 0 },
  { name: 'Silver', emoji: '🥈', min: 1200 },
  { name: 'Gold', emoji: '🥇', min: 1400 },
  { name: 'Platinum', emoji: '💠', min: 1600 },
  { name: 'Diamond', emoji: '💎', min: 1800 },
  { name: 'Master', emoji: '👑', min: 2000 },
];
const tierOf = (elo: number) => [...TIERS].reverse().find((t) => elo >= t.min) || TIERS[0];
const tierEmoji = (n?: string | null): string => TIERS.find((t) => t.name === n)?.emoji || '';
const tierClass = (n?: string | null): string => (n ? ' t-' + n.toLowerCase().replace(/[^a-z]/g, '') : '');

const profile = {
  avatar: null as string | null,
  nickname: null as string | null,
  elo: null as number | null,
  tier: null as string | null,
  coins: null as number | null,
  loaded: false,
};

/** 玩家状态条：头像 + 昵称 + Elo + 段位（设计稿 Screen 1 顶栏元素） */
function pstatHtml(o: { avatar?: string | null; name?: string | null; elo?: number | null; tier?: string | null }): string {
  const elo = o.elo != null ? `<span class="elo">${o.elo}</span>` : '';
  const tier = o.tier ? `<span class="tier">${tierEmoji(o.tier)}${escHtml(o.tier)}</span>` : '';
  return (
    `<span class="pstat${tierClass(o.tier)}"><span class="md-av">${avatarIcon(o.avatar)}</span>` +
    `<span>${escHtml(o.name || 'You')}</span>${elo}${tier}</span>`
  );
}

function renderProfileChips(): void {
  document.querySelectorAll<HTMLElement>('[data-profile]').forEach((el) => {
    el.innerHTML = pstatHtml({ avatar: profile.avatar, name: profile.nickname || 'You', elo: profile.elo, tier: profile.tier });
  });
  // 大厅房间视图的身份条（档案异步返回后补渲染一次）
  const lm = $('lobbyMe');
  if (lm && comp.myName) {
    lm.innerHTML = pstatHtml({ avatar: profile.avatar, name: comp.myName, elo: profile.elo, tier: profile.tier });
  }
  document.querySelectorAll<HTMLElement>('[data-coins]').forEach((el) => {
    if (profile.coins == null) {
      el.classList.add('hidden');
      return;
    }
    el.classList.remove('hidden');
    el.innerHTML = `◆ <span>${profile.coins}</span>`;
  });
}

async function loadProfile(): Promise<void> {
  try {
    // 无 cookie 时服务端自动建号并下发签名 md_uuid（与每日挑战共用同一身份）
    const res = await fetch('/api/account/me', { credentials: 'include' });
    if (res.ok) {
      const d: any = await res.json();
      profile.avatar = d?.avatar || d?.account?.active?.avatar || profile.avatar;
      profile.nickname = d?.nickname || profile.nickname;
      const r = d?.account?.ratings?.['24'] || d?.account?.ratings?.['24-game'];
      if (r && typeof r.elo === 'number') {
        profile.elo = r.elo;
        profile.tier = tierOf(r.elo).name;
      }
      profile.loaded = true;
      renderProfileChips();
    }
  } catch {
    /* 离线：不渲染身份条，不影响游戏 */
  }
  try {
    const r2 = await fetch('/api/coins/me', { credentials: 'include' });
    if (r2.ok) {
      const c: any = await r2.json();
      if (c && c.authenticated && typeof c.coins === 'number') {
        profile.coins = c.coins;
        renderProfileChips();
      }
    }
  } catch {
    /* 未登录 / 网络失败：金币 chip 保持隐藏 */
  }
}

/* ===================== 对局内聊天（服务端 case 'chat'） =====================
   契约：发 {type:'chat',text}；收 {type:'chat',name,text,ts}。
   服务端 broadcast 不排除发送者 ⇒ 自己那条也会收到，无需本地回声。 */
const CHAT_EMOJI = ['😂', '🔥', '😡', '👍', '💡', '🎯', '😱', '🏆'];
let chatMsgs: ChatMsg[] = [];

function chatBubble(m: ChatMsg): string {
  return (
    `<div class="chat-bub ${m.self ? 'me' : 'opp'}">` +
    `<span class="who">${escHtml(m.self ? 'You' : m.name)}</span>${escHtml(m.text)}</div>`
  );
}

function renderChatLog(): void {
  document.querySelectorAll<HTMLElement>('[data-chat-log]').forEach((el) => {
    el.innerHTML = chatMsgs.map(chatBubble).join('');
    el.scrollTop = el.scrollHeight;
  });
}

function pushChat(m: ChatMsg): void {
  chatMsgs.push(m);
  if (chatMsgs.length > 60) chatMsgs = chatMsgs.slice(-60);
  renderChatLog();
}

// 保留 clearChat 以备未来"清空全场聊天"用例；当前 compLeave 不再调用（避免清掉观战条/race-list 状态）
// function clearChat(): void {
//   chatMsgs = [];
//   renderChatLog();
// }

/** 把样式化的聊天条挂到任意容器（arena board 与大厅房间视图各一处） */
function chatDockHtml(scope: string): string {
  return (
    `<div class="chat-dock" data-chat-dock="${scope}">` +
    '<div class="chat-hd"><b>💬 Room chat</b><span>only this room</span></div>' +
    '<div class="chat-log" data-chat-log></div>' +
    `<div class="chat-rail">${CHAT_EMOJI.map((e) => `<button type="button" data-chat-emoji="${e}" aria-label="${escHtml(i18nT('mg.shared_aria_send_emoji', { e }))}">${e}</button>`).join('')}</div>` +
    '<div class="chat-input-row">' +
    `<input type="text" maxlength="200" placeholder="${i18nT('mg.sg_chat_placeholder')}" data-chat-input aria-label="${i18nT('mg.sg_chat_aria')}" />` +
    `<button type="button" class="send" data-chat-send>${escHtml(i18nT('mg.shared_send'))}</button>` +
    '</div></div>'
  );
}

function submitChatFrom(input: HTMLInputElement): void {
  const t = input.value.trim();
  if (!t) return;
  comp.sendChat(t);
  input.value = '';
}

/** 事件委托：两处聊天条共用一套绑定，避免重复监听 */
function initChatDelegation(): void {
  document.addEventListener('click', (ev) => {
    const el = ev.target as HTMLElement;
    if (!el) return;
    const emoji = el.closest<HTMLElement>('[data-chat-emoji]');
    if (emoji) {
      comp.sendChat(emoji.dataset.chatEmoji || '');
      return;
    }
    const send = el.closest<HTMLElement>('[data-chat-send]');
    if (send) {
      const row = send.closest<HTMLElement>('.chat-input-row');
      const input = row?.querySelector<HTMLInputElement>('[data-chat-input]');
      if (input) submitChatFrom(input);
    }
  });
  document.addEventListener('keydown', (ev) => {
    const input = ev.target as HTMLInputElement;
    if (!input || !input.matches || !input.matches('[data-chat-input]')) return;
    if (ev.key === 'Enter') {
      ev.preventDefault();
      submitChatFrom(input);
    }
  });
}

/** 速度环（设计稿 Screen 2）：剩余时间比例 → SVG 环 dashoffset */
const RING_R = 20;
const RING_C = 2 * Math.PI * RING_R;

/* ===================== 竞赛 ===================== */
/**
 * 断线重连提示态（2026-10-26 P0）。非空 = 正在重连 / 已放弃，此时 #compStatus
 * 由本状态独占 —— updateCompTimer() 每秒写的计时文案不得覆盖它。
 * 提示条文案复用共享 mp-client 的 mg.mp_reconnect_* 键（6 语言已齐）。
 */
let compRecon: { failed: boolean; seconds: number } | null = null;

function setCompRecon(state: { show: boolean; failed: boolean; seconds: number }): void {
  const st = $('compStatus');
  if (!state.show) {
    compRecon = null;
    if (st) {
      // 恢复：文案交回对局态/空闲态（空闲时清 data-live，让 onI18nChange 能补写多语言初值）
      if (comp.active) {
        st.setAttribute('data-live', '1');
        st.textContent = i18nT('mg.g24_room_live', { round: comp.round, total: comp.maxRounds });
      } else {
        st.removeAttribute('data-live');
        st.textContent = i18nT('mg.g24_room_idle');
      }
    }
    return;
  }
  compRecon = { failed: state.failed, seconds: state.seconds };
  if (!st) return;
  // 独占期间挂 data-live=1：既能上高亮，也防止 onI18nChange 把提示冲回空闲文案
  st.setAttribute('data-live', '1');
  st.textContent = state.failed
    ? i18nT('mg.mp_reconnect_failed')
    : i18nT('mg.mp_reconnecting', { n: state.seconds });
}

const comp = new Competition({
  onRoomReady: () => {
    showRoomView();
  },
  onPlayersChanged: (players, isHost, room) => {
    comp.players = players;
    comp.isHost = isHost;
    if (room) comp.room = room;
    showRoomView();
  },
  onRoundStart: ({ cards, round, maxRounds, timeLimit }) => {
    numbers = cards.slice();
    comp.round = round;
    comp.maxRounds = maxRounds;
    comp.timeLimit = timeLimit;
    compEnterGame();
    closeLobby();
    // 新一轮（或重连后的 round_resume）到达 = 连接已恢复，收起重连提示
    compRecon = null;
    // F-103: 开局后把 "Waiting to start…" 切到活跃状态，避免误导
    const cs = $('compStatus');
    if (cs) {
      cs.textContent = i18nT('mg.g24_room_live', { round, total: maxRounds });
      cs.setAttribute('data-live', '1');
    }
  },
  onProgress: (p) => {
    comp.done = p.doneCount;
    comp.total = p.total;
    renderRaceProgress({ doneCount: p.doneCount, total: p.total, done: p.done });
  },
  onRoundResult: (p) => {
    showRaceRoundResult(p);
  },
  onGameOver: (p) => {
    showRaceGameOver(p);
  },
  onTimer: (left) => updateCompTimer(left),
  onError: (msg) => {
    const e = $('lobbyErr');
    if (e) e.textContent = msg;
    toast(msg);
  },
  onChat: (m) => pushChat(m),
  onSpectator: ({ count }) => renderSpecBar(count),
  onSelfSpectator: () => {
    toast(i18nT('mg.sg_spectating'));
    renderSpecBar(comp.spectatorCount);
  },
  onReconnect: (s) => setCompRecon(s),
});

/** 观战条：仅观战者可见（服务端把 duel 第 3+ 人放进 spectator 槽位） */
function renderSpecBar(count: number): void {
  const el = $('specBar');
  if (!el) return;
  el.classList.toggle('hidden', !comp.spectator);
  el.innerHTML = comp.spectator
    ? `👀 <b>Spectating</b> — read-only view${count > 1 ? ` · ${count} watchers` : ''}`
    : '';
}

initChatDelegation();

const lobby = $('lobby')!;
let raceMax = 99;

/** Lobby 视图：form=入口 / join=邀请落地 / room=房内整页 */
type LobbyView = 'form' | 'join' | 'room';

/** 邀请链接 ?room=CODE 带进来的房码；在玩家真正 join 之前一直暂存 */
let pendingRoomCode = '';

/**
 * 切 Lobby 视图（沉浸式改造 2026-10-10）
 * 显隐全部由 CSS 的 `.lobby[data-view=…]` 驱动，这里只切属性 + 换标题文案。
 * 旧实现是在 openLobby / showRoomView 里各写一遍 `element.style.display`，两处真值
 * 来源分散，容易出现「一个视图开了另一个没关」的半开状态。
 * 顺带修掉旧缺陷：建房成功后 `#lobbyDesc` 仍显示「Create a room or enter a code…」。
 */
function setLobbyView(view: LobbyView): void {
  lobby.dataset.view = view;
  const title = $('lobbyTitle');
  const desc = $('lobbyDesc');
  if (title) {
    title.textContent =
      view === 'room'
        ? i18nT('mg.shared_competition_room')
        : view === 'join'
          ? i18nT('mg.shared_join_competition')
          : i18nT('mg.lobby_title');
  }
  if (desc) {
    desc.textContent = view === 'join' ? i18nT('mg.shared_invite_note') : i18nT('mg.lobby_desc');
  }
  $('lobbyErr')!.textContent = '';
}

function openLobby(view: LobbyView = 'form'): void {
  lobby.classList.add('show');
  setLobbyView(view);
  const ni = $<HTMLInputElement>(view === 'join' ? 'joinName' : 'nameInput');
  if (ni) {
    if (comp.myName) ni.value = comp.myName;
    else {
      const s = localStorage.getItem('twentyfour_name');
      if (s) ni.value = s;
    }
  }
  if (view === 'join') {
    $('joinCodeOut')!.textContent = pendingRoomCode || '·····';
  } else if (pendingRoomCode) {
    // 邀请链接带来的房码还没被用掉（玩家可能先关了大厅再从「Enter Competition」重开）：
    // 手动输码那条老路要能直接用，不能把房码藏起来。
    const ji = $<HTMLInputElement>('joinInput');
    if (ji) ji.value = pendingRoomCode;
    $('joinRow')!.classList.remove('hidden');
  } else {
    $('joinRow')!.classList.add('hidden');
  }
}
const closeLobby = () => lobby.classList.remove('show');

/**
 * F-102 — 满员时给 startBtn 加 .ready-pulse 类，便于 host 看出"现在可以开始了"。
 * worker 不自动开局是产品设计（hub 冻结，本端不改 worker），所以 lobby 必须
 * 在视觉上引导 host 自己点 Start。
 */
function highlightStartIfReady(): void {
  const sb = $<HTMLButtonElement>('startBtn');
  if (!sb) return;
  const full = Object.keys(comp.players).length >= 2;
  sb.classList.toggle('ready-pulse', !!full && !comp.started);
}

/** 邀请链接：打开站点并预填房间码（与「Copy Invite Link」完全同一个 URL） */
function roomInviteUrl(): string {
  return location.origin + location.pathname + '?room=' + encodeURIComponent(comp.room || '');
}

function renderRoomQr(): void {
  const img = $<HTMLImageElement>('roomQr');
  if (!img || !comp.room) return;
  /* 2026-10-29：二维码改走服务端 /api/qr（SVG，可缓存，免前端现场算），
     与 boardduel /api/qr、memoryduel /api/md/qr 三站范式归一。
     拉取失败（离线 / worker 抖动）时 onerror 回退前端 qrcode.min.js，
     行为与旧版完全一致 —— 零回归。 */
  img.onload = () => { delete img.dataset.fallback; };
  img.onerror = () => {
    if (img.dataset.fallback) return; // 兜底也失败，不再循环
    img.dataset.fallback = '1';
    renderQR(img, roomInviteUrl());
  };
  delete img.dataset.fallback;
  img.src = '/api/qr?game=24&code=' + encodeURIComponent(comp.room) + '&size=220&cb=' + Date.now();
}

function showRoomView(): void {
  setLobbyView('room');
  $('roomCode')!.textContent = comp.room;
  renderRoomQr();
  renderRoomPlayers();
  // F-102: 满员时高亮 startBtn，提示 host 当前可开打（worker 不自动开局）
  highlightStartIfReady();
  // 大厅房间视图也挂一条聊天（等待开局时就能闲聊——服务端任何时刻都接受 chat）
  // 挂到 #lobbyChatSlot（room-main 的独立插槽），不要再用 roomPlayers.insertAdjacentElement：
  // 沉浸式布局下 .room-players 是独立滚动区，把聊天插进去会被卷走看不见。
  const slot = $('lobbyChatSlot');
  if (slot && !$('lobbyChat')) {
    const box = document.createElement('div');
    box.id = 'lobbyChat';
    box.className = 'chat-dock';
    box.innerHTML = chatDockHtml('lobby');
    slot.appendChild(box);
  }
  renderChatLog();
  const mine = $('lobbyMe');
  if (mine) mine.innerHTML = pstatHtml({ avatar: profile.avatar, name: comp.myName || profile.nickname || 'You' });
}

function renderRoomPlayers(): void {
  const names = Object.keys(comp.players);
  const n = names.length;
  const list = $('roomPlayers');
  if (list) {
    list.innerHTML = names
      .map((name) => {
        const me = name === comp.myName;
        const p = comp.players[name] || ({} as { avatar?: string | null });
        return (
          `<div class="rp-item${me ? ' me' : ''}"><span class="md-av">${avatarIcon(p.avatar)}</span>` +
          `<span>${escHtml(name)}</span>` +
          (me
            ? `<span class="rp-host">${escHtml(
                `${i18nT('mg.shared_lbl_you')}${comp.isHost ? ' · ' + i18nT('mg.shared_lbl_host') : ''}`,
              )}</span>`
            : '') +
          '</div>'
        );
      })
      .join('');
  }
  $('roomHint')!.textContent = comp.isHost
    ? i18nT('mg.g24_wait_host', { n })
    : i18nT('mg.g24_waiting_host', { n });
  const sb = $<HTMLButtonElement>('startBtn')!;
  sb.disabled = !(comp.isHost && n >= 2);
  sb.textContent = i18nT(n < 2 ? 'mg.shared_start_competition_2' : 'mg.shared_start_competition');
  highlightStartIfReady();
}


function renderRaceProgress(d: { doneCount?: number; total?: number; done?: RaceEntry[] }): void {
  const dn = $('raceDone');
  const tt = $('raceTotal');
  if (dn) dn.textContent = String(d.doneCount ?? comp.done ?? 0);
  if (tt) tt.textContent = String(d.total ?? comp.total ?? 0);
  const list = $('raceList');
  if (!list) return;
  const useDone = !!(d.done && d.done.length);
  const rows = useDone ? d.done! : [];
  if (!rows.length) {
    list.innerHTML = `<div class="race-empty">${i18nT('mg.g24_side_no_sub')}</div>`;
    return;
  }
  let html = '';
  for (let i = 0; i < rows.length && i < 10; i++) {
    const r = rows[i] || ({} as RaceEntry);
    const cls = (i === 0 ? 'r1' : '') + (r.name === comp.myName ? ' me' : '');
    html +=
      `<div class="race-row ${cls}"><span class="rr-rank">${i + 1}</span>` +
      `<span class="rr-name">${escHtml(r.name || '')}</span>` +
      `<span class="rr-time">${useDone ? (r.time != null ? fmtTime(r.time) : '✓') : ''}</span></div>`;
  }
  if (rows.length > 10) html += `<div class="race-more">+${rows.length - 10} more players…</div>`;
  list.innerHTML = html;
  list.scrollTop = 0;
}

function fmtTime(ms: number): string {
  const s = (Number(ms) || 0) / 1000;
  return s >= 60 ? Math.floor(s / 60) + ':' + (s % 60 < 10 ? '0' : '') + (s % 60).toFixed(1) : s.toFixed(1) + 's';
}

function showRaceRoundResult(d: { round: number; ranking: RaceEntry[] }): void {
  const rk = d.ranking || [];
  let html = `<h2 class="win-c" style="font-size:20px">🏁 Round ${d.round} Result</h2>`;
  html += '<div class="final-list" style="max-height:34vh">';
  for (let i = 0; i < rk.length && i < 8; i++) {
    const r = rk[i] || ({} as RaceEntry);
    html +=
      `<div class="final-row${r.name === comp.myName ? ' me' : ''}${i < 1 ? ' r1' : ''}">` +
      `<span class="fr-rank">#${i + 1}</span><span class="fr-name">${escHtml(r.name || '')}</span>` +
      `<span class="fr-score">${r.ok ? fmtTime(r.time || 0) : '—'}</span></div>`;
  }
  html += '</div><p class="sub">Next round starting…</p>';
  const m = $('modal');
  if (m) m.innerHTML = html;
  $('overlay')?.classList.add('show');
  window.setTimeout(() => {
    if (comp.active) $('overlay')?.classList.remove('show');
  }, 2200);
}

/**
 * DEMO / 离线练习模式的显式说明。
 * 背景：isProdEnv() 只认 numeriduel.com / mathduel.games，一旦站点被镜像、
 * 在本地下线运行或换域名部署，就会静默切到机器人对手 + 本地伪造 Elo，
 * 用户看到的分数/段位与线上没有任何关系 —— 公平性与信任问题。
 * 现在：伪造 Elo 一律不渲染，并在此处明确告知这是不计分的机器人练习。
 */
const DEMO_NOTICE_HTML =
  '<p class="sub" style="margin:12px 0 6px">🤖 Practice vs bots</p>' +
  '<div class="elo-grid"><div class="elo-row"><span class="n">Offline practice — bots, not players.</span></div>' +
  '<div class="elo-row"><span class="n">No Elo or tier changes on this deployment.</span></div></div>';

/** Elo 结算块（设计稿 result badge）：服务端 game_over.elo 产出，平局/无 uuid 时可能为空 */
function eloBlockHtml(elo?: EloEntry[]): string {
  if (!elo || !elo.length) return '';
  /* 🔴 DEMO（离线 / 非官方域名）下的 elo 来自 demoElo() 本地伪造，
     既没有服务端背书也不该写进段位统计 —— 这类"评级"没有任何公平性可言。
     直接不渲染，并换成一句明确的练习模式说明（见下方 demoNotice）。 */
  const demo = comp.demo;
  // 无有效评级（未登录 uuid / skipped）的条目会渲染成 "null 0"——整块隐藏
  const ratedElo = elo.filter((e) => typeof e.elo === 'number');
  if (!ratedElo.length) return '';
  if (demo) return DEMO_NOTICE_HTML;
  const mine = elo.find((e) => e.name === comp.myName);
  const rows = ratedElo
    .slice(0, 10)
    .map((e) => {
      const isMe = e.name === comp.myName;
      const cls = e.delta > 0 ? 'up' : e.delta < 0 ? 'down' : 'flat';
      const dtxt = (e.delta > 0 ? '+' : '') + e.delta;
      const avg = typeof e.elo === 'number' ? Math.round(e.elo - e.delta) : null;
      const eloTxt = avg != null ? `<span class="v">${avg} → ${e.elo}</span>` : `<span class="v">${e.elo}</span>`;
      return (
        `<div class="elo-row${isMe ? ' me' : ''}"><span class="md-av">${avatarIcon(e.avatar)}</span>` +
        `<span class="n">${escHtml(e.nickname || e.name)}</span>${eloTxt}` +
        `<span class="d ${cls}">${dtxt}</span></div>`
      );
    })
    .join('');
  let flash = '';
  if (mine) {
    const tc = mine.tierChange;
    let fromName = tc ? tc.from : null;
    let toName = tc ? tc.to : null;
    let promoted = tc ? !!tc.promoted : false;
    /* ⚠️ 服务端 duel(1v1) 路径有个顺序缺陷：applyUpdate() 先原地改写 ratings[i].elo，
       随后才 tierChange(ratings[i].elo, newElo) ⇒ 旧值==新值 ⇒ from/to 恒相同，
       升降段横幅在 1v1 永远不触发（>2 人竞赛路径先存了 oldElo，所以那条正常）。
       这里用 elo-delta 自行还原旧分兜底，让 1v1 也能正确播横幅。 */
    const oldElo = typeof mine.elo === 'number' && typeof mine.delta === 'number' ? mine.elo - mine.delta : null;
    if (oldElo != null && (!fromName || fromName === toName)) {
      const f = tierOf(oldElo).name;
      const t = tierOf(mine.elo).name;
      if (f !== t) {
        fromName = f;
        toName = t;
        promoted = TIERS.findIndex((x) => x.name === t) > TIERS.findIndex((x) => x.name === f);
      }
    }
    if (fromName && toName && fromName !== toName) {
      flash =
        `<div class="tier-flash${promoted ? '' : ' demoted'}">${escHtml(
          i18nT(promoted ? 'mg.g24_promoted' : 'mg.g24_demoted'),
        )} ` +
        `${tierEmoji(toName)} ${escHtml(toName)}</div>`;
    }
  }
  return (
    `<p class="sub" style="margin:12px 0 6px">${escHtml(i18nT('mg.g24_elo_rated'))}</p>` +
    `<div class="elo-grid">${rows}</div>${flash}`
  );
}

function showRaceGameOver(d: { ranking: RaceEntry[]; elo?: EloEntry[] }): void {
  comp.active = false;
  if (interval) {
    window.clearInterval(interval);
    interval = null;
  }
  const rk = d.ranking || [];
  let me: RaceEntry | null = null;
  for (const r of rk) if (r.name === comp.myName) me = r;
  const heading = me
    ? me.rank === 1
      ? i18nT('mg.g24_you_won_comp')
      : i18nT('mg.g24_rank_you', { rank: me.rank ?? 0 })
    : i18nT('mg.g24_comp_over');
  let html = `<h2 class="${me && me.rank === 1 ? 'win-c' : me ? 'draw-c' : 'lose-c'}">${escHtml(heading)}</h2>`;
  html += `<p class="sub">${escHtml(i18nT('mg.g24_cap_players', { n: rk.length, cap: comp.displayCap }))}</p>`;
  html += eloBlockHtml(d.elo);
  html += '<div class="final-list">';
  for (let i = 0; i < rk.length; i++) {
    const r = rk[i] || ({} as RaceEntry);
    const rank = r.rank || i + 1;
    html +=
      `<div class="final-row${r.name === comp.myName ? ' me' : ''}${i < 1 ? ' r1' : ''}">` +
      `<span class="fr-rank">#${rank}</span><span class="fr-name">${escHtml(r.name || '')}</span>` +
      `<span class="fr-score">${r.solved != null ? r.solved + ' solved' : ''}${r.ok ? ' · ' + fmtTime(r.time || 0) : ''}</span></div>`;
  }
  html +=
    '</div><div class="row"><button class="btn primary" id="goAgain">🔁 Play Again</button>' +
    '<button class="btn ghost" id="goShare">🔗 Share Results</button>' +
    '<button class="btn ghost" id="goHome">Back</button></div>';
  const m = $('modal');
  if (m) m.innerHTML = html;
  $('overlay')?.classList.add('show');
  $('goAgain')!.onclick = () => {
    $('overlay')?.classList.remove('show');
    openLobby();
  };
  $('goHome')!.onclick = () => {
    $('overlay')?.classList.remove('show');
    setMode('practice');
  };
  $('goShare')!.onclick = () => {
    openShareOverlay(
      {
        competition: true,
        key: 'Competition',
        session: genSession(),
        solved: me ? me.solved || 0 : 0,
        total: rk.length,
        rank: me ? me.rank : 0,
      },
      combo,
    );
  };
}

let raceStartTs = 0;

function compEnterGame(): void {
  comp.active = true;
  mode = 'battle';
  tabEls.forEach((t) => t.classList.toggle('active', t.dataset.mode === 'battle'));
  document.body.setAttribute('data-mode', 'battle');
  $('compHead')!.classList.remove('hidden');
  $('compCode')!.textContent = comp.room;
  $('diffPick')!.style.display = 'none';
  $('hintBtn')!.style.display = 'none';
  $('answerBtn')!.style.display = 'none';
  $('newBtn')!.classList.add('hidden');
  $('enterBtn')!.classList.add('hidden');
  // 观战者：服务端不接受其提交，前端一并锁住输入（CSS 层 pointer-events 兜底）
  document.body.classList.toggle('spectate', comp.spectator);
  renderSpecBar(comp.spectatorCount);
  const dock = $('chatDock');
  if (dock) {
    if (!dock.dataset.filled) {
      dock.innerHTML = chatDockHtml('arena');
      dock.dataset.filled = '1';
    }
    dock.classList.remove('hidden');
  }
  renderChatLog();
  $('modeBanner')!.innerHTML =
    `<div class="banner battle"><div><div class="b-title">${escHtml(
      i18nT('mg.g24_round_ban_title', { round: comp.round, max: comp.maxRounds }),
    )}</div>` +
    `<div class="b-sub">${escHtml(i18nT('mg.g24_round_ban_sub'))}</div></div></div>`;
  resultEl.textContent = i18nT('mg.g24_round', { round: comp.round });
  resultEl.className = 'result';
  // 新一轮：清空上一轮的公式与选牌状态（竞赛不走 deal()，需手动重置）
  formula = '';
  historyStack = [];
  usedCardIndices.clear();
  raceStartTs = Date.now();
  comp.myTime = 0;
  timer = 0;
  if (interval) window.clearInterval(interval);
  interval = window.setInterval(() => {
    if (!comp.active) return;
    timer++;
    updateCompTimer(comp.timeLimit - Math.min(timer, comp.timeLimit));
  }, 1000);
  dealingAnim = true; // 竞赛每轮开局也播一次发牌动画
  render();
  renderSide();
  // Battle 模式进对局：进入沉浸态（gomoku 极简范式 · 2026-10-03）
  // 之前漏了——battle 走 compEnterGame() 而非 deal()，导致竞技模式也看不到运算符键盘
  enterMatchMode();
}

function updateCompTimer(left: number): void {
  const secs = Math.max(0, Math.ceil(left));
  const frac = comp.timeLimit > 0 ? Math.max(0, Math.min(1, left / comp.timeLimit)) : 0;
  // 速度环（设计稿 Screen 2）：剩余时间比例 → SVG dashoffset
  const ringFill = $('speedRingFill');
  if (ringFill) ringFill.setAttribute('stroke-dashoffset', String(RING_C * (1 - frac)));
  const ring = $('speedRing');
  if (ring) ring.classList.toggle('low', frac < 0.3);
  const rt = $('speedRingTxt');
  if (rt) rt.textContent = secs + 's';
  // 细进度条（窄屏降级用，速度环是主视觉）
  const bar = $('compTimer');
  if (bar) {
    const fill = bar.firstElementChild as HTMLElement | null;
    if (fill) fill.style.width = Math.max(0, frac * 100) + '%';
    bar.classList.toggle('low', frac < 0.3);
  }
  const st = $('compStatus');
  // 重连提示独占期：不写计时文案，否则每秒把「正在重连…」冲掉
  if (st && !compRecon) {
    st.textContent = comp.spectator
      ? i18nT('mg.g24_room_spectating')
      : i18nT('mg.g24_room_timer', { s: secs });
    // F-103: 开局后保持 data-live=1，让 CSS 高亮（不与计时文字冲突）
    if (comp.started) st.setAttribute('data-live', '1');
  }
}

function compLeave(silent: boolean): void {
  comp.leave(silent);
  // 不再主动清 chatDock / specBar：comp.active=false 后 renderSpecBar() 与
  // 下一局 compEnterGame() 会接管（chatDock 在新对局由 chatDockHtml() 重新填充，
  // specBar 在非 spectator 时自动 hidden）。这样观战条的状态切换由统一的 active 标志
  // 控制，race-list 由 renderSide() 在 setMode 时刷新——不再被清场误伤。
  document.body.classList.remove('spectate');
  $('chatDock')?.classList.add('hidden');
  $('specBar')?.classList.add('hidden');
  $('lobbyChat')?.remove();
  // silent=true 是 setMode 内部的清理路径（避免与玩家主动退房争抢
  // race-list 等 DOM）；silent=false 玩家主动退房 → 回到 practice
  if (!silent) {
    setMode('practice');
    // 退到 practice 屏：去掉对局沉浸（gomoku 第 6 轮范式 · 2026-10-03）
    document.body.classList.remove('in-match');
    if (leaveCard) leaveCard.hidden = true;
  }
  closeLobby();
}

comp.setDifficulty(difficulty);

/* 身份档案（头像 / 段位 / Elo）：与每日挑战共用同一 md_uuid 身份，无 cookie 时服务端自动建号 */
void loadProfile();

/* ===================== 侧栏 ===================== */
function statRow(k: string, v: string | number): string {
  return `<div class="stat-row"><span>${k}</span><b>${v}</b></div>`;
}

function renderSide(): void {
  if (!sideEl) return;
  if (mode === 'battle' && comp.active) {
    sideEl.innerHTML =
      `<div class="panel"><h3>${i18nT('mg.g24_side_live_title')}</h3>` +
      `<div class="race-hd"><span class="rh-title">${i18nT('mg.g24_side_live_standings')}</span>` +
      `<span class="rh-count"><b id="raceDone">${comp.done}</b> / <b id="raceTotal">${comp.total}</b> ${escHtml(i18nT('mg.g24_side_solved_suffix'))}</span></div>` +
      (comp.spectatorCount > 0 ? `<div class="race-empty">👀 ${i18nT('mg.g24_side_watching', { n: comp.spectatorCount })}</div>` : '') +
      `<div class="race-list" id="raceList"><div class="race-empty">${escHtml(i18nT('mg.g24_side_no_sub'))}</div></div></div>` +
      `<div class="panel"><h3>${i18nT('mg.g24_side_how_title')}</h3>` +
      `<div class="hint-step"><b>1</b><span>${escHtml(i18nT('mg.g24_side_how_1'))}</span></div>` +
      `<div class="hint-step"><b>2</b><span>${escHtml(i18nT('mg.g24_side_how_2'))}</span></div>` +
      `<div class="hint-step"><b>3</b><span>${escHtml(i18nT('mg.g24_side_how_3'))}</span></div></div>`;
  } else if (mode === 'daily') {
    const myStats =
      `<div class="panel"><h3>${i18nT('mg.g24_my_stats')}</h3>` +
      statRow(i18nT('mg.sg_st_solved'), scores.solved) +
      statRow(i18nT('mg.sg_st_skipped'), scores.skipped) +
      statRow(i18nT('mg.sg_st_streak'), combo) +
      `<div class="hint-step" style="margin-top:10px"><b>·</b><span>${escHtml(i18nT('mg.g24_side_daily_same'))}</span></div></div>`;
    if (!daily.started) {
      sideEl.innerHTML =
        `<div class="panel"><h3>${i18nT('mg.g24_side_daily_rules')}</h3>` +
        `<div class="hint-step"><b>1</b><span>${escHtml(i18nT('mg.g24_side_daily_1'))}</span></div>` +
        `<div class="hint-step"><b>2</b><span>${escHtml(i18nT('mg.g24_side_daily_2'))}</span></div>` +
        `<div class="hint-step"><b>3</b><span>${escHtml(i18nT('mg.g24_side_daily_3'))}</span></div>` +
        `<div class="hint-step"><b>4</b><span>${escHtml(i18nT('mg.g24_side_daily_4'))}</span></div>` +
        `<div class="hint-step"><b>5</b><span>${escHtml(i18nT('mg.g24_side_daily_5'))}</span></div></div>` +
        myStats;
    } else {
      sideEl.innerHTML =
        `<div class="panel"><h3>${i18nT('mg.g24_side_daily_board')}</h3>` +
        `<div class="race-hint">${escHtml(i18nT('mg.g24_side_daily_medals'))}</div>` +
        `<div class="race-list" id="dailyBoard"><div class="race-empty">${escHtml(i18nT('common.loading'))}</div></div></div>` +
        myStats;
      void loadDailyBoard();
    }
  } else if (mode === 'timed') {
    sideEl.innerHTML =
      `<div class="panel"><h3>${i18nT('mg.g24_side_timed_title')}</h3>` +
      `<div class="hint-step"><b>1</b><span>${escHtml(i18nT('mg.g24_side_timed_1'))}</span></div>` +
      `<div class="hint-step"><b>2</b><span>${escHtml(i18nT('mg.g24_side_timed_2'))}</span></div>` +
      `<div class="hint-step"><b>3</b><span>${escHtml(i18nT('mg.g24_side_timed_3'))}</span></div></div>` +
      `<div class="panel"><h3>${i18nT('mg.g24_side_this_session')}</h3>` +
      statRow(i18nT('mg.sg_st_solved'), timed.solved) +
      statRow(i18nT('mg.sg_st_best'), timed.best ? timed.best.toFixed(1) + 's' : '—') +
      statRow(i18nT('mg.sg_st_skipped'), scores.skipped) +
      statRow(i18nT('mg.sg_st_streak'), combo) +
      '</div>';
  } else {
    sideEl.innerHTML =
      `<div class="panel"><h3>${i18nT('mg.g24_qs_title')}</h3>` +
      `<div class="hint-step"><b>1</b><span>${i18nT('mg.g24_qs_1')}</span></div>` +
      `<div class="hint-step"><b>2</b><span>${i18nT('mg.g24_qs_2')}</span></div>` +
      `<div class="hint-step"><b>3</b><span>${i18nT('mg.g24_qs_3')}</span></div>` +
      `<p class="brand-hint">${i18nT('mg.g24_qs_brand')}</p></div>` +
      `<div class="panel"><h3>${i18nT('mg.g24_my_stats')}</h3>` +
      statRow(i18nT('mg.sg_st_solved'), scores.solved) +
      statRow(i18nT('mg.sg_st_skipped'), scores.skipped) +
      statRow(i18nT('mg.sg_st_streak'), combo) +
      '</div>';
  }
}

/* ===================== 模式切换 ===================== */
const tabsEl = $('tabs');
const tabEls = tabsEl ? ([...tabsEl.querySelectorAll('.tab')] as HTMLElement[]) : [];
tabEls.forEach((tab) => tab.addEventListener('click', () => setMode(tab.dataset.mode!)));

function setMode(m: string): void {
  mode = m;
  document.body.setAttribute('data-mode', m);
  tabEls.forEach((t) => t.classList.toggle('active', t.dataset.mode === m));

  if (daily.active) {
    daily.active = false;
    if (daily._iv) window.clearInterval(daily._iv);
    daily._iv = null;
  }
  if (timed.active) {
    timed.active = false;
    stopTimedTimer();
  }
  $('compHead')!.classList.add('hidden');
  $('enterBtn')!.classList.add('hidden');
  $('diffPick')!.style.display = '';
  $('hintBtn')!.style.display = '';
  $('answerBtn')!.style.display = '';
  $('newBtn')!.classList.remove('hidden');
  $('modeBanner')!.innerHTML = '';
  // Practice 模式：本局用时可见；其它模式隐藏
  $('pracTimerWrap')!.hidden = m !== 'practice';

  if (comp.active) compLeave(true);

  if (m === 'practice') {
    deal();
  } else if (m === 'daily') {
    startDaily();
  } else if (m === 'timed') {
    startTimed();
  } else if (m === 'battle') {
    // 带 ?room= 进来的（被邀请者）直接进「加入房间」视图：房码大字 + 名字 + 加入，
    // 不用先看懂「建房 / 竞赛人数」表单再自己找输码入口。
    openLobby(pendingRoomCode ? 'join' : 'form');
  }
  renderSide();
}

/* ===================== 事件绑定 ===================== */
cardsEl.addEventListener('click', (e) => {
  if (document.body.classList.contains('answer-revealed')) return;
  const c = (e.target as HTMLElement).closest<HTMLElement>('.card');
  if (!c || (comp.active && comp.waiting)) return;
  const i = +(c.dataset.i || 0);
  if (usedCardIndices.has(i)) return;
  flashLast(i);
  appendNumber(String(numbers[i]));
});
cardsEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    const c = (e.target as HTMLElement).closest<HTMLElement>('.card');
    if (c) {
      e.preventDefault();
      if (document.body.classList.contains('answer-revealed')) return;
      const i = +(c.dataset.i || 0);
      if (!usedCardIndices.has(i)) {
        flashLast(i);
        appendNumber(String(numbers[i]));
      }
    }
  }
});

$('pad')!.addEventListener('click', (e) => {
  if (document.body.classList.contains('answer-revealed')) return;
  const b = (e.target as HTMLElement).closest<HTMLElement>('.op-btn');
  if (!b) return;
  if (b.dataset.act === 'undo') return undo();
  if (b.dataset.act === 'clear') return clearFormula();
  if (comp.active && comp.waiting) return;
  const v = b.dataset.v || '';
  if (v === '(') return appendOpenParen();
  if (v === ')') return appendCloseParen();
  if ('+-*/'.includes(v)) return appendOp(v);
  append(v);
});

/** 标记"刚点击的牌"高亮：600ms 后自动清除 */
function flashLast(i: number): void {
  lastClickIndex = i;
  if (lastClickTimeout != null) window.clearTimeout(lastClickTimeout);
  lastClickTimeout = window.setTimeout(() => {
    lastClickIndex = -1;
    lastClickTimeout = null;
    render();
  }, 600);
  render();
}

$('newBtn')!.onclick = () => {
  if (comp.active) return;
  deal();
};
$('hintBtn')!.onclick = giveHint;
$('answerBtn')!.onclick = () => {
  if (daily.active && daily.started) {
    void dailyTimeUp();
    return;
  }
  if (daily.active) return; // 开始前忽略
  // 🔴 P1 收紧（g24-01）：竞赛（comp.active）态禁用看答案 —— 看答案等于免费提示，破坏竞速公平性。
  // 改为交白卷语义：提示「竞赛中请自己解，看答案会让本题不计分」并引导用 New Deal 重新发牌。
  // 不再调 showAnswer()。服务端计分不受影响（win 不上榜），但玩家不再能白嫖答案。
  if (comp.active) {
    toast(i18nT('mg.gs_comp_no_answer'));
    return;
  }
  showAnswer();
};
// ⚠️ 必须包一层箭头函数：openLobby 现在带 view 参数，直接赋值会把 PointerEvent 当成 view 传进去
$('enterBtn')!.onclick = () => openLobby();
$('lobbyClose')!.onclick = closeLobby;
$('joinToggle')!.onclick = () => {
  $('joinRow')!.classList.toggle('hidden');
  $<HTMLInputElement>('joinInput')?.focus();
};
$('sizeRow')!.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('.size-chip');
  if (!b) return;
  raceMax = parseInt(b.dataset.max || '99', 10) || 99;
  comp.setRoomSize(raceMax);
  [...$('sizeRow')!.children].forEach((c) => c.classList.toggle('on', c === b));
});
$('createBtn')!.onclick = () => {
  const name = ($<HTMLInputElement>('nameInput')?.value || '').trim();
  if (!name) {
    $('lobbyErr')!.textContent = i18nT('mg.gs_enter_name');
    return;
  }
  comp.myName = name;
  localStorage.setItem('twentyfour_name', name);
  comp.setRoomSize(raceMax);
  comp.setDifficulty(difficulty);
  $('lobbyErr')!.textContent = '';
  comp.createRoom(name);
};
/**
 * 加入房间：入口视图（#joinBtn + #joinInput）和邀请落地视图（#joinGo + pendingRoomCode）
 * 共用同一套校验与提交，避免两条路径行为漂移。旧代码里手输房码的报错文案是硬编码英文，
 * 现在一并走 i18n。
 */
function joinWith(rawName: string, rawCode: string): boolean {
  const name = (rawName || '').trim();
  if (!name) {
    $('lobbyErr')!.textContent = i18nT('mg.shared_enter_name');
    return false;
  }
  const code = normalizeRoomCode(rawCode);
  if (!isValidRoomCode(code)) {
    $('lobbyErr')!.textContent = i18nT('mg.shared_invalid_code');
    return false;
  }
  comp.myName = name;
  localStorage.setItem('twentyfour_name', name);
  comp.setDifficulty(difficulty);
  $('lobbyErr')!.textContent = '';
  // 房码用掉了就清掉：否则 setMode('battle') 会一直把玩家往「加入房间」视图送，
  // 加入并离开后再点 Competition 标签，会看到一个房码早已作废的加入页。
  pendingRoomCode = '';
  comp.joinRoom(code, name);
  return true;
}

$('joinBtn')!.onclick = () => {
  joinWith($<HTMLInputElement>('nameInput')?.value || '', $<HTMLInputElement>('joinInput')?.value || '');
};

// 邀请落地视图：主 CTA 直接用 URL 带进来的房码，被邀请者不需要手动输码
$('joinGo')!.onclick = () => {
  joinWith($<HTMLInputElement>('joinName')?.value || '', pendingRoomCode);
};
$('joinName')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('joinGo')?.click();
});
// 兜底路径：被邀请者也可以回入口视图手动输码（房码已预填，不用重敲）
$('joinBack')!.onclick = () => {
  const ji = $<HTMLInputElement>('joinInput');
  if (ji && pendingRoomCode) ji.value = pendingRoomCode;
  $('joinRow')!.classList.remove('hidden');
  setLobbyView('form');
};
$('shareBtn')!.onclick = async () => {
  const url = roomInviteUrl();
  try {
    await navigator.clipboard.writeText(url);
    toast(i18nT('mg.gs_share_copied'));
  } catch {
    toast(url);
  }
};
$('copyCode')!.onclick = async () => {
  try {
    await navigator.clipboard.writeText(comp.room);
    toast(i18nT('mg.gs_room_copied') + ' ' + comp.room);
  } catch {
    toast(comp.room);
  }
};
$('leaveBtn')!.onclick = () => compLeave(false);
$('startBtn')!.onclick = () => comp.startRace();

document.querySelectorAll('#diffPick button').forEach((b) => {
  (b as HTMLElement).onclick = () => {
    if (comp.active) return;
    difficulty = (b as HTMLElement).dataset.d as Difficulty;
    localStorage.setItem('24_diff', difficulty);
    comp.setDifficulty(difficulty);
    deal();
  };
});

document.addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).tagName === 'INPUT') return;
  if (document.body.classList.contains('answer-revealed')) return;
  if (comp.active && comp.waiting) return;
  if (e.key >= '1' && e.key <= '4') {
    const i = +e.key - 1;
    if (i < numbers.length && !usedCardIndices.has(i)) {
      flashLast(i);
      appendNumber(String(numbers[i]));
    }
  } else if (e.key === '+') appendOp('+');
  else if (e.key === '-') appendOp('-');
  else if (e.key === '*') appendOp('*');
  else if (e.key === '/') appendOp('/');
  else if (e.key === '(') appendOpenParen();
  else if (e.key === ')') appendCloseParen();
  else if (e.key === 'Backspace') {
    e.preventDefault();
    undo();
  } else if (e.key === 'c' || e.key === 'C') clearFormula();
});

initShareBindings();

/* ===================== 初始化 ===================== */
loadScores();
loadCombo();
refreshTop();

/* 🔴 字典是 async fetch 的，init() 里 deal()/renderSide() 跑的时候
 *   i18nT() 只能回落到 key 本身 → 侧栏和公式占位符整片显示 mg.g24_*。
 *   i18n.js 只会重写 data-i18n* 静态骨架，管不到这里用 innerHTML 拼的节点。
 *   所以字典就绪 / 玩家切语言时都要重渲一次。 */
onI18nChange(() => {
  render();
  renderSide();
  // #compStatus 不挂 data-i18n（JS 写 textContent 会被 applyToDOM 冲回，见 index.html 注释）。
  // 空闲态初值在这里补写保证多语言；对局中由 onRoundStart/updateCompTimer 接管，不覆盖。
  const csIdle = $('compStatus');
  if (csIdle && !csIdle.getAttribute('data-live')) {
    csIdle.textContent = i18nT('mg.g24_room_idle');
  }
  // 🔴 2026-10-27：首屏 deal() 早于字典 async fetch，初始提示 mg.g24_pick_first 被 i18nT 回落成
  // 裸 key，且因是 JS textContent（非 data-i18n）不被 applyToDOM 补译 → 永久残留（运营前复验发现，
  // en/ja 均复现）。此处字典就绪 / 切语言时若结果区仍是该裸 key，重译成当前语言。仅命中坏状态，
  // 不污染对局中文本。
  if (resultEl && resultEl.textContent === 'mg.g24_pick_first') {
    resultEl.textContent = i18nT('mg.g24_pick_first');
  }
  // 🔴 2026-10-25：每日挑战 banner 同样是 innerHTML 拼接（diff-chip/diffLabel），
  // 首渲若早于字典 async fetch 完成，diffLabel 回落 key 本身且无人重渲——
  // 实测线上「difficulty.easy/standard/hard」裸 key 常驻面板（report: daily24.png）。
  // 注意 renderDailyPreStart 会重建 #dbStart 并绑 onclick，与初始渲染路径一致，安全。
  if (daily.active) {
    if (daily.started) renderDailyBanner();
    else renderDailyPreStart();
  }
});

(function init(): void {
  const params = new URLSearchParams(location.search);
  const rc = (params.get('room') || '').trim().toUpperCase();
  const startMode = params.get('mode');
  // 每日挑战题数与时长由服务端固定（5 × 60s），不再接受 ?count= / ?time= 覆盖

  // 模式选择页深链：?size=2（好友房）/ ?size=99（竞速）
  const size = parseInt(params.get('size') || '', 10);
  if ([2, 10, 25, 50, 99].includes(size)) {
    raceMax = size;
    comp.setRoomSize(size);
    const row = $('sizeRow');
    if (row) {
      [...row.children].forEach((ch) =>
        ch.classList.toggle('on', (ch as HTMLElement).dataset.max === String(size)),
      );
    }
  }

  deal();
  renderSide();

  if (startMode === 'daily') window.setTimeout(() => setMode('daily'), 0);
  else if (startMode === 'timed') window.setTimeout(() => setMode('timed'), 0);
  else if (startMode === 'battle' || startMode === 'random') window.setTimeout(() => setMode('battle'), 0);

  if (rc) {
    pendingRoomCode = rc;
    // 手动输码那条老路径也得能用：房码同步进 #joinInput（#joinBack 会用它）
    const ji = $<HTMLInputElement>('joinInput');
    if (ji) ji.value = rc;
    window.setTimeout(() => setMode('battle'), 0);
  }

  // 生产环境暴露竞赛入口（DEMO 也允许体验完整 99 人流程）
  $('enterBtn')?.classList.remove('hidden');
  if (!isProdEnv()) {
    // 旧代码找 #modeBadge，但 HTML 里根本没有这个元素 → 角标从未显示过，
    // 非官方域名下的机器人对战一直是"静默"的。改为动态插入可见横幅。
    //
    // 🔴 文案走 i18nT()，但本函数在 init() 里同步执行，此时字典还没 fetch 完 ——
    //    横幅会永远显示 `mg.gs_demo_ribbon` 原键（i18n.js 只重写 data-i18n* 骨架，
    //    不会回头改这个 JS 建出来的节点）。所以语言就绪/切换时都要重贴文本。
    const ribbon = document.createElement('div');
    ribbon.className = 'md-demo-ribbon';
    ribbon.setAttribute('role', 'status');
    const paintRibbon = (): void => { ribbon.textContent = i18nT('mg.gs_demo_ribbon'); };
    paintRibbon();
    onI18nChange(paintRibbon);
    const style = document.createElement('style');
    style.textContent =
      '.md-demo-ribbon{position:fixed;left:0;right:0;top:0;z-index:9997;padding:7px 12px;' +
      'background:#7C2D12;color:#FEF3C7;font:600 12px/1.35 system-ui,-apple-system,sans-serif;' +
      'text-align:center;letter-spacing:.01em}';
    document.head.appendChild(style);
    document.body.appendChild(ribbon);
  }

  // 全局 Esc 关闭浮层（聊天/输入框不抢 Esc）
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    const t = ev.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || (t as HTMLElement).isContentEditable)) return;
    // Lobby 现在是全屏页（仍是 role=dialog aria-modal），Esc 必须能关；
    // 它的 z-index 高于 #overlay，先判它再判 overlay。
    const lb = $('lobby');
    if (lb && lb.classList.contains('show')) {
      ev.preventDefault();
      closeLobby();
      return;
    }
    const ov = $('overlay');
    if (ov && ov.classList.contains('show')) {
      ev.preventDefault();
      ov.classList.remove('show');
    }
  });

})();
// force-rebuild: trigger fresh CF Pages build so 24-game bundle reflects audit i18n fix
// force-rebuild: trigger fresh CF Pages build so 24-game bundle reflects audit i18n fix

/* 昼夜主题：应用已保存/系统偏好 + 绑定侧栏 .sb-theme（壳层翻转，对局区保持深色） */
initTheme();
initArenaMatchHud({ game: 'g24', leaveCardId: 'g24-leavecard', soundBtnId: 'g24-sound', titleKey: 'nav.game_24', lobbyUrl: '/games/24-game/lobby/' });
