/**
 * 随机匹配轮询循环（纯 DI、零依赖、可单测）
 * - 后台标签页（document.hidden）跳过网络轮询，但 30s 墙钟超时照常推进
 * - 回到前台（visibilitychange）立即补一次轮询，无需干等下一个 2.5s 周期
 * - inFlight 防重入，stop() 幂等并移除事件监听
 */

export interface MatchPollDoc {
  hidden: boolean;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface MatchPollLoopOptions {
  /** 返回 true 表示匹配已结束（由调用方自行收尾），循环随之停止 */
  onPoll: () => Promise<boolean>;
  /** 超过 maxDurationMs 时调用一次（循环会先自行 stop） */
  onTimeout: () => void;
  /** 外部活动状态检查（如 matchId 是否还在）；返回 false 时停止并回调 onInactive */
  isActive?: () => boolean;
  onInactive?: () => void;
  intervalMs?: number;
  maxDurationMs?: number;
  doc?: MatchPollDoc | null;
  now?: () => number;
  setIntervalFn?: (cb: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearIntervalFn?: (id: ReturnType<typeof setInterval>) => void;
}

export interface MatchPollLoopHandle {
  stop(): void;
}

export function createMatchPollLoop(opts: MatchPollLoopOptions): MatchPollLoopHandle {
  const intervalMs = opts.intervalMs ?? 2500;
  const maxDurationMs = opts.maxDurationMs ?? 30000;
  const now = opts.now ?? (() => Date.now());
  const setIntervalFn = opts.setIntervalFn ?? ((cb: () => void, ms: number) => setInterval(cb, ms));
  const clearIntervalFn = opts.clearIntervalFn ?? ((id: ReturnType<typeof setInterval>) => clearInterval(id));
  const doc = opts.doc !== undefined
    ? opts.doc
    : (typeof document !== 'undefined' ? document as unknown as MatchPollDoc : null);

  const startedAt = now();
  let stopped = false;
  let inFlight = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  const onVisibility = () => {
    if (stopped) return;
    if (doc && !doc.hidden) void tick();
  };

  function stop(): void {
    if (stopped) return;
    stopped = true;
    if (timer !== null) {
      clearIntervalFn(timer);
      timer = null;
    }
    if (doc) doc.removeEventListener('visibilitychange', onVisibility);
  }

  async function tick(): Promise<void> {
    if (stopped) return;
    if (opts.isActive && !opts.isActive()) {
      stop();
      if (opts.onInactive) opts.onInactive();
      return;
    }
    if (now() - startedAt > maxDurationMs) {
      stop();
      opts.onTimeout();
      return;
    }
    if (doc && doc.hidden) return;
    if (inFlight) return;

    inFlight = true;
    try {
      const done = await opts.onPoll();
      if (done) {
        stop();
        return;
      }
    } catch {
      // 单次轮询异常不影响后续轮询
    } finally {
      inFlight = false;
    }

    if (!stopped && now() - startedAt > maxDurationMs) {
      stop();
      opts.onTimeout();
    }
  }

  timer = setIntervalFn(() => { void tick(); }, intervalMs);
  if (doc) doc.addEventListener('visibilitychange', onVisibility);

  return { stop };
}
