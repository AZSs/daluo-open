import { describe, expect, it } from 'vitest'

import { 允许导航, 该交给系统浏览器, 一次性收尾 } from '../src/lifecycle.ts'

/**
 * 导航锁与收尾（`spec/web-desktop-shell.md` AC-5）。
 *
 * 为什么值得单测：导航锁失效 = 任意网页在**握着 bash 写权限**的进程里执行。
 */
describe('桌面壳：导航锁与外链归属', () => {
  it('[AC-5] ★ 只允许留在 app://daluo，其余不加载；外链交给系统浏览器', () => {
    expect(允许导航('app://daluo/')).toBe(true)
    expect(允许导航('app://daluo/sessions?x=1#a')).toBe(true)

    expect(允许导航('https://example.com/')).toBe(false)
    expect(允许导航('http://127.0.0.1/')).toBe(false)
    expect(允许导航('app://other/')).toBe(false)
    expect(允许导航('file:///etc/passwd')).toBe(false)
    expect(允许导航('javascript:alert(1)')).toBe(false)
    expect(允许导航('不是 URL')).toBe(false)

    expect(该交给系统浏览器('https://example.com/a')).toBe(true)
    expect(该交给系统浏览器('http://example.com/a')).toBe(true)
    expect(该交给系统浏览器('javascript:alert(1)')).toBe(false)
    expect(该交给系统浏览器('file:///etc/passwd')).toBe(false)
    expect(该交给系统浏览器('app://daluo/')).toBe(false)
  })

  it('一次性收尾：并发/重复调用只跑一次，且共享同一个 Promise', async () => {
    let 次数 = 0
    const 收尾 = 一次性收尾(async () => {
      次数 += 1
      await new Promise((resolve) => setTimeout(resolve, 5))
    })

    await Promise.all([收尾(), 收尾(), 收尾()])
    await 收尾()
    expect(次数).toBe(1)
  })
})
