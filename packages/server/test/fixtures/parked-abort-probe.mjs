/**
 * 「队列满 + 断连」泄漏探针（**在独立进程里跑**，由 `sse-parked-abort.test.ts` 启动）。
 *
 * 为什么不写在 vitest 用例里：这条泄漏的唯一可观测量是「事件循环退不出去」，
 * 而在 vitest worker 里 `getActiveResourcesInfo()` 会被 vitest 自身的定时器干扰，
 * 断言「定时器回基线」在**旧代码上也会通过**（复验者用新旧代码对照证过）——那就不是回归样本。
 * 独立进程里判据干净：泄漏 ⇒ 事件循环不空 ⇒ 进程永不退出。
 *
 * 场景必须是「**有事件**且消费者不读」：文件里没事件时队列永远填不满，
 * 生产者停在 abort-aware 的 `sleep(pollMs)` 上，**根本走不到** `demand` 那条路。
 */
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createDaluoFetch } from '../../src/server.ts'

const cwd = await mkdtemp(join(tmpdir(), 'daluo-parked-'))
const sessionsDir = join(cwd, '.daluo', 'sessions')
await mkdir(sessionsDir, { recursive: true })
await writeFile(
  join(sessionsDir, 'has-events.jsonl'),
  Array.from({ length: 30 }, (_, i) => JSON.stringify({ sessionId: 'x', seq: i + 1, ts: 't', type: 'message/user', content: `m${i + 1}` })).join('\n') + '\n',
)

// llm 只占位：本探针只走 /auth 与 /events，不跑会话
const handle = createDaluoFetch({ llm: {}, cwd })
const auth = await handle.fetch(new Request('http://127.0.0.1/auth', {
  method: 'POST',
  headers: { 'content-type': 'application/json', host: '127.0.0.1' },
  body: JSON.stringify({ token: handle.launchToken }),
}))
const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]

const res = await handle.fetch(new Request('http://127.0.0.1/events?session=has-events.jsonl', {
  headers: { host: '127.0.0.1', cookie },
}))
if (res.status !== 200) {
  console.log(`BAD_STATUS ${res.status}`)
  process.exit(2)
}
// 等它发满队列（HWM=1）并停在 `demand` 的背压等待里
await new Promise((r) => setTimeout(r, 150))
await res.body.cancel() // ← 旧代码：等待只由 pull() 唤醒，这里从此永远解不开
await new Promise((r) => setTimeout(r, 300))

const timers = process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length
console.log(`AFTER_CANCEL_TIMERS ${timers}`)
// **不调 process.exit**：泄漏的话事件循环不空，进程永不退出（测试侧的超时即判据）
