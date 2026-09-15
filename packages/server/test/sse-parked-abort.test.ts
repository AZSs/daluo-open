import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 「队列**已满** + 断连」的背压泄漏 —— **子进程判据**（spec/web-transport.md §5）。
 *
 * 为什么不用普通用例断言定时器数：在 vitest worker 里 `getActiveResourcesInfo()` 会被 vitest
 * 自身的定时器干扰，而「队列满」时生产者停在**没有定时器**的 `demand` 等待上——
 * 复验者用新旧代码对照证明过：那种断言在**旧代码（会永久挂住）上同样通过**，等于没有钉住。
 * 独立进程里判据干净：泄漏 ⇒ 事件循环不空 ⇒ **进程自己退不出去**（测试侧超时即判据）。
 *
 * 本用例覆盖的是 `cancel()` 与 `abort` 的接线（适配器/seam 的真实路由代码），
 * 而不是 `followSession` 内部——后者由 `events.test.ts` 的单元用例覆盖。
 */
describe('SSE 背压泄漏（子进程判据）', () => {
  it('★ 队列已满时 cancel → 生产者必须退出（旧代码：事件循环不空、进程永不退出）', async () => {
    const probe = fileURLToPath(new URL('./fixtures/parked-abort-probe.mjs', import.meta.url))
    const result = await new Promise<{ code: number | null; out: string; timedOut: boolean }>((resolve) => {
      const child = spawn(process.execPath, [probe], { stdio: ['ignore', 'pipe', 'pipe'] })
      let out = ''
      child.stdout.on('data', (d: Buffer) => { out += d.toString() })
      child.stderr.on('data', (d: Buffer) => { out += d.toString() })
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        resolve({ code: null, out, timedOut: true })
      }, 8000)
      child.on('exit', (code) => {
        clearTimeout(timer)
        resolve({ code, out, timedOut: false })
      })
    })
    expect(result.timedOut, `子进程未自行退出（= 背压等待没被解开/定时器泄漏）——输出：${result.out}`).toBe(false)
    expect(result.out).toContain('AFTER_CANCEL_TIMERS 0')
    expect(result.code).toBe(0)
  }, 20_000)
})
