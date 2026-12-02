/**
 * **会话级并发闸**（`spec/web-concurrency.md`，2026-12-02，下游审查清单 #5）：`POST /chat` 的准入上限。
 *
 * 为什么需要：`DEFAULT_MAX_CONCURRENT_SUBAGENTS` 只限**子代理**，writer 锁只限**同一个会话文件**，
 * 切根的 409 只拒绝切根——一个进程能同时跑多少条 `/chat`，今天取决于客户端发多快。每条 run 都占一个 LLM 连接、
 * 一份 JSONL、可能起 MCP/LSP 子进程；一次打进来几十条，内存、子进程、provider 速率一起炸，而且没有一处提前说不。
 *
 * 两条判断都是**纯函数**（上限解析、准入判定），判据直接喂输入。
 */

/** 并发上限的 env 键（`0` = 不限）。 */
export const MAX_CONCURRENT_RUNS_ENV = 'DALUO_SERVE_MAX_CONCURRENT_RUNS'

/**
 * **对外模式的缺省上限**。本机形态缺省不限（`0`，行为与改动前逐字相同）——界面开几个标签页并发是正常用法，
 * 给个默认上限等于给既有使用回退；对外模式是编排器/多用户面，缺省必须有个闸，否则「默认没有上限」就是默认。
 */
export const DEFAULT_MAX_CONCURRENT_RUNS_EXTERNAL = 4

/** 满了之后建议客户端等多久（秒）。固定值：准确估计要看最老那条 run 还剩多少，而那条随时可能收尾。 */
export const CONCURRENCY_RETRY_AFTER_SECONDS = 5

/**
 * 解析上限：未设 ⇒ 本机 `0`（不限）/ 对外 `DEFAULT_MAX_CONCURRENT_RUNS_EXTERNAL`；`0` 显式不限；非法值 fail loud。
 * 只收十进制整数（`'1e2'` / `'0x2'` 这类不该被 `Number()` 吞进来）。
 */
export function parseMaxConcurrentRuns(env: Record<string, string | undefined>, trust: unknown): number {
  const raw = env[MAX_CONCURRENT_RUNS_ENV]
  if (raw === undefined || raw === '') return trust === undefined ? 0 : DEFAULT_MAX_CONCURRENT_RUNS_EXTERNAL
  const t = raw.trim()
  if (!/^\d+$/.test(t)) {
    throw new Error(`${MAX_CONCURRENT_RUNS_ENV} 非法：'${raw}' —— 须为非负整数（0 = 不限；不设则本机不限、对外模式 ${DEFAULT_MAX_CONCURRENT_RUNS_EXTERNAL}）`)
  }
  return Number(t)
}

export type ConcurrencyVerdict = { ok: true } | { ok: false; retryAfterSeconds: number }

/**
 * 准入判定（纯函数）：`active` = 当前活跃 run 数（以 run 注册表为准，不另建计数器——两处计数必然漂）。
 * `max === 0` = 不限。
 *
 * 如实记边界：这是**准入配额**，不是严格信号量——`active` 是检查那一刻的读数，两个请求真正并发时可能都通过。
 * 超限幅度是「同一瞬间同时进来的请求数」。要严格得让 `runs.start` 做原子计数并返回布尔（`spec/web-concurrency.md` 非目标）。
 */
export function concurrencyVerdict(max: number, active: number): ConcurrencyVerdict {
  if (max === 0 || active < max) return { ok: true }
  return { ok: false, retryAfterSeconds: CONCURRENCY_RETRY_AFTER_SECONDS }
}
