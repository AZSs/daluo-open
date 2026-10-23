/**
 * 会话重放验证面（`spec/session-replay.md`，`G3-39`）：**只读**重放入口 + 规范转写。
 *
 * 为什么单独一个模块（而不是让调用方自己拼 `loadEvents` + `foldSession`）：
 * 分开写时漏一步**不会报错**，而且调用方大概率会顺手挑唯一装好的那个入口
 * —— `EventLog.restore`（`event-log.ts`）。可它是**活的**：末行 torn tail 时**物理截断文件**并写修复账。
 * 拿它当「重放/验收」用，就改了被验收的那份日志（`daluo ls` / `daluo usage` 今天正是这么做的）。
 * 收成一个名字，**只读才是默认**。
 */
import { loadEventsDetailed, serializeEvent } from './storage/jsonl.ts'
import { foldSession } from './fold.ts'
import type { IgnoredEventInfo, TornTailInfo } from './storage/jsonl.ts'
import type { SessionEvent } from './event/schema.ts'
import type { FoldedSession } from './fold.ts'

export interface ReplayResult {
  /** 重放读出的事件（被跳过的 `ignorable` 事件不在内——如实报告见 `ignored`）。 */
  events: SessionEvent[]
  /** 全量投影 = `foldSession(events)`。 */
  state: FoldedSession
  /** 末行 torn tail 的如实报告。**只报不修**——这是与 `EventLog.restore` 的关键分野。 */
  truncated?: TornTailInfo
  /**
   * 被跳过的「本版本不认识、但自己声明了 `ignorable: true`」的事件——**恒有**（干净日志 = 空数组）。
   *
   * 为什么不是「调用方传 `onIgnored` 才收」：那是靠注释要求调用方记得传。实测（`G1-04` 自审 L5，
   * 2026-10-23）47 处 `EventLog.restore` 里只有 6 处接了回调 —— 接上的是**有用户当场看着**的入口
   * （`run` / `chat` / `tui` / `mcp-agent` / `server` / `log` 尾读），剩下 41 处（含 `daluo ls` /
   * `daluo usage` 两个只读命令、`lifecycle.ts` 4 处、`server.ts` 的另外 16 处）跳过即无声。
   * 后果不是少一条提示，而是「日志比代码新」在**汇总视图**上不可见 —— 例如断裂归因事件整条消失，
   * `daluo usage` 上只表现为「这条会话没断过」。
   * 现在跳过的事实**默认跟着返回值走**，回调只是「想立刻处理」的附加通道。
   */
  ignored: readonly IgnoredEventInfo[]
}

/**
 * 从磁盘**只读**重放一份会话日志：`loadEventsDetailed` + `foldSession` 的唯一组合点。
 *
 * 三不（「只读」的运行时含义，不是注释里的形容词）：
 * 1. **不修文件** —— 末行残行只经返回值 `truncated` 报告，不截断、不写修复账；
 * 2. **不建身份** —— 不读 `fileIdentity`（那是 `EventLog` 的续写防呆，只读侧不需要）；
 * 3. **不落盘、不锁** —— 不建目录、不创建文件（ENOENT → 空重放）、不碰 writer lock。
 *
 * 损坏三态继承 `loadEventsDetailed`：中间行损坏 / 末行 schema 非法 / 超版本头一律 fail loud，
 * 不静默给一个「差不多」的态。
 */
export async function replayFile(
  file: string,
  opts: { onIgnored?: (info: IgnoredEventInfo) => void } = {},
): Promise<ReplayResult> {
  let truncated: TornTailInfo | undefined
  // `ignored` 由 `loadEventsDetailed` **默认收集**（不只经 `onIgnored`）：这里只透传，回调是附加通道。
  const { events, ignored } = await loadEventsDetailed(file, {
    onTruncated: (info) => {
      truncated = info
    },
    ...(opts.onIgnored !== undefined ? { onIgnored: opts.onIgnored } : {}),
  })
  return {
    events,
    state: foldSession(events),
    ...(truncated !== undefined ? { truncated } : {}),
    ignored,
  }
}

/**
 * **规范转写**：逐事件一行 = `serializeEvent(event)`（磁盘格式的规范形态，含 `$sha256`）。
 *
 * 三条边界（都是为了不造第三份渲染表）：
 * - **不按 `type` 分支** —— 终端浏览是 `daluo log`、页面渲染是 web-ui；再写一份按类型的分支表
 *   就是同一语义两份表，此后必然漂移。
 * - **不读本地时区** —— 验收要可复现，故不把 `ts` 折算成本机时间。
 * - **不做载荷摘要** —— 那是检视面的关切；验收件只答「这条是什么类型、内容哈希是多少」。
 *
 * 两个真实职责：① 确定性证据（同一份日志重放两次逐字相同）；② 「重放 ≡ 磁盘」对账
 * （对本仓写入方产出的日志，输出与磁盘正文逐字相同）。
 */
export function renderSession(events: readonly SessionEvent[]): string {
  let out = ''
  for (const event of events) out += serializeEvent(event)
  return out
}
