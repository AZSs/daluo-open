/**
 * 探针：**异序键**的手写日志（本仓写入方不会产出）重放后是否仍与磁盘逐字一致。
 * 结论 → spec 边界：逐字对账成立的前提是「日志由本仓写入方产出」。
 */
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { loadEventsDetailed, serializeEvent } from '../../packages/core/src/session/storage/jsonl.ts'

const dir = await mkdtemp(join(tmpdir(), 'probe-g339b-'))
const file = join(dir, 'hand.jsonl')

// 故意把键序打乱（无 $sha256 ⇒ 老日志路径，校验放行）
const hand =
  '{"$daluoFormat":1}\n' +
  '{"type":"session/created","ts":"2026-10-10T00:00:00.000Z","seq":1,"sessionId":"s1"}\n' +
  '{"content":"hi","type":"message/user","ts":"2026-10-10T00:00:01.000Z","seq":2,"sessionId":"s1"}\n'
await writeFile(file, hand, 'utf8')

const disk = await readFile(file, 'utf8')
const diskLines = disk.split('\n').filter((l) => l.trim() !== '')
const { events } = await loadEventsDetailed(file)
const diskBody = diskLines.slice(1).join('\n')
const re = events.map((e) => serializeEvent(e).trimEnd()).join('\n')
console.log('异序键日志 → 逐字相同？', re === diskBody)
console.log('  disk[1]:', diskLines[1])
console.log('  re  [0]:', serializeEvent(events[0]!).trimEnd())
