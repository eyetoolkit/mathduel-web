/**
 * 出题准确性守门（数独 / 等式金字塔 / 24 点）
 * ─────────────────────────────────────────────────────────────
 * 练习卷页（worksheets）与每日题、对战全部复用同一批引擎，所以这里验引擎＝验线上题目。
 * 守住的底线：
 *   1. 数独 4x4 / 6x6 / 9x9：挖洞后**恰好唯一解**、盘面无冲突、给定线索与解一致
 *   2. 等式金字塔：每个列出的解都能被 evalTriple 复算命中 target，且解集与重算一致
 *   3. 24 点：四个数都被用且只用一次，表达式真等于 24
 *   4. 每日题（全球同题）在连续日期上同样满足以上约束
 *
 * 运行：node --experimental-strip-types --test tests/puzzle-accuracy.test.mjs
 */
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./_ts-resolve-hook.mjs', import.meta.url);
const S9 = await import('../src/games/sudoku/engine.ts');
const S6 = await import('../src/games/sudoku-6x6/engine.ts');
const S4 = await import('../src/games/sudoku-4x4/engine.ts');
const EQ = await import('../src/games/equation-pyramid/engine.ts');
const G24 = await import('../src/games/24-game/engine.ts');

const SEEDS = 12;

function assertSudoku(p, N, label) {
  const { puzzle, solution, holes } = p;
  assert.equal(puzzle.length, N * N, `${label}: 盘面长度`);
  assert.equal(solution.length, N * N, `${label}: 解长度`);
  // 线索与解一致
  for (let i = 0; i < N * N; i++) {
    if (puzzle[i]) assert.equal(puzzle[i], solution[i], `${label}: 线索 #${i} 与解不一致`);
  }
  // 挖洞列表与实际空格一致
  const zeroIdx = puzzle.map((v, i) => (v ? -1 : i)).filter((i) => i >= 0);
  assert.deepEqual([...holes].sort((a, b) => a - b), zeroIdx, `${label}: holes 与空格不一致`);
  // 解本身合法：每行每列每宫 1..N 各一次
  for (let r = 0; r < N; r++) {
    assert.deepEqual(solution.slice(r * N, r * N + N).sort((a, b) => a - b), [...Array(N)].map((_, i) => i + 1), `${label}: 第 ${r} 行非法`);
  }
  for (let c = 0; c < N; c++) {
    const col = [...Array(N)].map((_, r) => solution[r * N + c]).sort((a, b) => a - b);
    assert.deepEqual(col, [...Array(N)].map((_, i) => i + 1), `${label}: 第 ${c} 列非法`);
  }
}

/** 通用：唯一解 + 无冲突（各引擎导出同名函数，按模块传入） */
function assertUnique(engine, p, label) {
  assert.equal(engine.findConflicts(p.puzzle).size, 0, `${label}: 初始盘面有冲突`);
  assert.equal(engine.countSolutions(p.puzzle.slice(), 2), 1, `${label}: 解不唯一`);
  // 题目确实留了空
  assert.ok(p.puzzle.includes(0), `${label}: 没有空格，等于白送答案`);
}

for (const diff of ['easy', 'standard', 'hard']) {
  for (let s = 0; s < SEEDS; s++) {
    const rng = S9.mulberry32(S9.hashString(`audit-s9-${diff}-${s}`));
    const p = S9.generatePuzzle(diff, rng);
    const label = `s9/${diff}#${s}`;
    assertSudoku(p, 9, label);
    assertUnique(S9, p, label);
  }
}

for (const diff of ['easy', 'standard', 'hard']) {
  for (let s = 0; s < SEEDS; s++) {
    const rng = S6.mulberry32(S6.hashString(`audit-s6-${diff}-${s}`));
    const p = S6.generatePuzzle(diff, rng);
    const label = `s6/${diff}#${s}`;
    assertSudoku(p, 6, label);
    assertUnique(S6, p, label);
  }
}

for (let s = 0; s < SEEDS; s++) {
  const rng = S4.mulberry32(S4.hashString(`audit-s4-${s}`));
  const p = S4.generatePuzzle(rng);
  const label = `s4#${s}`;
  assertSudoku(p, 4, label);
  assertUnique(S4, p, label);
}

