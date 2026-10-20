/**
 * 重复调用（doom loop）检测：同一个工具、同一份入参**连续**重复 N 次 ⇒ 执行前问人一句。
 *
 * 为什么需要它（现场）：模型卡在死循环里是 agent 最常见的**静默**故障——它不会报错，只会把
 * 同一个 `read_file` / 同一个 `bash` 反复打十几遍，每次都"成功"、每次都一样。用户看到的是
 * 账单在涨、界面在滚，却没有任何一扇门会拦（policy 每次都放行，因为它确实"允许"；Guardian 只看
 * 高风险工具，读文件压根不问）。上游两家都有这一层：opencode 有独立的 `doom_loop` 权限项，
 * claudecode 把它放在「重复三轮相同工具调用」的启发式里。
 *
 * 口径取自 opencode（`packages/opencode/src/session/processor.ts:29` 的 `DOOM_LOOP_THRESHOLD = 3`
 * 与 `:352-378` 的判定：最近 3 个 tool part 同工具且 `JSON.stringify(input)` 全等 ⇒ ask）。**同值、
 * 略严一次**：opencode 是「前 3 次已经跑完、第 4 次到达时问」，我们在**第 3 次执行前**就问——
 * 少白跑一次，账单少一格；判据也更好写（不需要"上一次的结果"）。
 *
 * 三态与 Guardian 的 `review` 一致：
 * - 有 `confirm` 通道（TUI/交互）：当场问人，**允许 = 记住这个指纹**（后续同指纹不再问，
 *   直到指纹变了——真在循环的话用户会看到它继续刷，但至少他已经知情）。
 * - 拒绝 = 记住拒绝，后续同指纹**直接 error 不再反复问**（同一件事问第三遍只是骚扰）。
 * - 没通道（`run`/`server` 的既有装配、headless）：fail-closed 回 error——模型收到
 *   「换个思路」这句话本身就是解药，而**不问就放行**等于把死循环留给账单。
 */
import type { ToolExecution } from '../hooks/decision-points.ts'
import type { ToolOutcome } from './tool.ts'

/** 连续相同的第几次问人：与 opencode 的 `DOOM_LOOP_THRESHOLD` 同值（见文件头）。 */
export const DOOM_LOOP_THRESHOLD = 3

/**
 * 稳定序列化：同一个入参**换键序**不该算成两次不同调用（`{a,b}` 与 `{b,a}` 是同一份东西）。
 * 只用 JSON 能表达的部分（`undefined` 落成 `null`，函数/符号丢掉）——指纹只用来判"全等"，
 * 不需要还原原对象。
 */
function 稳定串(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'undefined'
  if (Array.isArray(v)) return `[${v.map((x) => 稳定串(x)).join(',')}]`
  const 键 = Object.keys(v as Record<string, unknown>).sort()
  return `{${键.map((k) => `${JSON.stringify(k)}:${稳定串((v as Record<string, unknown>)[k])}`).join(',')}}`
}

/** 一次调用的指纹 = 工具名 + 入参的稳定序列化。 */
export function 调用指纹(toolName: string, input: unknown): string {
  return `${toolName}\u0000${稳定串(input)}`
}

/** 入参摘要：只进问句（用户要看出"重复的是哪件事"），有界，别把确认条撑爆。 */
export function 入参摘要(input: unknown, 上限 = 160): string {
  const 原 = (() => {
    if (input === null || input === undefined) return ''
    if (typeof input === 'string') return input
    if (typeof input === 'object') {
      // 入参几乎都是 `{path}` / `{command}` 这类单字段对象：取第一个字符串值当摘要更好读
      const 值s = Object.values(input as Record<string, unknown>).filter((v): v is string => typeof v === 'string')
      return 值s.length > 0 ? 值s.join(' ') : 稳定串(input)
    }
    return String(input)
  })()
  const 平 = 原.replace(/\s+/g, ' ').trim()
  return 平.length > 上限 ? `${平.slice(0, 上限)}…` : 平
}

/** 连续相同调用的计数器（一个会话一份；只记"尾巴"，一旦换个指纹就清零重来）。 */
export class 重复调用记录器 {
  private 连续 = 0
  private 上次 = ''
  /** 记一次调用，返回"含这次在内连续相同的次数"。 */
  push(指纹: string): number {
    this.连续 = 指纹 === this.上次 ? this.连续 + 1 : 1
    this.上次 = 指纹
    return this.连续
  }
}

export interface DoomLoopOptions {
  /** 人工确认通道（不给 = 无通道入口：fail-closed 回 error，见文件头）。 */
  confirm?: (question: string) => Promise<boolean>
  /** 连续第几次问（缺省 `DOOM_LOOP_THRESHOLD`；测试用小值省事，生产别改）。 */
  threshold?: number
}

/**
 * 挂 `tools/execute` 的 listener（口径同 `createGuardianListener`：async around，能 await 人）。
 *
 * **挂在 Guardian 外层**（`builtins.ts` 的 `decisionEntries` 里排在它前面）：循环是**与风险无关**的
 * 机械故障，一个只读工具的重复调用也该拦，而 Guardian 只审高风险工具——排在里层的话，
 * 重复的 `read_file` 永远走不到这里。
 */
export function createDoomLoopListener(
  opts: DoomLoopOptions = {},
): (exec: ToolExecution, next: () => Promise<ToolOutcome>) => Promise<ToolOutcome> {
  const 阈值 = opts.threshold ?? DOOM_LOOP_THRESHOLD
  const 记录 = new 重复调用记录器()
  /** 用户点过"继续"的指纹：同一次连续重复里不再问第二遍。 */
  const 已批准 = new Set<string>()
  /** 用户点过"停"的指纹：后续同指纹直接拒，不再弹同一张确认条。 */
  const 已拒绝 = new Set<string>()

  return async (exec, next) => {
    const 指纹 = 调用指纹(exec.toolName, exec.input)
    const 次数 = 记录.push(指纹)
    if (次数 < 阈值) return next()
    if (已拒绝.has(指纹)) {
      return { kind: 'error', message: `同一个调用已连续第 ${次数} 次（${exec.toolName}），用户已拒绝重复执行：请换思路，或把卡点告诉用户` }
    }
    if (已批准.has(指纹)) return next()
    const 摘要 = 入参摘要(exec.input)
    const 事实 = `同一个调用（${exec.toolName}${摘要 === '' ? '' : `：${摘要}`}）已连续第 ${次数} 次`
    if (opts.confirm === undefined) {
      return { kind: 'error', message: `${事实}。世界没有变，结果不会变——请换思路，或把卡点告诉用户` }
    }
    const 允许 = await opts.confirm(`${事实}。\n世界没有变，结果不会变——还继续重复吗？`)
    if (允许) {
      已批准.add(指纹)
      return next()
    }
    已拒绝.add(指纹)
    return { kind: 'error', message: `${事实}，用户拒绝继续重复：请换思路，或把卡点告诉用户` }
  }
}
