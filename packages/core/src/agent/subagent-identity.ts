/**
 * **子代理身份摘要**（`P1-c`，spec/a3-subagent.md 演进「续跑前校验身份」）。
 *
 * 问题：`subagent_send` 的续跑是「同 logFile 恢复会话再接着跑」——而子代理的**身份**（工作目录、工具面）
 * 只活在**发起那一刻的内存/装配**里，子日志里没有。于是同一个 logFile 换了 cwd/工具集再续跑时，
 * 上下文还是那个上下文、能力面却换了：模型以为「上次能用的工具这次还在」，实际拿不到；隔离工作树
 * 到期后 cwd 变了，历史里的绝对路径全部指向另一个目录。这类错误**没有任何观测面**——续跑照常返回
 * reply，只是结果不对。
 *
 * 做法（对齐若存的「续跑前校验身份」）：把身份压成一个**确定性摘要**（cwd + 工具名排序后的 sha256），
 * ①随 `subagent/start` 落主日志（审计/回放能回答「这次子代理以什么身份跑的」）；②记在后台任务上；
 * ③续跑前**比对**：不一致就结构化拒绝（说清哪一项变了），**并且不写任何事件**（不在错身份下开跑）。
 *
 * **边界**：摘要只覆盖「cwd + 工具名」两件**会改变能力面**的事（模型/persona 不在其中——那是
 * 角色声明的事，续跑本来就该用同一角色；要覆盖得先有角色 id 的事实来源）。摘要不进子会话日志
 * （子日志是会话真相，身份是**发起方**的事实，记在发起方的 `subagent/start` 上）。
 */
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

/** 身份摘要（cwd 归一成绝对路径；工具名排序后入摘要，声明顺序不构成身份）。 */
export interface SubagentIdentity {
  cwd?: string
  /** `sha256(JSON.stringify({cwd, tools: sortedNames}))` 的十六进制串。 */
  toolsDigest: string
}

/** 摘要的输入（工具名顺序无关；`cwd` 缺省 = 未指定工作目录）。 */
export function computeSubagentIdentity(input: { cwd?: string; toolNames: readonly string[] }): SubagentIdentity {
  const cwd = input.cwd === undefined || input.cwd.trim() === '' ? undefined : resolve(input.cwd)
  const tools = [...input.toolNames].sort()
  const toolsDigest = createHash('sha256').update(JSON.stringify({ cwd: cwd ?? null, tools })).digest('hex')
  return { ...(cwd !== undefined ? { cwd } : {}), toolsDigest }
}

/** 摘要的人话（错误文案用：cwd 直说，digest 取前 12 位——人眼比对够用，不打印 64 位噪声）。 */
export function describeSubagentIdentity(identity: SubagentIdentity): string {
  return `cwd=${identity.cwd ?? '（未指定）'} · 工具面 ${identity.toolsDigest.slice(0, 12)}`
}

/**
 * 比对身份：一致 → undefined；不一致 → **可行动**的拒绝原因（说清期望与实际，别只说「不匹配」）。
 *
 * 只比 `toolsDigest` 就够（它已经把 cwd 算进去），`cwd` 单独比只是为了让文案能直说「cwd 从 A 变成 B」。
 */
export function subagentIdentityMismatch(expected: SubagentIdentity, actual: SubagentIdentity): string | undefined {
  if (expected.toolsDigest === actual.toolsDigest) return undefined
  const cwdNote = expected.cwd !== actual.cwd
    ? `cwd 从 ${expected.cwd ?? '（未指定）'} 变成 ${actual.cwd ?? '（未指定）'}`
    : 'cwd 未变'
  const toolNote = `工具面 ${expected.toolsDigest.slice(0, 12)} → ${actual.toolsDigest.slice(0, 12)}`
  return `身份摘要不一致（${cwdNote}；${toolNote}）——续跑必须与发起时同一身份（同 cwd、同工具集），`
    + '否则上下文里「上次能用的工具/路径」这次可能不成立；请用相同装配重派一个新子代理（新 logFile）而不是硬续。'
}
