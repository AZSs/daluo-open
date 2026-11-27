/**
 * `monitor` 工具（`P2` 编排类，spec/tools.md 演进「编排类工具面」）：等一个文件/路径出现变化。
 *
 * 缺口（研究结论）：长任务里"等构建产物/日志更新"此前只能让模型反复 `read_file` 轮询——每次都是一次
 * 工具往返 + 一次 LLM 请求。若存有 monitor 类工具。本工具在**一次调用内**阻塞等待文件变化，零 LLM 往返。
 *
 * 判据（同一口径）：文件 `mtimeMs` 或 `size` 任一变化即返回「变了」；超时返回「没变」并如实说明等待了多久
 * （**不把超时说成成功**）；路径不存在时不假装等待——立即报错（"等一个不存在的东西"是模型该知道的错）。
 *
 * 边界：只观察**文件系统元数据**，不读内容、不 tail 日志（那是 `read_file` 的事）；上限 10 分钟
 * （再长应让出回合，参考 `task_wait` 的让出语义）。
 */
import { stat } from 'node:fs/promises'

import { 解析路径 } from './agent-path.ts'

import type { Tool } from '../tool.ts'
import { MONITOR, READ_FILE } from './names.ts'

/** 等待上限（毫秒）：再长就该走 `task_wait` 那一类回合让出，而不是占着一次工具调用。 */
export const MONITOR_MAX_MS = 600_000
/** 轮询间隔（毫秒，进程内；不是模型轮询）。 */
export const MONITOR_POLL_MS = 100

export function createMonitorTool(opts: { cwd?: string } = {}): Tool {
  return {
    name: MONITOR,
    readOnly: true,
    pathScoped: true,
    /** 相对路径以**会话工作目录**为基点（`U-31`：与 read_file/edit 同一个基准）。 */
    cwdScoped: true,
    description: `等一个文件出现变化（mtime 或 size 变了就立即返回；超时返回"没变"并给等待时长）。用于替代反复 ${READ_FILE} 轮询构建产物/日志。`,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件路径（相对当前工作目录）' },
        timeoutMs: { type: 'number', description: `最多等多久（毫秒，0–${MONITOR_MAX_MS}；缺省 60000）`, minimum: 0 },
      },
      required: ['path'],
    },
    async run(raw, signal) {
      const 原 = typeof raw.path === 'string' ? raw.path : ''
      if (原 === '') return { kind: 'error', message: `${MONITOR}: path 不能为空` }
      /**
       * **与其它读写工具同一个基准**（`U-31`）：`read_file`/`edit`/`write_file` 用注入的
       * **会话工作目录**解析相对路径（`agent-path.ts`），而本工具原来只看自己的 `opts.cwd`。
       * 两者不同时（HTTP server 的 `opts.cwd` ≠ 进程 cwd ≠ 会话工作目录）模型会盯错文件。
       */
      // 注入的会话工作目录**优先**；没注入就退回本工具自己的 `opts.cwd`（SDK 直调/测试的用法不变）
      const 路径 = 解析路径(原, { cwd: (raw as { cwd?: unknown }).cwd ?? opts.cwd })
      const timeoutRaw = typeof raw.timeoutMs === 'number' && Number.isFinite(raw.timeoutMs) ? Math.floor(raw.timeoutMs) : 60_000
      /**
       * **超上限不许静默截断，负数也不许静默归零**（`U-18`，2026-11-27 对抗审查）。
       * 现场：传 `MONITOR_MAX_MS + 999999`（约 26 分钟）⇒ 静默按 10 分钟等，等了 **600 秒**，
       * 然后说「要更长等待请加大 timeoutMs」——**而它已经在顶点，这句话不可执行**。
       * 负数同理：`-5` 被 `Math.max(0, …)` 变成 0，回一句「0ms 内没有变化」，模型不知道自己传错了。
       */
      if (timeoutRaw < 0) {
        return { kind: 'error', message: `${MONITOR}: timeoutMs 不能为负（收到 ${String(timeoutRaw)}）` }
      }
      const 请求的 = timeoutRaw
      const timeoutMs = Math.min(MONITOR_MAX_MS, timeoutRaw)
      if (请求的 > MONITOR_MAX_MS) {
        return {
          kind: 'error',
          message:
            `${MONITOR}: timeoutMs 超上限（你要 ${String(请求的)}ms，最多 ${String(MONITOR_MAX_MS)}ms）。`
            + `没有按上限偷着等 —— 那会让你以为在等 ${String(Math.round(请求的 / 1000))} 秒、`
            + `实际只等了 ${String(MONITOR_MAX_MS / 1000)} 秒。请改成 ≤ ${String(MONITOR_MAX_MS)}，或分多次 monitor 接力。`,
        }
      }
      let 基线
      try {
        基线 = await stat(路径)
      } catch (error) {
        return { kind: 'error', message: `${MONITOR}: 读不到 ${路径}——${error instanceof Error ? error.message : String(error)}（等一个不存在的东西没有意义；先确认路径）` }
      }
      const 开始 = Date.now()
      for (;;) {
        if (signal?.aborted === true) return { kind: 'error', message: `${MONITOR}: 被中断（等了 ${Date.now() - 开始}ms）` }
        if (Date.now() - 开始 >= timeoutMs) {
          // **已在上限时不许再劝「加大 timeoutMs」**（那是句不可执行的话）
        const 出口 = timeoutMs >= MONITOR_MAX_MS
          ? `已经到上限（${String(MONITOR_MAX_MS)}ms）；要等更久就分多次接力（每次看 mtime/size 有没有变）`
          : '要更长等待请加大 timeoutMs'
        return { kind: 'success', output: `${路径} 在 ${timeoutMs}ms 内没有变化（mtime/size 都不变）；${出口}` }
        }
        await new Promise<void>((r) => { const t = setTimeout(r, MONITOR_POLL_MS); signal?.addEventListener('abort', () => { clearTimeout(t); r() }, { once: true }) })
        try {
          const 现在 = await stat(路径)
          if (现在.mtimeMs !== 基线.mtimeMs || 现在.size !== 基线.size) {
            return { kind: 'success', output: `${路径} 变了：size ${基线.size}→${现在.size}，等了 ${Date.now() - 开始}ms` }
          }
        } catch {
          // 文件在等待期间被删/改名：这也是一种"变化"，如实说（不假装还在等）
          return { kind: 'success', output: `${路径} 在等待期间消失（被删/改名），等了 ${Date.now() - 开始}ms` }
        }
      }
    },
  }
}
