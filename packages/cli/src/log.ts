/**
 * daluo log（spec/session-log-inspect.md，`G3-10`）：从会话日志**尾部**读最近 N 条事件。
 * 另有 `--repairs`（修复账，`G8-25`）与 `--export`（原样导出字节，`G8-26` / spec/session-export.md）两个出口。
 *
 * 与 `daluo usage`（`usage.ts`）同档：**本地只读、不需要 LLM 凭证**（故在 run.ts 里放在凭据引导之前）。
 * 与 `usage` 的关键差异：`usage` 要算全量账（`sumUsage` / 缓存诊断 / 压力快照）⇒ 必须全量读；
 * 本命令只回答「刚才发生了什么」⇒ 走 `readTailEvents`，开销与「要看多少条」成正比，与文件多大无关。
 *
 * 纯逻辑（参数解析 / 渲染 / 退出码）收在 `runLogCommand`：测试喂 argv + 假 `io` + 临时会话目录，
 * 不碰真 stdout（同 `workspace.ts` 的 `WorkspaceCommandIO` 范式）。
 * `--export` 走**独立字节口** `io.outBytes`（不补换行、不转码）——导出档的 stdout 只许有字节。
 */
import { stat, readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

import { readEventsSalvage, readRepairs, readTailEvents } from '@daluo/core/internal'
import { 是会话日志名 } from '@daluo/core/internal'
import type { RepairNote, SessionEvent } from '@daluo/core/internal'

import { parseCliArgs, resolveResumeTarget, VALUE_OPTIONS } from './args.ts'
import { sessionsDirOf } from './cli-shared.ts'
import { EXIT } from './exit-codes.ts'
import { 打印因果树 } from './log-tree.ts'

export interface LogCommandIO {
  out: (line: string) => void
  err: (line: string) => void
  /** `--export` 的**原样字节**出口：不补换行、不做编码转换（缺省时不支持导出）。 */
  outBytes?: (bytes: Uint8Array) => void
  /** 解析会话目录用（产品的 `process.cwd()`；测试注入临时目录）。 */
  cwd: string
}

/** `--lines` 缺省条数。 */
export const DEFAULT_LOG_LINES = 20

/** 载荷摘要的截断长度。 */
const 摘要上限 = 120

export function logUsage(): string {
  return (
    '用法: daluo log [<会话文件>] [--lines <N>]\n' +
    `      从会话日志**尾部**读最近 N 条事件（缺省 ${DEFAULT_LOG_LINES} 条、缺省取当前目录最近的会话）。\n` +
    '      <会话文件>: .daluo/sessions 下的 basename（同 `daluo chat --resume`）或任意路径。\n' +
    '       daluo log [<会话文件>] --export\n' +
    '      把该会话日志的**字节原样**写到 stdout（含首行格式头与行级校验和；与 HTTP /sessions/export 同语义，可重定向成备份）。\n' +
    '       daluo log [<会话文件>] --repairs\n' +
    '      看该会话的**修复账**（崩溃恢复时截掉过什么 —— spec/repair-observability.md；账本损坏 → 退出码 4）。\n' +
    '       daluo log [<会话文件>] --salvage [--lines <N>]\n' +
    '      日志损坏时的**只读抢救读**：跳过坏行（校验和不匹配 / 解析失败 / 版本不认识），把其余事件照常印出来，\n' +
    '      并在 stderr 逐条说清「跳了第几行、为什么」。绝不改盘上的文件。\n' +
    '       daluo log [<会话文件>] --tree\n' +
    '      把该会话投影成**因果树**（run → 工具批次 / 子代理 / 工作流 → 节点，含状态、时长与归属证据；spec/trace-tree.md）。\n' +
    '       --repairs / --export / --tree / --lines 四者互斥（修复账 / 日志导出 / 因果树 / 事件尾部，只给一个）。\n'
  )
}

function 截断(text: string): string {
  return text.length <= 摘要上限 ? text : `${text.slice(0, 摘要上限)}…`
}

/**
 * 载荷摘要 —— **纯形状规则，不按 `type` 分支**。
 *
 * 剥掉 `seq` / `ts` / `sessionId` / `type`（+ 存储字段 `$sha256`）后剩下的字段：只剩一个键且值是非空
 * 字符串 ⇒ 直接给那个字符串（`message/user` 的 `content` 就是这种）；否则给 JSON 片段。**有意**不按
 * 事件类型写终端渲染表：那会与 `web-ui.md` 的浏览器渲染表变成「同一语义两份表」，此后必然开始漂移。
 * 检视命令要的是**忠实**，不是**好看**。
 */
export function 载荷摘要(event: SessionEvent): string {
  const 全 = event as unknown as Record<string, unknown>
  const rest: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(全)) {
    if (k === 'seq' || k === 'ts' || k === 'sessionId' || k === 'type') continue
    rest[k] = v
  }
  const keys = Object.keys(rest)
  const 唯一 = keys[0]
  if (keys.length === 1 && 唯一 !== undefined) {
    const v = rest[唯一]
    if (typeof v === 'string' && v !== '') return 截断(v)
  }
  if (keys.length === 0) return ''
  return 截断(JSON.stringify(rest))
}

