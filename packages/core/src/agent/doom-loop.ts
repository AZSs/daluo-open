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
 * **等待语义的豁免**（2026-10-22，GitHub issue #1；`spec/repeat-reminder.md` 决策 10）：重复的判据是
 * 「同指纹」，而合法的**等待**（轮询远端状态 / `sleep`）天然是同指纹连续调用。故工具可以用
 * `ToolOutcome.success.unchanged = true` 自报「世界没有变，我在等」，这样的调用**不进重复链**——
 * 直到攒满 `DEFAULT_WAIT_CAP` 次（等待也有个头，否则它只是把死循环改名叫等待）。
 * **只认自报**：`readOnly + 结果相同` 这种推断会把 2026-09-14 那次事故的形态整类放走（见 `ToolOutcome.unchanged`）。
 *
 * **如实记两处边界**（判据本身的性质，不是待修项）：
 * ① 豁免看的是**上一次**的结果——门在执行前判，这次跑完才知道它是不是在等。故「世界刚动的那一次」
 *    仍按上一次的「在等」豁免，重新计数从下下次开始（多给一次机会，符合本仓「宁可漏一次」的取向）。
 * ② 因此实际豁免窗口是 `cap + 1` 次而不是 `cap` 次：第一次调用时门还没有「上次结果」，
 *    必然按普通计数走（连 1）。想要精确 `cap` 只能去读结果推断——不做，理由同上。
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

/**
 * 等待链上限（缺省）：连续这么多次「自报没变化」之后不再豁免。
 *
 * 取 60 的理由：`sleep 120` × 60 ≈ 2 小时，覆盖了宿主那条 issue 里「单阶段等 20 分钟」的量级；
 * 再长就不像在等，更像没有终点的轮询——那种该由**预算**收尾，或者由人看一眼。
 */
export const DEFAULT_WAIT_CAP = 60

/** 这次结果是不是「工具自报在等」（`ToolOutcome.unchanged`）——等待语义的唯一判据。 */
export function 是等待结果(outcome: ToolOutcome): boolean {
  return outcome.kind === 'success' && outcome.unchanged === true
}

/** 一次重复判定的结论。 */
export interface 重复判定 {
  /** 计入重复链的第几次；**等待中的调用是 0**（不进链）。 */
  次数: number
  /** 这次是否被当成「同一件事的又一次等待」。 */
  等待: boolean
  /** 本次等待是连续第几次（非等待时为 0）。 */
  等待次数: number
}

/**
 * 重复判定的状态机——**唯一实现**（`doom-loop` 与 `repeat-reminder` 的 tracker 共用）。
 *
 * 为什么必须共用：两层门（第 3 次问人 / 第 12 次熔断）判的是同一件事，而「什么算重复」一旦在
 * 两处各写一遍，迟早出现「第 3 次要拦、第 12 次放行」这种自相矛盾（本仓的反复教训）。
 *
 * 状态很少，因为重复链只认**连续**：只留「上一次的指纹 + 上一次的结果是否在等 + 等待连击」。
 */
export class 重复判定器 {
  private 连续 = 0
  private 上次指纹: string | undefined
  private 上次在等 = false
  private 等待连击 = 0

  private readonly 等待上限: number

  constructor(等待上限: number = DEFAULT_WAIT_CAP) {
    this.等待上限 = 等待上限
  }

  /** 执行**前**判一次：这次算不算重复、算不算等待。 */
  判(指纹: string): 重复判定 {
    const 同一件 = 指纹 === this.上次指纹
    // 等待的判据是**上一次同指纹的结果**：这次调用是否在等，要等它自己跑完才知道
    // （所以「记结果」在下一轮之前调用——见 `记结果`）。
    const 上一轮在等 = 同一件 && this.上次在等
    this.等待连击 = 上一轮在等 ? this.等待连击 + 1 : 0
    this.上次指纹 = 指纹
    if (上一轮在等 && this.等待连击 <= this.等待上限) {
      // 等待期间**清零重复链**：等待是正当的，世界随后一动（结果变了）就该从 1 重新数，
      // 而不是接着等待之前的账往下累。
      this.连续 = 0
      return { 次数: 0, 等待: true, 等待次数: this.等待连击 }
    }
    // 攒满等待上限后落回普通重复判定：第 cap+1 次起开始计数（`count` 从 1 起）
    this.连续 = 同一件 ? this.连续 + 1 : 1
    return { 次数: this.连续, 等待: false, 等待次数: 0 }
  }