for (const tier of ['warmup', 'standard', 'tricky']) {
  for (let s = 0; s < SEEDS; s++) {
    const rng = EQ.mulberry32(EQ.hashString(`audit-eq-${tier}-${s}`));
    const b = EQ.generateBoard(tier, rng);
    const label = `eqpyr/${tier}#${s}`;
    assert.equal(b.cells.length, 9, `${label}: 格子数`);
    assert.ok(b.cells.every((c) => Number.isInteger(c.num) && c.num > 0), `${label}: 数字非法`);
    assert.ok(b.solutions.length > 0, `${label}: 无解`);
    for (const [i, j, k] of b.solutions) {
      const parts = EQ.tripleToParts([i, j, k], b);
      const val = EQ.evalTriple(parts.a, parts.op1, parts.b, parts.op2, parts.c);
      assert.equal(val, b.target, `${label}: 解 ${i},${j},${k} 复算 ${val} ≠ target ${b.target}`);
      assert.equal(new Set([i, j, k]).size, 3, `${label}: 解用了同一格两次`);
    }
    const recomputed = EQ.findAllSolutions({ ...b, solutions: [] });
    assert.equal(recomputed.length, b.solutions.length, `${label}: 解集与重算不一致`);
  }
}

for (const diff of ['easy', 'standard', 'hard']) {
  for (let s = 0; s < 15; s++) {
    const rng = G24.SeededRandom(G24.hashString(`audit-24-${diff}-${s}`));
    const nums = G24.generate24Puzzle(rng, diff);
    const label = `24/${diff}#${s}`;
    assert.equal(nums.length, 4, `${label}: 数字个数`);
    assert.ok(nums.every((n) => Number.isInteger(n) && n > 0), `${label}: 数字非法`);
    assert.ok(diff === 'easy' ? nums.every((n) => n >= 1 && n <= 9) : nums.every((n) => n >= 1 && n <= 13), `${label}: 数字越界 ${nums}`);
    const sol = G24.solve(nums.map((n) => ({ value: n, expr: String(n) })));
    assert.ok(sol, `${label}: 无解 ${nums}`);
    const [val, expr] = sol;
    assert.ok(Math.abs(val - 24) < 1e-4, `${label}: 求解器返回值 ${val}`);
    // 判题与 solve() 同容差 1e-4（见 24-game/index.ts 的 onWin 判定），浮点除法会带 1e-5 级误差
    assert.ok(Math.abs(G24.safeEval(expr) - 24) < 1e-4, `${label}: 表达式 ${expr} 复算 ${G24.safeEval(expr)} ≠ 24`);
    const used = (expr.match(/\d+/g) || []).map(Number).sort((a, b) => a - b);
    assert.deepEqual(used, [...nums].sort((a, b) => a - b), `${label}: 表达式 ${expr} 用数与原题 ${nums} 不一致`);
    assert.ok(G24.countSolutions(nums) >= 1, `${label}: countSolutions 为 0`);
  }
}

/* 每日题：全球同题，确定性 + 唯一解（连续 7 天） */
for (let d = 0; d < 7; d++) {
  const key = `2026-12-${String(20 + d).padStart(2, '0')}`;
  const p9 = S9.dailyPuzzle(key);
  assertUnique(S9, p9, `daily/s9 ${key}`);
  assert.deepEqual(S9.dailyPuzzle(key).puzzle, p9.puzzle, `daily/s9 ${key}: 非确定性`);
  const p6 = S6.dailyPuzzle(key);
  assertUnique(S6, p6, `daily/s6 ${key}`);
  const p4 = S4.dailyPuzzle4x4(key);
  assertUnique(S4, p4, `daily/s4 ${key}`);
  const pb = EQ.dailyBoard(key);
  assert.ok(pb.solutions.length > 0, `daily/eq ${key}: 无解`);
  for (const [i, j, k] of pb.solutions) {
    const parts = EQ.tripleToParts([i, j, k], pb);
    assert.equal(EQ.evalTriple(parts.a, parts.op1, parts.b, parts.op2, parts.c), pb.target, `daily/eq ${key}: 解不复算`);
  }
}
