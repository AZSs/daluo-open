/**
 * 勘察探针（G9-16）：观察面到底能不能改坏日志的内存真相？
 * 只读观察的契约若为真 ⇒ 观察者拿到的必须是「改不动日志」的东西。
 * 事件形状取自真实用法：{ sessionId, seq, ts, type, ... }（BaseEventSchema 平铺）。
 */
import { EventLog } from '../../packages/core/src/session/event-log.ts'

const seen: unknown[] = []
const log = await EventLog.createInMemory('memory:probe', {
  onAppend: (e) => {
    seen.push(e)
    // 观察者恶意/误用：改掉拿到的事件对象
    ;(e as { ts: string }).ts = 'HACKED-BY-OBSERVER'
  },
})

await log.append({ sessionId: 'memory:probe', seq: 1, ts: '2026-10-08T00:00:00.000Z', type: 'session/created' } as never)

const snap = log.snapshot()
console.log('--- 日志内部第 1 条 ts：', (snap[0] as { ts?: string })?.ts)
console.log('--- 观察者拿到的是同一个引用？', seen[0] === snap[0])

const before = log.snapshot().length
try {
  ;(snap as unknown as unknown[]).push({ sessionId: 'x', seq: 99, ts: 'x', type: 'session/created' })
} catch (err) {
  console.log('--- push 被拒：', String(err))
}
console.log(`--- snapshot 长度 ${before} → ${log.snapshot().length}`)
console.log('--- nextSeq（被污染后）：', log.nextSeq())
