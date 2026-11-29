/**
 * 测试夹具：写一份**最小但合法**的子会话日志（模拟 `runSubagent` 真跑过）。
 *
 * 为什么需要它：证据门（`workflow/evidence-gate.ts`）的判据挂在「worker 自己的会话日志」上。
 * 此前的单测用 `logFile: 'x'`（文件根本不存在）冒充子 run，恰好把「空日志 ⇒ completed」这个洞
 * 固化成了「正常」。现在空日志会被判 failed，替身必须交出**真的有事件**的日志。
 *
 * **形状对齐真子 run**：真实 `AgentRunner` 在 `runInner` 一开头就 `ensureSession` ⇒ 空日志必落
 * `session/created`（`runner.ts` 的 `ensureSession(log, input.sessionId)`），然后才是 `message/user`。
 * 夹具照这个顺序写两条：①证据门的「归属校验」有东西可查（首事件 sessionId = 该 node 的 subagentId）；
 * ②`eventCount === 0` 只剩「日志不存在/空文件/读错路径」这一种真实含义。
 *
 * 不涉及任何文件改动 ⇒ 证据门按「只读 node」放行。要造改动的证据由各自用例另写
 * （见 `workflow-evidence-gate.test.ts` 的真链路）。
 */
import { EventLog } from '../../src/session/event-log.ts'

export async function 写子会话日志(file: string, sessionId = 'child-session', content = 'stub'): Promise<void> {
  const log = await EventLog.create(file)
  await log.append({
    sessionId,
    seq: log.nextSeq(),
    ts: new Date().toISOString(),
    type: 'session/created',
  })
  await log.append({
    sessionId,
    seq: log.nextSeq(),
    ts: new Date().toISOString(),
    type: 'message/user',
    content,
  })
}
