/**
 * 探针：重放后**重新序列化**是否与磁盘逐字一致（zod 解析可能重排键序）。
 * 结论决定 `renderSession` 能不能做「重放 ≡ 磁盘」的逐字对账。
 */
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { EventLog } from '../../packages/core/src/session/event-log.ts'
import { loadEventsDetailed, serializeEvent } from '../../packages/core/src/session/storage/jsonl.ts'

const dir = await mkdtemp(join(tmpdir(), 'probe-g339-'))
const file = join(dir, 's1.jsonl')
const log = await EventLog.create(file)
await log.append({ sessionId: 's1', seq: 1, ts: '2026-10-10T00:00:00.000Z', type: 'session/created' })
await log.append({ sessionId: 's1', seq: 2, ts: '2026-10-10T00:00:01.000Z', type: 'message/user', content: '你好' })
await log.append({
  sessionId: 's1', seq: 3, ts: '2026-10-10T00:00:02.000Z', type: 'message/assistant',
  content: [{ type: 'text', text: 'hello' }],
})
await log.append({ sessionId: 's1', seq: 4, ts: '2026-10-10T00:00:03.000Z', type: 'session/renamed', title: 'T' })

const disk = await readFile(file, 'utf8')
const diskLines = disk.split('\n').filter((l) => l.trim() !== '')
console.log('=== 磁盘行（含版本头）===')
diskLines.forEach((l, i) => console.log(`  [${i}] ${l}`))

const { events } = await loadEventsDetailed(file)
console.log('=== 重放后重新序列化 ===')
events.forEach((e, i) => console.log(`  [${i}] ${serializeEvent(e).trimEnd()}`))

const diskBody = diskLines.slice(1).join('\n')
const re = events.map((e) => serializeEvent(e).trimEnd()).join('\n')
console.log('=== 逐字相同（去版本头）？ ===', re === diskBody)

if (re !== diskBody) {
  for (let i = 0; i < Math.max(events.length, diskLines.length - 1); i++) {
    const a = diskLines[i + 1]
    const b = events[i] ? serializeEvent(events[i]!).trimEnd() : undefined
    if (a !== b) {
      console.log(`--- 第 ${i + 1} 行不同 ---`)
      console.log('  disk:', a)
      console.log('  re  :', b)
    }
  }
}