/** 事件 → 终端行（纯函数：`#<seq>  <HH:MM:SS>  <type>  <载荷摘要>`）。 */
export function 渲染事件(event: SessionEvent): string {
  const 时刻 = new Date(event.ts).toTimeString().slice(0, 8)
  const 摘要 = 载荷摘要(event)
  return `#${event.seq}  ${时刻}  ${event.type}${摘要 === '' ? '' : `  ${摘要}`}`
}

/** 会话目录里**最近活动**的会话（按 mtime；不读日志内容 ⇒ 不吃全量读的开销）。 */
async function 最近会话(dir: string): Promise<string | undefined> {
  let files: string[]
  try {
    files = (await readdir(dir)).filter((f) => 是会话日志名(f))
  } catch {
    return undefined // 会话目录不存在 ⇒ 无会话
  }
  let 最佳: { file: string; mtime: number } | undefined
  for (const f of files) {
    try {
      const st = await stat(join(dir, f))
      if (最佳 === undefined || st.mtimeMs > 最佳.mtime) 最佳 = { file: f, mtime: st.mtimeMs }
    } catch {
      // stat 竞态（文件在列举与 stat 之间消失）——跳过，不中断
    }
  }
  return 最佳?.file
}

/**
 * 跑 `daluo log`。返回进程退出码（0 成功；42 参数/会话文件问题；4 日志损坏）。
 *
 * `argv` 是**完整** `process.argv.slice(2)`（含 `'log'`）——与本仓 `run` 的解析口径一致
 * （`parseCliArgs` 把第一个元素当命令名）。
 */
