/**
 * **运行态接线**（`D-24` 落地时按 `scripts/source-budget.json` 的治本路径拆出）：
 * run 注册表 + 每调用工具登记 + 关闭时补终止记录。
 *
 * 为什么单独一个文件：这三样都是**进程内运行态**（进程死即灭，原则 1 的豁免——不进日志、
 * 不被当作真相读写），而 `server.ts` 只该留「建一份 + 注入各路由」的接线。放在一起也让
 * 「关服务时要给在跑的会话补 `run/aborted`」与 run 注册表在同一处可读。
 */
import { createTelemetryFromEnv, RunRegistry, type EventLog, type SessionEvent, type 遥测 } from '@daluo/core'

import { telemetryEnvFromFile } from './telemetry-config.ts'
import { ToolActivity } from './tool-activity.ts'

/**
 * **run 注册表**（R10；`spec/run-registry.md`）：此前 `server.ts` 里是两个内部 Map（`runningAborts`
 * 中断控制器 + `channels` 应答通道），外部拿不到；`GET /running` 只答一个布尔，`/interrupt` 与它
 * 还是**两张表各查各的**。现在统一投影自注册表：`/runs`、`/runs/:id`、`POST /runs/:id/cancel`、
 * `/running`、`/interrupt`、会话摘要的 `running` 位——**一份事实，多处只读**。
 */
export interface 运行态 {
  /** run 注册表（`/runs`、`/interrupt`、会话摘要的 `running` 位都投影自它）。 */
  readonly runs: RunRegistry
  /** 每调用工具登记（`/running` 的 `toolCallIds`）。 */
  readonly toolActivity: ToolActivity
  /** 遥测（`D-26`）：没有配置就是 null（零开销）。 */
  readonly telemetry: 遥测 | null
  /** 这份遥测是不是本实例建的（注入的由嵌入方自己关）。 */
  readonly 自建遥测: boolean
}

/**
 * 每个 server 实例一份（不是进程单例）：一个进程里两个 server（测试里遍地都是）不该互相看见
 * 对方的 run / 工具调用。
 */
export function create运行态(input: {
  readonly injected?: 遥测
  readonly env: Readonly<Record<string, string | undefined>>
  readonly configDir: string
}): 运行态 {
  const 自建遥测 = input.injected === undefined
  // 配置来源：`<configHome>/telemetry.json`（桌面端唯一可行的入口）先读，**环境变量优先**。
  const telemetry = input.injected ?? createTelemetryFromEnv({ ...telemetryEnvFromFile(input.configDir), ...input.env })
  return { runs: new RunRegistry(), toolActivity: new ToolActivity(), telemetry, 自建遥测 }
}

/** 关闭时 flush 遥测（可观测性自身不该成为关闭路径的故障源）。 */
export async function 关闭遥测(telemetry: 遥测 | null, 自建: boolean): Promise<void> {
  if (!自建 || telemetry === null) return
  try { await telemetry.shutdown() } catch { /* 旁路 */ }
}

/**
 * 关闭时给**仍在跑**的会话各补一条 `run/aborted`（`D-24` 终止态；用户 2026-11-28 选 A：
 * **只标终止**、不续跑、不改写结局）。
 *
 * 为什么要写日志：进程被杀时既不会有 `tool/result`，也没有任何后缀；下一次启动界面若只看
 * 「悬挂 intent」只能推断「中断」，说不出**为什么**中断。这条事件把「应用退出」变成跨进程
 * 仍成立的事实（run 注册表是进程内运行态，死了就没了）。**崩溃**场景写不了日志，只能继续靠
 * 「悬挂 intent + 无运行态」推断——这条不替代那条。
 *
 * 三条纪律：
 * 1. **逐条独立**：一条写不进去不影响其他会话，也**不影响关闭本身**（关闭是资源释放，
 *    不是数据迁移；标不上终止比卡住关闭好）；
 * 2. **撞号重试**：这一轮的工具事件与本函数共用同一条写链，`nextSeq()` 的同步快照可能撞上
 *    「seq 不单调」——重取一次新号即可（有上限，不许把关闭拖成无界等待）；
 * 3. **不抛**：调用方（`handle.close()`）不该因为"标不上终止"而失败。
 *
 * 返回成功标记的会话文件名（诊断/判据用；失败的不在返回值里）。
 */
export async function 标记在跑会话终止(
  logs: ReadonlyMap<string, EventLog>,
  now: Date = new Date(),
): Promise<readonly string[]> {
  const 已标: string[] = []
  for (const [file, log] of logs) {
    try {
      if (await 追加终止(log, now)) 已标.push(file)
    } catch {
      // 关闭路径不因单条失败而中断。服务端没有终端通知位（与既有 onIgnored 同一处境），
      // 失败事实不静默丢弃的办法是返回值——调用方想报就报。
    }
  }
  return 已标
}

/** 写一条 `run/aborted`；只有「撞号」才重试（schema/身份错误重试也没用）。 */
async function 追加终止(log: EventLog, now: Date): Promise<boolean> {
  const sessionId = log.state.sessionId
  if (sessionId === undefined) return false // 没有身份的日志不该有 run
  for (let 尝试 = 0; 尝试 < 5; 尝试 += 1) {
    const 事件 = {
      sessionId,
      seq: log.nextSeq(),
      ts: now.toISOString(),
      type: 'run/aborted',
      reason: 'app-exit',
    } as SessionEvent
    try {
      await log.append(事件)
      return true
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('seq')) throw error
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }
  return false
}
