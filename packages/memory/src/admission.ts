/**
 * **记忆的「依据」与准入闸**（`P1-g` 从 `memory.ts` 抽出）：纯函数 + 常量，只依赖类型。
 *
 * 抽出的理由：`memory.ts` 顶在 800 行红线；这几段是**写入侧的策略**（来源是什么、无源/假源怎么拒），
 * 与日志 IO / fold 无关，判据可以直接喂形状跑。
 */
import type { MemoryOrigin, MemorySource } from './memory.ts'

/** 用户当面要求的来源（显式常量，别在各调用点各写一个字面量）。 */
export const USER_ORIGIN: MemoryOrigin = { kind: 'user' }

/** 无会话上下文（外部客户端/MCP 转达）的来源——与「用户当面要求」**分开记**。 */
export const EXTERNAL_ORIGIN: MemoryOrigin = { kind: 'external' }

/** 来源的人话（事件详情/冲突提示/拒绝原因共用一份，防两处各写一份文案）。 */
export function describeOrigin(origin: MemoryOrigin | undefined): string {
  if (origin === undefined) return '无来源'
  if (origin.kind === 'user') return '用户当面要求'
  if (origin.kind === 'external') return '外部客户端转达（无会话上下文）'
  return `会话 ${origin.sessionId}#${origin.seq}`
}

/** 哪些渠道算「机器产生的」——它们**必须**指向会话证据（用户要求不能当它们的来源）。 */
const 机器渠道: readonly MemorySource[] = ['auto', 'dream', 'consolidation']

/** 这条记忆是不是机器渠道写的（缺省 `source` = `manual`，见 `DEFAULT_MEMORY_SOURCE`）。 */
export function 是机器渠道(source: MemorySource | undefined): boolean {
  return source !== undefined && 机器渠道.includes(source)
}

/**
 * 准入闸（fail-closed）：返回**拒绝原因**（无 = 放行）。原因要**能回灌给调用方/模型**说清缺什么。
 *
 * 两条规则：
 * ①**无源不写入**——没有任何来源的写入被拒（vega 的「无溯源的字段不上画像」）；
 * ②**机器产生的记忆必须指向会话证据**——`auto|dream|consolidation` 配 `{kind:'user'}` 是**假溯源**
 *   （模型自己总结出来的东西，不能借用户的名义过关）。
 * 形状校验（空 sessionId / seq 非正整数）在 schema 层也有一道，这里是**写入路径**的闸（先拒、不落盘）。
 */
export function memoryAdmissionRefusal(input: { origin?: MemoryOrigin; source: MemorySource }): string | undefined {
  if (input.origin === undefined) {
    return '拒绝写入：缺来源——每条记忆必须挂来源（会话 id+seq，或「用户当面要求」），无源不入长期记忆'
  }
  if (input.origin.kind === 'session' && (input.origin.sessionId.trim() === '' || !Number.isInteger(input.origin.seq) || input.origin.seq < 1)) {
    return `拒绝写入：来源不合法（会话 ${JSON.stringify(input.origin)}）——需要非空 sessionId 与正整数 seq`
  }
  if (是机器渠道(input.source) && input.origin.kind !== 'session') {
    return `拒绝写入：${input.source} 产生的记忆必须指向会话证据（sessionId+seq）——「用户当面要求」不能当它的来源`
  }
  return undefined
}

