/**
 * `/live` 帧的**解析与归一**（纯函数，不碰 EventSource/DOM）。
 *
 * 契约的唯一真相在服务端 `packages/server/src/server.ts`：
 *   · `:1409-1415` `onModelDelta` → `broadcastLive(chatLogFile, { delta } | { reasoning })`
 *     （正文与思维链同一条通道，按字段分帧；思维链不落日志）；
 *   · `:916-931` `broadcastLive` —— 每帧就是一行 `data: <JSON>\n\n`，无 `id:`/`event:`；
 *   · `:1457-1466` 收尾 `{ done: true, dropped?: number }`（丢帧计数如实回报）；
 *   · `:1822-1857` `/live` 路由：首帧 `: live\n\n` 注释（EventSource 不投给 onmessage）、
 *     连上时把**当前在跑的命令**以 `{ 命令: { kind:'命令起', …, 已有: 尾部 } }` 补一帧；
 *   · `:911-916` 命令流订阅 `命令流().订阅((帧) => broadcastLive(帧.会话, { 命令: 帧 }))`，
 *     帧形状见 `packages/core/src/agent/command-stream.ts:26-58`（`命令起`/`命令输出`/`命令止`）。
 *
 * 解析纪律（逐条对旧页 `openLive` 的分支顺序，`page.js:2112-2166`）：
 *   ① `命令` 字段**存在**就先走命令分支（哪怕值是坏的也不落到 delta）——旧页是 `frame.命令 !== undefined`；
 *   ② 再 `reasoning`，③ 再 `delta`，④ 再 `done`；
 *   ⑤ 都不匹配 = 不认识 ⇒ 返回 `null`，**绝不**把原始 JSON 当成正文画出来（旧页正是这样静默丢的）。
 */
import { num, obj, str } from '../stream/field.ts'

/** 命令过程帧的三个阶段（与 core 的 `未盖章帧` 同名）。 */
export type LiveCommandPhase = 'start' | 'output' | 'stop'

/** 归一后的命令帧（字段用 ASCII，避免与应用层变量名混；映射关系见文件头契约）。 */
export interface LiveCommandFrame {
  phase: LiveCommandPhase
  toolCallId: string
  /** `命令起.command`；其余阶段没有就是空串（UI 只在 start 时更新命令文本）。 */
  command: string
  cwd: string | null
  /** `命令输出.流`（`stdout` / `stderr`）；不是这两个值就当没有分不出来。 */
  stream: 'stdout' | 'stderr' | null
  /** 本次增量文本。 */
  text: string
  /** `命令起.已有`：连上来时那一条命令**已经**跑出的尾巴（重连从快照接）。 */
  tail: string
  exitCode: number | null
  /** `命令止.停止`：谁让它停的（用户/超时/中断/maxBuffer）。 */
  stopped: string | null
  /** `命令止.备注`：服务端给的人话（优先于 `停止` 的固定文案）。 */
  note: string | null
}

export type LiveFrame =
  | { kind: 'delta'; text: string }
  | { kind: 'reasoning'; text: string }
  | { kind: 'done'; dropped: number }
  | { kind: 'command'; frame: LiveCommandFrame }

/** `/live?session=` 的 URL（与旧页同一个查询键；文件名要做 URL 编码）。 */
export function liveUrl(session: string): string {
  return `/live?session=${encodeURIComponent(session)}`
}

function commandFrame(raw: Record<string, unknown>): LiveCommandFrame | null {
  const phase = raw.kind
  if (phase !== '命令起' && phase !== '命令输出' && phase !== '命令止') return null
  const toolCallId = str(raw.toolCallId)
  if (toolCallId === '') return null // 认不出是哪张卡：静默丢（旧页同样 reason：没有 toolCallId 就 return）
  const stream = raw.流 === 'stdout' || raw.流 === 'stderr' ? raw.流 : null
  const code = typeof raw.退出码 === 'number' && Number.isFinite(raw.退出码) ? raw.退出码 : null
  return {
    phase: phase === '命令起' ? 'start' : phase === '命令输出' ? 'output' : 'stop',
    toolCallId,
    command: str(raw.command),
    cwd: str(raw.cwd) === '' ? null : str(raw.cwd),
    stream,
    text: str(raw.文本),
    tail: str(raw.已有),
    exitCode: code,
    stopped: str(raw.停止) === '' ? null : str(raw.停止),
    note: str(raw.备注) === '' ? null : str(raw.备注),
  }
}

/**
 * 一帧 SSE 载荷 → 归一帧；不认识/坏 JSON 一律 `null`。
 * 只接受字符串（`MessageEvent.data` 的类型），非字符串直接当不认识。
 */
export function parseLiveFrame(data: unknown): LiveFrame | null {
  if (typeof data !== 'string' || data === '') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(data)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const frame = obj(parsed)
  // ① 命令帧：**键存在**即命令分支（旧页 `frame.命令 !== undefined`；坏值不落到 delta）
  if (Object.prototype.hasOwnProperty.call(frame, '命令')) {
    const command = commandFrame(obj(frame.命令))
    return command === null ? null : { kind: 'command', frame: command }
  }
  // ② 思维链增量
  if (typeof frame.reasoning === 'string') return { kind: 'reasoning', text: frame.reasoning }
  // ③ 正文增量
  if (typeof frame.delta === 'string') return { kind: 'delta', text: frame.delta }
  // ④ 收尾（`dropped` 缺省/非法按 0：不编一个"丢了几帧"）
  if (frame.done === true) return { kind: 'done', dropped: Math.max(0, num(frame.dropped)) }
  // ⑤ 不认识
  return null
}
