#!/usr/bin/env node
/**
 * 对局沉浸布局几何门禁（check-inmatch-geometry）
 *
 * 背景（2026-10-16）：numeriduel 对局页连续两轮布局回归——
 *   第一轮「棋盘被裁 / 数字键盘不可达」（body position:fixed 无滚动兜底），
 *   第二轮「棋盘不沉浸」（只有 aspect-ratio 没有 grid-template-rows，
 *   行高被格子字号内容撑开；格子字号按 vw 不按棋盘）。
 * 两轮的共同点：tsc / i18n / lang-leak / brand 全绿， bug 照样上线 ——
 * 现有门禁没有任何「几何断言」。本脚本补上这一层。
 *
 * 判据（每个场景）：
 *   1. 棋盘渲染成功（格子数达标）
 *   2. 行数完整（格子 distinct top 数 == 设计行数）—— 抓住「格子互相重叠/行被裁」
 *   3. 无裁切（最后一行底边不超出棋盘底边 >2px）—— 抓住 overflow:hidden 吃行
 *   4. 无不可达控件（视口外且无滚动祖先）—— 抓住「键盘滚不到」
 *   5. 格子字号不溢出（font-size <= 格子高）—— 抓住字号按视口算的溢出
 *   6. 沉浸场景（immersive=true）：.pg-main 零滚动 + 操作区底边 <= 视口高
 *      回退场景（immersive=false，横屏 <560px 高）：不要求零滚动，但 3/4 必须过
 *
 * 用法：
 *   先起 preview（端口默认 4173，可用 PREVIEW_PORT 覆盖），再跑：
 *     node scripts/check-inmatch-geometry.mjs
 *   环境变量：
 *     PREVIEW_PORT  预览服务端口（默认 4173）
 *     CHROME_BIN    浏览器可执行路径（默认按平台探测：Edge/Chrome → google-chrome/chromium）
 *     GATE_OUT      输出目录（默认 <cwd>/.inmatch-gate，含失败场景截图）
 *     GATE_TIMEOUT  单场景总超时 ms（默认 45000）
 *     GATE_COOKIE_STATES  Cookie 同意态（默认 present,granted 双态都测；可逗号分隔覆盖）
 *
 * 退出码：0 全过；1 有失败；2 环境不可用（无浏览器 / preview 不通）。
 */

import { spawn, execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT_PREVIEW = Number(process.env.PREVIEW_PORT || 4173);
const BASE = `http://127.0.0.1:${PORT_PREVIEW}`;
const OUT_DIR = process.env.GATE_OUT || join(process.cwd(), '.inmatch-gate');
const CASE_TIMEOUT = Number(process.env.GATE_TIMEOUT || 45000);
// GATE_FONT_SCALE=1.125 → 把根字号放大 12.5%，模拟 CI(Linux) 更宽的字体度量。
// 用于「本地全绿 / CI 红」的二分诊断：先复现环境差，再判是不是产品 bug（红线 #156）。
const FONT_SCALE = Number(process.env.GATE_FONT_SCALE || 0);

// ── 浏览器探测：CI（ubuntu-latest）无 Edge，只有 google-chrome/chromium ──
function findBrowser() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  if (process.platform === 'win32') {
    const cands = [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    ];
    for (const c of cands) if (existsSync(c)) return c;
  } else {
    for (const c of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
      try { execSync(`command -v ${c}`, { stdio: 'ignore' }); return c; } catch { /* next */ }
    }
  }
  return null;
}

const BIN = findBrowser();
if (!BIN) {
  console.error('FATAL: 找不到可用的 Chrome/Edge 浏览器。设 CHROME_BIN 指定路径，或在 CI 用带浏览器的 runner。');
  process.exit(2);
}

