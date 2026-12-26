import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createMatchPollLoop } from '../src/games/_shared/match-poll-loop.ts';

function makeEnv() {
  const state = { now: 0 };
  let nextId = 1;
  const timers = new Map();
  const docListeners = new Map();
  const doc = {
    hidden: false,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (docListeners.has(type)) docListeners.get(type).delete(fn);
    },
  };
  const env = {
    doc,
    state,
    advance(ms) { state.now += ms; },
    setNow(v) { clock = v; },
    fireTimer() {
      for (const cb of [...timers.values()]) cb();
    },
    async flush() { await new Promise((r) => setImmediate(r)); },
    emitVisibility() { for (const fn of [...(docListeners.get('visibilitychange') || [])]) fn(); },
    activeTimers() { return timers.size; },
    listenerCount() { return docListeners.get('visibilitychange') ? docListeners.get('visibilitychange').size : 0; },
    setIntervalFn(cb) { const id = nextId++; timers.set(id, cb); return id; },
    clearIntervalFn(id) { timers.delete(id); },
  };
  return env;
}

test('B12 轮询：可见时每 2.5s 轮询一次；隐藏时跳过网络请求但保持 30s 墙钟超时', async () => {
  const e = makeEnv();
  let polls = 0, timeouts = 0;
  const h = createMatchPollLoop({
    intervalMs: 2500,
    maxDurationMs: 30000,
    doc: e.doc,
    now: () => e.state.now,
    setIntervalFn: e.setIntervalFn,
    clearIntervalFn: e.clearIntervalFn,
    onPoll: async () => { polls++; return false; },
    onTimeout: () => { timeouts++; },
  });
  assert.equal(e.listenerCount(), 1);

  e.advance(2500); e.fireTimer(); await e.flush();
  assert.equal(polls, 1);

  // 进入后台 20s：任意多次 tick 都不发请求
  e.doc.hidden = true;
  for (let i = 0; i < 8; i++) { e.advance(2500); e.fireTimer(); }
  await e.flush();
  assert.equal(polls, 1);
  assert.equal(timeouts, 0);

  // 累计 27.5s（仍隐藏），再前进 3s 到 30.5s：触发超时且零新增请求
  e.advance(7500); e.fireTimer(); await e.flush(); // 累计 30s，未超过 >
  assert.equal(timeouts, 0);
  e.advance(1); e.fireTimer(); await e.flush();    // 30.001s > 30s，触发超时
  assert.equal(timeouts, 1);
  assert.equal(polls, 1);
  assert.equal(e.activeTimers(), 0);
  assert.equal(e.listenerCount(), 0);
  h.stop();
});

test('B12 轮询：回到前台立即补一次轮询；onPoll 返回 true 后停止且不再触发', async () => {
  const e = makeEnv();
  let polls = 0;
  createMatchPollLoop({
    doc: e.doc,
    now: () => e.state.now,
    setIntervalFn: e.setIntervalFn,
    clearIntervalFn: e.clearIntervalFn,
    onPoll: async () => { polls++; return polls >= 2; },
    onTimeout: () => { throw new Error('should not timeout'); },
  });
  e.doc.hidden = true;
  e.advance(2500); e.fireTimer(); await e.flush();
  assert.equal(polls, 0);

  e.doc.hidden = false;
  e.emitVisibility();
  await e.flush();
  assert.equal(polls, 1);

  e.advance(2500); e.fireTimer(); await e.flush();
  assert.equal(polls, 2);
  assert.equal(e.activeTimers(), 0);

  // 事件监听已移除，再发 visibilitychange 不再触发
  e.emitVisibility();
  await e.flush();
  assert.equal(polls, 2);
});

test('B12 轮询：慢请求 inFlight 防重入，stop() 幂等，onInactive 由外部状态触发', async () => {
  const e = makeEnv();
  let release;
  let active = true, calls = 0, inactiveCalls = 0, timeouts = 0;
  const h = createMatchPollLoop({
    doc: e.doc,
    now: () => e.state.now,
    setIntervalFn: e.setIntervalFn,
    clearIntervalFn: e.clearIntervalFn,
    isActive: () => active,
    onInactive: () => { inactiveCalls++; },
    onPoll: () => { calls++; return new Promise((r) => { release = () => r(false); }); },
    onTimeout: () => { timeouts++; },
  });

  e.advance(2500); e.fireTimer();
  await e.flush();
  assert.equal(calls, 1);
  // 上一个请求未返回，tick 不重叠
  e.advance(2500); e.fireTimer();
  e.emitVisibility();
  await e.flush();
  assert.equal(calls, 1);

  release();
  await e.flush();

  // 外部状态失效（如 matchId 被清空）
  active = false;
  e.advance(2500); e.fireTimer();
  await e.flush();
  assert.equal(inactiveCalls, 1);
  assert.equal(e.activeTimers(), 0);

  h.stop(); h.stop();
  assert.equal(timeouts, 0);
});

function parseBlocks(text) {
  const out = [];
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      cur = { path: line.trim(), lines: [] };
      out.push(cur);
    } else if (cur) cur.lines.push(line.trim());
  }
  return out;
}

test('B12 _headers：HTML 路由为 SWR 60s+300s，非 HTML 静态文件与 SW 缓存策略不被误伤', () => {
  const raw = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8');
  const blocks = parseBlocks(raw);
  const swr = 'Cache-Control: public, max-age=60, stale-while-revalidate=300';
  for (const p of ['/', '/*.html', '/daily/', '/me/', '/shop/', '/worksheets/', '/games/*', '/about/', '/join/', '/privacy/', '/terms/']) {
    const b = blocks.find((x) => x.path === p);
    assert.ok(b, 'missing block ' + p);
    const joined = b.lines.join('\n');
    assert.ok(b.lines.includes('! Cache-Control'), p + ' 缺少 ! Cache-Control');
    assert.ok(b.lines.includes(swr), p + ' 缺少 SWR 值');
    assert.ok(!joined.includes('no-store') && !joined.includes('Pragma') && !joined.includes('Expires:'), p + ' 残留禁缓存头');
  }

  // qrcode.min.js 覆盖必须出现在 /games/* 之后
  const idxGlob = blocks.findIndex((x) => x.path === '/games/*');
  const idxQr = blocks.findIndex((x) => x.path === '/games/24-game/qrcode.min.js');
  assert.ok(idxGlob >= 0 && idxQr > idxGlob, 'qrcode.min.js 覆盖必须位于 /games/* 之后');
  assert.ok(blocks[idxQr].lines.includes('Cache-Control: public, max-age=86400, stale-while-revalidate=86400'));

  // 确认 public/games 下除 qrcode.min.js 外无其他非 HTML 文件
  const base = new URL('../public/games/', import.meta.url);
  const gamesFiles = readdirSync(base, { recursive: true })
    .map(String)
    .map((f) => f.replace(/\\/g, '/'))
    .filter((f) => statSync(new URL('./' + f, base)).isFile() && !f.endsWith('.html'));
  assert.deepEqual(gamesFiles, ['24-game/qrcode.min.js']);

  // SW、i18n、hash 资产保持原策略
  assert.ok(blocks.find((x) => x.path === '/sw.js').lines.includes('Cache-Control: no-cache, must-revalidate'));
  assert.ok(blocks.find((x) => x.path === '/assets/*').lines.includes('Cache-Control: public, max-age=31536000, immutable'));
  assert.ok(!blocks.some((x) => x.path === '/*' && x.lines.some((l) => l.startsWith('Cache-Control'))), '严禁在 /* 上设置 Cache-Control');
});
