import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'vitest'

import { EventLog } from '../../packages/core/src/session/event-log.ts'
import { makeAnnotator } from '../../packages/core/src/agent/runner.ts'
import { TeamService } from '../../packages/core/src/agent/team/service.ts'
import { peerLogFile, setPeersDir } from '../../packages/core/src/agent/team/peer.ts'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
  setPeersDir(undefined)
})

describe('r2 探针 15：门禁探针的假阳性', () => {
  it('G1 复用同名 + 同一 prompt 文本 → verifyPromptPersisted 命中旧消息', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-gate-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))

    // 模拟第一次 spawn：peer 会话已落 message/user "SAME"
    const peerLog = await EventLog.create(peerLogFile('m'))
    await peerLog.append({ sessionId: 'peer-m', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    await peerLog.append({ sessionId: 'peer-m', seq: 2, ts: '2026-09-11T01:00:00.000Z', type: 'message/user', content: 'SAME' })

    // 第二次 spawn：peer 实际没把 prompt 落盘（spawnPeer 存根仅返回），但探针仍能读回旧消息
    const root = await EventLog.create(join(dir, 'root.jsonl'))
    await root.append({ sessionId: 'root', seq: 1, ts: '2026-09-11T01:00:00.000Z', type: 'session/created' })
    const svc = new TeamService(root, {
      spawnPeer: async () => 'ok（但没真写 prompt）',
      appendEvent: makeAnnotator(root),
      verifyPromptPersisted: async (name, prompt) => {
        const p = await EventLog.restore(peerLogFile(name))
        return p.snapshot().some((e) => e.type === 'message/user' && e.content === prompt)
      },
    })
    await svc.spawnTeammate({ name: 'm', prompt: 'SAME' })
    console.log('G1 phase（应 active，尽管本轮没落 prompt）', JSON.stringify(root.state.team.members))
  })
})