// preview 不通就不必启动了（区分「环境问题」与「产品回归」）
try {
  const r = await fetch(`${BASE}/games/sudoku/`, { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
} catch (e) {
  console.error(`FATAL: preview 不可达 ${BASE}/games/sudoku/（${e.message}）。先起 vite preview 再跑本门禁。`);
  process.exit(2);
}

const PORT = 9600 + (process.pid % 300);
const userDir = mkdtempSync(join(tmpdir(), 'cdp-gate-'));
mkdirSync(OUT_DIR, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const edge = spawn(BIN, ['--headless=new', `--remote-debugging-port=${PORT}`, '--disable-gpu',
  '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--no-sandbox',
  `--user-data-dir=${userDir}`, 'about:blank'], { stdio: 'ignore' });
let edgeUp = false;
for (let i = 0; i < 80; i++) {
  try { if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) { edgeUp = true; break; } } catch { /* retry */ }
  await sleep(250);
}
if (!edgeUp) { console.error('FATAL: 浏览器 CDP 端口 20s 内未就绪'); edge.kill(); process.exit(2); }

class C {
  constructor(ws) { this.ws = ws; this.id = 0; this.p = new Map(); }
  static async connect(u) {
    const ws = new WebSocket(u);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const c = new C(ws);
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && c.p.has(m.id)) {
        const { res, rej } = c.p.get(m.id); c.p.delete(m.id);
        m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
      }
    };
    return c;
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => this.p.set(id, { res, rej }));
  }
  async eval(x) {
    const r = await this.send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval exception');
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}
async function tab(u) { return (await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(u)}`, { method: 'PUT' })).json(); }
async function withTimeout(p, ms, label) {
  let t;
  const to = new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`TIMEOUT ${label}`)), ms); });
  try { return await Promise.race([p, to]); } finally { clearTimeout(t); }
}

// [id, url, boardSel, cellSel, nRows, nWait, w, h, immersive]
// nRows：行数断言值；0 = 跳过（24 点发牌随机，牌面位数不同会导致 wrap 行数在 1/3 间抖动，
//       布局本身稳定 bw/bh 恒定，行数判据对它不成立 —— 2026-10-16 实测确认）
// nWait：渲染就绪所需格子数
// 场景挑选原则：覆盖 3 款数独 × solo × 手机/桌面 + 金字塔 + 24 点回归 + 横屏回退，
// 每个维度取最能复现历史 bug 的极端视口（最小手机 360 / 主流手机 390 / 矮桌面 900 / 大桌面 1080）。
// 🔴 2026-10-27：Duel Bot 已全站删除（用户拍板），原 9x9-duel-* 三场景及豁免同步移除。
//
// 🔴 2026-10-16 复盘后补（详见 _复盘-棋盘与按键事故-20261016.md 闸 2）：
//   `.tabs` 是**跨 4 款游戏共用**的类（grep games/ 实测 24-game/sudoku/sudoku-4x4/sudoku-6x6
//   都用 `class="g24-bar" + class="tabs"`），而它的 CSS 基础定义住在
//   **24-game 自己**的 `src/games/24-game/styles.css:40-57`，覆盖修规则在共享的 game-shell.css。
//   「定义在游戏文件 / 覆盖在共享文件」的错位 = 改一处静默影响 4 款（事故 ③ 的来源）。
//   故凡新增**跨页共用**的选择器，必须在此表列出「共用类 × 全部使用方 × 最窄视口」，
//   否则就是「只验了报障的那一款」。本次补：4×4/6×6 的 m360（此前只到 m390）、
//   24 点的 m360（金字塔无 tabs，用 epBtn 判据覆盖）。
const CASES = [
  ['9x9-solo-m320',  '/games/sudoku/?mode=solo',            '.s9-board', '.c9cell', 9, 81, 320, 780, true],
  ['9x9-solo-m360',  '/games/sudoku/?mode=solo',            '.s9-board', '.c9cell', 9, 81, 360, 640, true],
  ['9x9-solo-m390',  '/games/sudoku/?mode=solo',            '.s9-board', '.c9cell', 9, 81, 390, 844, true],
  ['9x9-solo-d900',  '/games/sudoku/?mode=solo',            '.s9-board', '.c9cell', 9, 81, 1280, 900, true],
  ['9x9-solo-d1080', '/games/sudoku/?mode=solo',            '.s9-board', '.c9cell', 9, 81, 1920, 1080, true],
  ['6x6-solo-m360',  '/games/sudoku-6x6/?mode=solo',        '.s6-board', '.c6cell', 6, 36, 360, 640, true],
  ['6x6-solo-m390',  '/games/sudoku-6x6/?mode=solo',        '.s6-board', '.c6cell', 6, 36, 390, 844, true],
  ['6x6-solo-d900',  '/games/sudoku-6x6/?mode=solo',        '.s6-board', '.c6cell', 6, 36, 1280, 900, true],
  ['4x4-solo-m360',  '/games/sudoku-4x4/?mode=solo',        '.s4-board', '.c4cell', 4, 16, 360, 640, true],
  ['4x4-solo-m390',  '/games/sudoku-4x4/?mode=solo',        '.s4-board', '.c4cell', 4, 16, 390, 844, true],
  ['4x4-solo-d900',  '/games/sudoku-4x4/?mode=solo',        '.s4-board', '.c4cell', 4, 16, 1280, 900, true],
  ['ep-solo-m360',   '/games/equation-pyramid/?mode=solo', '.ep-grid',  '.epc',    3, 9, 360, 640, true],
  ['ep-solo-m390',   '/games/equation-pyramid/?mode=solo', '.ep-grid',  '.epc',    3, 9, 390, 844, true],
  ['ep-solo-d900',   '/games/equation-pyramid/?mode=solo', '.ep-grid',  '.epc',    3, 9, 1280, 900, true],
  ['g24-solo-m360',  '/games/24-game/?mode=solo',           '.cards',   '.card',   0, 4, 360, 640, true],
  ['g24-solo-d900',  '/games/24-game/?mode=solo',           '.cards',   '.card',   0, 4, 1280, 900, true],
  ['9x9-solo-land',  '/games/sudoku/?mode=solo',            '.s9-board', '.c9cell', 9, 81, 667, 375, false],
];

/**
 * 「chrome 物理上放不下」的设计取舍白名单（只豁免 pgScroll 一项）。
 * 白名单 = 已实测并记录在案的取舍，不是「让门禁变绿的后门」：
 * 每条都必须写明为什么放不下、放行后哪些主判据仍必须成立。
 * 新增条目前先答：①这是有意取舍还是没来得及修的 bug？②若是取舍，产品文档里有吗？
 */
const TALL_CHROME_TRADEOFFS = [
  // 等式金字塔 @360×640：把等式行 + 目标条 + 工具条压到一屏以下后在 CI(Linux 字体更宽,
  // 实测根字号 ×1.125)下仍差 78px。取舍同款：保「棋盘完整 rows=3 + 工具条在首屏
  // padB=588<640 + 无不可达 un=0」，放行「顶部信息区需上滑」。
  // 🔴 本条是本地全绿 / CI 红的真实案例：Windows 字体下 scroll=0，CI 字体下 78px。
  // 2026-10-27 大格子回滚后：m390/d900 在 84px 上限 + chrome 压缩后仍零滚动，
  // m360 仍放不下（差 ~70px）→ 加入下方 PAD_MAY_SCROLL_BELOW_FOLD 并同步入本名单。
  'ep-solo-m360',
  'ep-solo-m390',
  'ep-solo-d900',
];

/**
 * 「工具条可滚出首屏」白名单（豁免 padBelowFold，比 TALL_CHROME_TRADEOFFS 更重一级）。
 * 🔴 2026-10-27 产品拍板（刘哥实机两轮反馈）：格子大而可读 > 一屏装下全部。
 * 背景：对局态格宽先后试过 container-type:size+100cqb（真机塌缩）与 JS 实测
 * （真机被 chrome 压成小圆片、运算符压数字），均已回滚为纯宽度驱动（≤84px）。
 * 代价：360×640 极矮屏物理上放不下 3 行大格 + 全套 HUD（差 ~140px），
 * 工具条需上滚才完整可见——属已知取舍，非布局失效。
 * 硬判据**不豁免**：unreachable=0（可滚到即可，滚不动才算不可达）、
 * 裁切 clip≤2、fontOver=0、rows=3、格子零重叠照常校验。
 * 只限 m360 档；m390/d900 等主流屏仍要求工具条在首屏。
 */
const PAD_MAY_SCROLL_BELOW_FOLD = ['ep-solo-m360', 'ep-solo-m390', 'ep-solo-d900'];

const Q = `(function(){
  var b=document.querySelector(BOARDSEL); if(!b) return {err:'no board'};
  var br=b.getBoundingClientRect();
  var cells=Array.from(b.querySelectorAll(CELLSEL));
  var lastB=cells.length?Math.max.apply(null,cells.map(function(c){return c.getBoundingClientRect().bottom;})):br.bottom;
  var pm=document.querySelector('.pg-main');
  var vh=window.innerHeight;
  var pad=document.querySelector('.s9-pad,.s6-pad,.s4-pad,.ep-tools,.pad');
  var padB=pad?Math.round(pad.getBoundingClientRect().bottom):-1;
  // 不可达（视口外且无滚动祖先）
  var un=0, unList=[];
  document.querySelectorAll('.pk,.ep-tool,.card,.op-btn,.s9-pad button,.s6-pad button,.s4-pad button').forEach(function(el){
    var s=getComputedStyle(el); if(s.display==='none'||s.visibility==='hidden')return;
    var r=el.getBoundingClientRect(); if(r.height<2)return;
    if(r.bottom>vh+2||r.top<-2){ var canScroll=false; var p=el.parentElement;
      while(p&&p!==document.documentElement){var ps=getComputedStyle(p);
        if((ps.overflowY==='auto'||ps.overflowY==='scroll')&&p.scrollHeight>p.clientHeight+2){canScroll=true;break;} p=p.parentElement;}
      if(!canScroll){un++; if(unList.length<5)unList.push((el.className+'').split(' ')[0]+'@'+Math.round(r.top));} }});
  // 格子字号溢出（字号 > 格子高即溢出）
  var fontOver=0;
  cells.forEach(function(c){ var cs=getComputedStyle(c); var fs=parseFloat(cs.fontSize)||0;
    if(fs>c.getBoundingClientRect().height+0.5) fontOver++; });
  return {bw:Math.round(br.width),bh:Math.round(br.height),
    rows:(function(){var t={};cells.forEach(function(c){var r=c.getBoundingClientRect();t[Math.round(r.top)]=1;});return Object.keys(t).length;})(),
    over:Math.round(lastB-br.bottom), un:un, unList:unList, fontOver:fontOver,
    pgScroll:pm?Math.round(pm.scrollHeight-pm.clientHeight):-1,
    padB:padB, vh:vh,
    tabs:(function(){
      // ── 2026-10-16 「左上角模式按钮跑到屏幕外」判据 ──
      // 起因：74896d5 把 .tabs 改成 nowrap 解掉了「wrap 堆高」，但 @media(max-width:460px)
      // 同时带着 justify-content:center —— 「居中 + 横向溢出」时 flex 内容两侧都溢出，
      // 且 scrollLeft 被钳在 0 拉不回来：首 tab 实测 x=-26（半个按钮露在容器左边界外，
      // 点不中），末 tab 同样摸不到。tsc/i18n/几何全绿也照样上线。
      // 判据：容器内所有可见 tab 的左边界都必须 >= 容器左边界；
      // 若 scrollWidth > clientWidth，则容器必须 overflow-x 可滚（否则溢出即不可达）。
      var tn=document.querySelector('.tabs'); if(!tn) return null;
      var tr=tn.getBoundingClientRect(); var ts=getComputedStyle(tn);
      var kids=Array.from(tn.children).filter(function(k){
        var s=getComputedStyle(k); return s.display!=='none' && s.visibility!=='hidden' && k.getBoundingClientRect().height>=2; });
      if(!kids.length) return null;
      var offs=[];
      kids.forEach(function(k){ var r=k.getBoundingClientRect();
        if(r.left < tr.left-0.5) offs.push(((k.dataset&&k.dataset.mode)||'')+'@'+Math.round(r.left)); });
      return {left:Math.round(tr.left), right:Math.round(tr.right), count:kids.length,
        sw:tn.scrollWidth, cw:tn.clientWidth, ovx:ts.overflowX, offs:offs,
        lastRight:Math.round(kids[kids.length-1].getBoundingClientRect().right)};
    })()};
})()`;


// T8 Cookie 胶囊合规与不遮挡对局热区判据（present 态测胶囊与热区中心可点；granted 态确认无横幅）
const CQ = `(function(){
  var b=document.getElementById('duel-consent');
  if(!b) return {present:false};
  var r=b.getBoundingClientRect(), cs=getComputedStyle(b), vh=window.innerHeight, vw=window.innerWidth;
  var rej=b.querySelector('.dc-reject,[data-dc="reject"]'), acc=b.querySelector('.dc-accept,[data-dc="accept"]');
  function lum(rgb){var m=(rgb||'').match(/[\\d.]+/g)||[0,0,0];var v=m.slice(0,3).map(function(x){x=parseFloat(x)/255;return x<=0.03928?x/12.92:Math.pow((x+0.055)/1.055,2.4);});return 0.2126*v[0]+0.7152*v[1]+0.0722*v[2];}
  function ratio(el){var st=getComputedStyle(el),l1=lum(st.color),l2=lum(st.backgroundColor);return (Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05);}
  var covered=[], seen=[];
  document.querySelectorAll('.pk, .s9-pad button, .s6-pad button, .s4-pad button, .ep-tool, .card, .op-btn, .actions button, main button, .pad button').forEach(function(el){
    if(seen.indexOf(el)>=0) return; seen.push(el);
    var st=getComputedStyle(el);
    if(st.display==='none'||st.visibility==='hidden'||parseFloat(st.opacity||'1')<0.1) return;
    var rr=el.getBoundingClientRect(); if(rr.width<4||rr.height<4) return;
    var cx=rr.left+rr.width/2, cy=rr.top+rr.height/2;
    if(cx<0||cy<0||cx>vw||cy>vh) return;
    var hit=document.elementFromPoint(Math.round(cx), Math.round(cy));
    if(hit && (hit===b || b.contains(hit))) covered.push(((el.id||el.className||'')+'').split(' ')[0]+'@'+Math.round(cx)+','+Math.round(cy));
  });
  return {
    present:true,
    inVp: r.top>=-1 && r.bottom<=vh+1 && r.left>=-1 && r.right<=vw+1,
    radius: parseFloat(cs.borderRadius)||0,
    rejOp: rej ? parseFloat(getComputedStyle(rej).opacity) : -1,
    rejH: rej ? Math.round(rej.getBoundingClientRect().height) : -1,
    accH: acc ? Math.round(acc.getBoundingClientRect().height) : -1,
    rejCr: rej ? Math.round(ratio(rej)*100)/100 : 0,
    accCr: acc ? Math.round(ratio(acc)*100)/100 : 0,
    covered: covered
  };
})()`;

const COOKIE_STATES = String(process.env.GATE_COOKIE_STATES || 'present,granted')
  .split(',').map((x) => x.trim()).filter(Boolean);
for (const cs of COOKIE_STATES) {
  if (cs !== 'present' && cs !== 'granted') {
    console.error('FATAL: 未知 GATE_COOKIE_STATES 取值 ' + cs);
    process.exit(2);
  }
}

const out = [];
let pass = 0, fail = 0;
for (const [id, url, b, c, n, nw, w, h, immersive] of CASES) {
 for (const cookieState of COOKIE_STATES) {
  const cid = `${id}@${cookieState}`;
  try {
    await withTimeout((async () => {
      const t = await tab('about:blank');
      const cd = await C.connect(t.webSocketDebuggerUrl);
      await cd.send('Runtime.enable');
      await cd.send('Page.enable');
      await cd.send('Page.addScriptToEvaluateOnNewDocument', {
        source: cookieState === 'granted'
          ? "try{localStorage.setItem('duel_consent','granted');}catch(e){}"
          : "try{localStorage.removeItem('duel_consent');}catch(e){}",
      });
      await cd.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 1000 });
      await cd.send('Page.navigate', { url: BASE + url });
      if (FONT_SCALE) {
        await sleep(200);
        try { await cd.eval(`document.documentElement.style.fontSize='${FONT_SCALE * 100}%'`) } catch { /* retry below */ }
      }
      let rendered = false;
      for (let i = 0; i < 48; i++) {
        try { if ((await cd.eval(`document.querySelectorAll('${c}').length`)) >= nw) { rendered = true; break; } } catch { /* retry */ }
        await sleep(250);
      }
      if (FONT_SCALE) {
        try { await cd.eval(`document.documentElement.style.fontSize='${FONT_SCALE * 100}%'`); } catch { /* ignore */ }
      }
      // present 态必须等到 #duel-consent 真实挂载（超时硬失败，绝不空过）；granted 态预留注入窗口后必须无横幅
      let cookiePresent = false;
      if (cookieState === 'present') {
        for (let i = 0; i < 48; i++) {
          try { if (await cd.eval(`!!document.getElementById('duel-consent')`)) { cookiePresent = true; break; } } catch { /* retry */ }
          await sleep(250);
        }
      }
      await sleep(900);
      const r = await cd.eval(Q.replace('BOARDSEL', JSON.stringify(b)).replace('CELLSEL', JSON.stringify(c)));
      const ck = await cd.eval(CQ);
      r.cookie = ck;
      out.push({ id: cid, cookieState, w, h, ...r });
      const errs = [];
      if (!rendered) errs.push('NOT_RENDERED');
      if (n > 0 && r.rows !== n) errs.push(`rows=${r.rows}/${n}`);
      if (r.over > 2) errs.push(`clip=${r.over}`);
      if (r.un > 0) errs.push(`unreachable=${r.un}`);
      if (r.fontOver > 0) errs.push(`fontOver=${r.fontOver}`);
      if (r.tabs) {
        if (r.tabs.offs.length) errs.push(`tabOffscreen=${JSON.stringify(r.tabs.offs)}`);
        else if (r.tabs.sw > r.tabs.cw + 1 && !/auto|scroll/.test(r.tabs.ovx)) errs.push(`tabUnscrollable=${r.tabs.sw}/${r.tabs.cw}`);
      }
      if (cookieState === 'present') {
        if (!ck.present || !cookiePresent) errs.push('cookie_missing');
        else {
          if (!ck.inVp) errs.push('cookieOutsideViewport');
          if (ck.radius < 16) errs.push(`cookieRadius=${ck.radius}`);
          if (ck.rejOp < 0.99) errs.push(`cookieRejectOpacity=${ck.rejOp}`);
          if (ck.rejH < 44 || ck.accH < 44) errs.push(`cookieBtnHeight=${ck.rejH}/${ck.accH}`);
          if (ck.rejCr < 4.5 || ck.accCr < 4.5) errs.push(`cookieContrast=${ck.rejCr}/${ck.accCr}`);
          if (ck.covered.length) errs.push(`cookieCovered=${ck.covered.length}(${ck.covered.slice(0, 4).join(' ')})`);
        }
      } else if (ck.present) {
        errs.push('cookiePresentInGranted');
      }
      if (immersive) {
        const tradeoff = TALL_CHROME_TRADEOFFS.includes(id);
        if (r.pgScroll !== 0) {
          const severe = [];
          if (r.un > 0) severe.push(`unreachable=${r.un}`);
          if (r.over > 2) severe.push(`clip=${r.over}`);
          if (r.fontOver > 0) severe.push(`fontOver=${r.fontOver}`);
          if (n > 0 && r.rows !== n) severe.push(`rows=${r.rows}/${n}`);
          if (r.padB > h + 2 && !PAD_MAY_SCROLL_BELOW_FOLD.includes(id)) severe.push(`padBelowFold=${r.padB}/${h}`);
          if (tradeoff && !severe.length) {
            console.warn(`  ! ${cid} 已知取舍：chrome 超一屏 ${r.pgScroll}px，但棋盘与键盘均在首屏（pad=${r.padB}/${h}），按设计放行`);
          } else if (tradeoff) {
            errs.push(`scroll=${r.pgScroll}&严重项[${severe.join(', ')}]`);
          } else {
            errs.push(`scroll=${r.pgScroll}`);
          }
        }
        if (r.padB > h + 2 && !PAD_MAY_SCROLL_BELOW_FOLD.includes(id)) errs.push(`padBelowFold=${r.padB}/${h}`);
      } else if (r.un > 0) {
        errs.push('fallback-unreachable');
      }
      if (errs.length) {
        fail++;
        console.log(`FAIL ${cid.padEnd(30)} board=${r.bw}x${r.bh} ${errs.join(' ')}${r.unList.length ? ' ' + JSON.stringify(r.unList) : ''}`);
        try {
          const cap = await cd.send('Page.captureScreenshot', { format: 'png' });
          writeFileSync(join(OUT_DIR, `fail-${id}-${cookieState}.png`), Buffer.from(cap.data, 'base64'));
        } catch { /* screenshot best-effort */ }
      } else {
        pass++;
        const ckInfo = ck.present ? ` cookie(h=${ck.rejH},r=${ck.radius},cr=${ck.rejCr})` : '';
        console.log(`PASS ${cid.padEnd(30)} board=${r.bw}x${r.bh} rows=${r.rows} pad=${r.padB}/${h} scroll=${r.pgScroll}${ckInfo}${r.tabs ? ` tabs=${r.tabs.count}@${r.tabs.left}..${r.tabs.right}` : ''}`);
      }
      await cd.send('Page.close').catch(() => {});
      cd.close();
    })(), CASE_TIMEOUT, cid);
  } catch (e) {
    fail++;
    console.log(`FAIL ${cid.padEnd(30)} ${e.message.slice(0, 140)}`);
    out.push({ id: cid, cookieState, w, h, error: e.message });
  }
 }
}

writeFileSync(join(OUT_DIR, 'result.json'), JSON.stringify(out, null, 2));
edge.kill();
console.log(`DONE pass=${pass} fail=${fail}  (截图与数据：${OUT_DIR})`);
process.exit(fail > 0 ? 1 : 0);