export async function runLogCommand(argv: string[], io: LogCommandIO): Promise<number> {
  const parsed = parseCliArgs(argv, { valueOptions: [...VALUE_OPTIONS, 'lines'] })

  // `--lines`：缺值 / 非整数 / < 1 一律 **fail loud**（42），不许静默退回缺省——
  // 静默退化会让脚本拿到「不是它要的那一段」却无从察觉（与 `--output-format` 同款纪律）。
  if (parsed.missingValues.has('lines')) {
    io.err('daluo log: `--lines` 缺值（要缺省条数就整个省略 --lines）')
    return EXIT.input
  }
  let lines = DEFAULT_LOG_LINES
  const linesRaw = parsed.options.get('lines')
  if (linesRaw !== undefined) {
    if (!/^\d+$/.test(linesRaw) || Number(linesRaw) < 1) {
      io.err(`daluo log: \`--lines\` 要给 ≥ 1 的整数（收到 "${linesRaw}"）`)
      return EXIT.input
    }
    lines = Number(linesRaw)
  }

  // `--repairs` / `--export` / `--tree` / `--lines` 语义互斥：静默取其一 = 脚本拿到「不是它要的那段」却无从察觉（本仓禁止）
  const 看修复账 = parsed.flags.has('repairs')
  const 看导出 = parsed.flags.has('export')
  const 看树 = parsed.flags.has('tree')
  /**
   * `--salvage`（2026-11-25）：日志损坏时的**只读抢救读**——可与 `--lines` 同用（它读的正是「尾部 N 条」），
   * 与 `--repairs` / `--export` / `--tree` 三个出口互斥（那三个各自定义输出格式）。
   */
  const 抢救 = parsed.flags.has('salvage')
  const 互斥项 = (['repairs', 'export', 'tree'] as const).filter((k) => parsed.flags.has(k))
  const 冲突 = 抢救 ? 互斥项 : [...互斥项, ...(parsed.options.has('lines') ? ['lines' as const] : [])]
  if (冲突.length > 1 || (抢救 ? 冲突.length > 0 : false)) {
    io.err(`daluo log: \`--${冲突.join('` / `--')}\` 互斥（${抢救 ? '抢救读只能与 --lines 同用' : '修复账 / 日志导出 / 因果树 / 事件尾部只能取一个'}）——只给一个`)
    return EXIT.input
  }

  if (parsed.positional.length > 1) {
    io.err(`daluo log: 多余的参数 ${parsed.positional.slice(1).map((p) => `"${p}"`).join(' ')}`)
    io.err(logUsage())
    return EXIT.input
  }

  const dir = sessionsDirOf(io.cwd)
  const 目标 = parsed.positional[0]
  let file: string
  if (目标 !== undefined) {
    file = resolveResumeTarget(目标, io.cwd)
    try {
      await stat(file)
    } catch {
      io.err(`daluo log: 会话文件不存在：${file}`)
      return EXIT.input
    }
  } else {
    const 最近 = await 最近会话(dir)
    if (最近 === undefined) {
      // 导出档下这条提示必须走 stderr、且以输入错误收尾：把提示混进 stdout 会污染导出流（本仓禁止）。
      const 报无会话 = 看导出 ? io.err : io.out
      报无会话('无历史会话（.daluo/sessions 空）。用 daluo run 或 daluo chat 开始第一个会话。')
      return 看导出 ? EXIT.input : EXIT.ok
    }
    file = join(dir, 最近)
  }

  // 修复账出口（spec/repair-observability.md）：光有账不够，得能问出来。
  // 注意**不走** readTailEvents —— 读侧不碰文件（与默认「事件尾部」那条路同一纪律）。
  if (看修复账) {
    let notes: readonly RepairNote[]
    try {
      notes = await readRepairs(file)
    } catch (error) {
      io.err(`daluo log: ${error instanceof Error ? error.message : String(error)}`)
      return EXIT.corrupt
    }
    if (notes.length === 0) {
      io.out(`${basename(file)}  ·  无修复记录`)
      return EXIT.ok
    }
    io.out(`${basename(file)}  ·  修复账 ${notes.length} 条`)
    for (const n of notes) io.out(`${n.at}  ${n.kind}  第 ${n.line} 行  丢掉 ${n.droppedBytes} 字节  ${n.reason}`)
    return EXIT.ok
  }

  // 日志导出（spec/session-export.md 演进节，G8-26）：**原样回吐文件字节**，与 HTTP `GET /sessions/export` 同一语义。
  // 为什么必须是字节搬运：parse 成事件数组再 `JSON.stringify` 回去会丢首行格式头 / 字段序 / 转义形式，而判据是逐字一致。
  if (看导出) {
    if (io.outBytes === undefined) {
      io.err('daluo log: 导出通道未接线（内部错误：io.outBytes 缺失）')
      return EXIT.error
    }
    try {
      io.outBytes(await readFile(file))
    } catch (error) {
      io.err(`daluo log: ${error instanceof Error ? error.message : String(error)}`)
      return EXIT.error
    }
    return EXIT.ok
  }

  /**
   * 抢救读出口（2026-11-25）：`readEventsSalvage` 逐行校验、**坏行跳过并记账**，其余事件照常给尾部 N 条。
   * 为什么要它：真相读（`readTailEvents` / `EventLog.restore`）遇到校验和不匹配必须 fail loud（那是纪律），
   * 于是「日志坏了」成了死路——用户既看不到内容也查不出原因。这条通道**只读、显式、带报告**，不削弱真相读。
   */
  if (抢救) {
    const r = await readEventsSalvage(file)
    io.out(`${basename(file)}  ·  抢救读：${r.events.length} 条可读事件、跳过 ${r.skipped.length} 行`)
    if (r.skipped.length > 0) {
      const 上限 = 10
      for (const s of r.skipped.slice(0, 上限)) io.err(`  ⚠ 跳过第 ${s.line} 行：${s.reason}`)
      if (r.skipped.length > 上限) io.err(`  ⚠ 另有 ${r.skipped.length - 上限} 行被跳过（同上，逐行原因略）`)
      io.err('  说明：这些行**没有**被修改或删除，只是本次没读——真相读仍会按纪律拒读该文件。')
    }
    const 尾部 = r.events.slice(-lines)
    if (尾部.length === 0) {
      io.out('（没有可读事件）')
      return EXIT.ok
    }
    for (const event of 尾部) io.out(渲染事件(event))
    return EXIT.ok
  }

  // 因果树出口（spec/trace-tree.md）：与 `--lines`（尾部 N 条）**读法不同**——树要全量，
  // 因为一个 run 从它的 user 消息起到下一个真实 user 消息之前为止，裁掉头部那条就等于换了根。
  // 实现在 `log-tree.ts`：**两种损坏策略**（`windowed` vs `tolerate-last-line`）各登记一条，
  // 混在本文件里注册表就只能挑一个说得过去的（见该文件头）。
  if (看树) return await 打印因果树(file, io)

  let events: readonly SessionEvent[]
  try {
    events = await readTailEvents(file, lines, {
      // 崩溃残行与「本版本不认但标了可跳过」的事件都要**看得见**（本仓禁止静默丢）——两行提示走 stderr。
      onTruncated: (info) => io.err(`  ⚠ 日志末行损坏（第 ${info.line} 行），已忽略该残行`),
      onIgnored: (info) => io.err(`  ⚠ 跳过本版本不认识的事件（${info.type}，第 ${info.line} 行）`),
    })
  } catch (error) {
    io.err(`daluo log: ${error instanceof Error ? error.message : String(error)}`)
    return EXIT.corrupt
  }

  io.out(`${basename(file)}  ·  最近 ${events.length} 条`)
  if (events.length === 0) {
    io.out('（该窗口内没有事件）')
    return EXIT.ok
  }
  for (const event of events) io.out(渲染事件(event))
  return EXIT.ok
}
