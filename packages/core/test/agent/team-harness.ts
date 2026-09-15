/**
 * TeamService 测试的共享 fixture——**拆分自 `team-service.test.ts`**。
 *
 * 为什么拆：原文件 164 个用例、1879 行挤在一个文件里，vitest 的**文件内只能串行**，
 * 于是它一条独占一个 worker、16.1s，成了整份 `npm run check` 墙钟的钉子
 * （墙钟 ≈ max(最长文件, 总时长/核数)，实测 84s 用例时长里这一条占 16.1s）。
 *
 * 为什么用工厂而不是模块级 `afterEach`：hook 必须在**测试文件**里注册才绑到该文件的上下文，
 * 跨文件的模块作用域不可依赖。故每个文件写 `const h = createTeamHarness(); afterEach(() => h.cleanup())`。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { EventLog } from '../../src/session/event-log.ts'
import { makeAnnotator } from '../../src/agent/runner.ts'
import { TeamService } from '../../src/agent/team/service.ts'
import type { TeamServiceOptions } from '../../src/agent/team/service.ts'

export interface TeamHarness {
  /** 建一条会话日志（含 `session/created`，seq 1）；目录由 `cleanup` 统一收拾。 */
  tempLog(): Promise<EventLog>
  /** 建服务（可注入 spawnPeer 桩）；返回 { log, svc, spawned }。 */
  service(over?: Partial<TeamServiceOptions>): Promise<{ log: EventLog; svc: TeamService; spawned: string[] }>
  /** 等后台成员跑完（**确定性轮询**，不用 setTimeout 猜时间——避免并发全量跑时飘）。 */
  waitForBackground(svc: TeamService, name: string, timeoutMs?: number): Promise<void>
  cleanup(): Promise<void>
}

export function createTeamHarness(): TeamHarness {
  const dirs: string[] = []

  async function tempLog(): Promise<EventLog> {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-team-'))
    dirs.push(dir)
    const log = await EventLog.create(join(dir, 's.jsonl'))
    // 建会话（首个事件 seq 1）
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    return log
  }

  async function service(over: Partial<TeamServiceOptions> = {}): Promise<{
    log: EventLog
    svc: TeamService
    spawned: string[]
  }> {
    const log = await tempLog()
    const spawned: string[] = []
    const svc = new TeamService(log, {
      spawnPeer: async (name: string) => {
        spawned.push(name)
        return `${name} 干完了`
      },
      appendEvent: makeAnnotator(log), // 与主会话共用同一条串行链
      ...over,
    })
    return { log, svc, spawned }
  }

  async function waitForBackground(svc: TeamService, name: string, timeoutMs = 2000): Promise<void> {
    const t0 = Date.now()
    while (Date.now() - t0 < timeoutMs) {
      const r = svc.getMemberResult(name)
      if (r && r.status !== 'running') return
      await new Promise((res) => setImmediate(res))
    }
    throw new Error(`waitForBackground: ${name} 超时未完成`)
  }

  return {
    tempLog,
    service,
    waitForBackground,
    cleanup: async () => {
      await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
      dirs.length = 0
    },
  }
}