  /** 执行**后**：记下这次结果是否自报「在等」，供下一次 `判` 用。 */
  记结果(在等: boolean): void {
    this.上次在等 = 在等
  }

  /** 用户介入（新输入 / 新回合）——跨它的重复不是循环。 */
  重置(): void {
    this.连续 = 0
    this.上次指纹 = undefined
    this.上次在等 = false
    this.等待连击 = 0
  }

  /** 当前重复链长度（熔断 step 读它）。 */
  get 链长(): number {
    return this.连续
  }
}

export interface DoomLoopOptions {
  /** 人工确认通道（不给 = 无通道入口：fail-closed 回 error，见文件头）。 */
  confirm?: (question: string) => Promise<boolean>
  /** 连续第几次问（缺省 `DOOM_LOOP_THRESHOLD`；测试用小值省事，生产别改）。 */
  threshold?: number
  /** 等待链上限（缺省 `DEFAULT_WAIT_CAP`；测试用小值省事，生产别改）。 */
  waitCap?: number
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
  const 判定器 = new 重复判定器(opts.waitCap ?? DEFAULT_WAIT_CAP)
  /** 用户点过"继续"的指纹：同一次连续重复里不再问第二遍。 */
  const 已批准 = new Set<string>()
  /** 用户点过"停"的指纹：后续同指纹直接拒，不再弹同一张确认条。 */
  const 已拒绝 = new Set<string>()

  /**
   * 真跑一次并把结果喂回判定器（`unchanged` 自报从这里进来）。
   * **所有**执行路径都必须走它——漏一处，那条路径之后的重复判定就会用上一次的过期事实。
   */
  const 执行 = async (next: () => Promise<ToolOutcome>): Promise<ToolOutcome> => {
    const 结果 = await next()
    判定器.记结果(是等待结果(结果))
    return 结果
  }
  /** 没执行就返回（拒/问人后放弃）——顺手把"上次是否在等"清掉，否则下一次会沿用过期事实。 */
  const 不执行 = (结果: ToolOutcome): ToolOutcome => {
    判定器.记结果(false)
    return 结果
  }

  return async (exec, next) => {
    const 指纹 = 调用指纹(exec.toolName, exec.input)
    const 判定 = 判定器.判(指纹)
    const 次数 = 判定.次数
    // 等待（工具上一次自报 `unchanged`）不计重复：`次数` 为 0，直接放行
    if (次数 < 阈值) return 执行(next)
    if (已拒绝.has(指纹)) {
      return 不执行({ kind: 'error', message: `同一个调用已连续第 ${次数} 次（${exec.toolName}），用户已拒绝重复执行：请换思路，或把卡点告诉用户` })
    }
    if (已批准.has(指纹)) return 执行(next)
    const 摘要 = 入参摘要(exec.input)
    const 事实 = `同一个调用（${exec.toolName}${摘要 === '' ? '' : `：${摘要}`}）已连续第 ${次数} 次`
    if (opts.confirm === undefined) {
      return 不执行({ kind: 'error', message: `${事实}。世界没有变，结果不会变——请换思路，或把卡点告诉用户` })
    }
    const 允许 = await opts.confirm(`${事实}。\n世界没有变，结果不会变——还继续重复吗？`)
    if (允许) {
      已批准.add(指纹)
      return 执行(next)
    }
    已拒绝.add(指纹)
    return 不执行({ kind: 'error', message: `${事实}，用户拒绝继续重复：请换思路，或把卡点告诉用户` })
  }
}
