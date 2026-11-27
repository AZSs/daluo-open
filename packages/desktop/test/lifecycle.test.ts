import { describe, expect, it } from 'vitest'

import { 允许导航, 该交给系统浏览器, 一次性收尾, 可信调用 } from '../src/lifecycle.ts'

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

describe('桌面壳：IPC 发送方校验', () => {
  it('[AC-9] ★ 只接受主窗口顶层文档的调用；别的窗口 / 别的文档一律拒', () => {
    const 主窗口 = { webContentsId: 7 }

    expect(可信调用({ 发送者: 7, 文档地址: 'app://daluo/?session=a' }, 主窗口)).toBe(true)
    // 别的窗口（例如将来开的插件窗口）不许调
    expect(可信调用({ 发送者: 8, 文档地址: 'app://daluo/' }, 主窗口)).toBe(false)
    // 同一个 webContents 被导航到外部页面后也不行（导航锁之外的兜底）
    expect(可信调用({ 发送者: 7, 文档地址: 'https://example.com/' }, 主窗口)).toBe(false)
    expect(可信调用({ 发送者: 7, 文档地址: 'about:blank' }, 主窗口)).toBe(false)
  })
})

// **`U-32` 审查 P1-3**：子 iframe 与主窗口共享 webContents id —— 只比 id 等于「子 frame 也能弹原生对话框」。
describe('[AC-28] 可信调用只认顶层 frame（U-32）', () => {
  const 主 = { webContentsId: 7 }
  it('★ 顶层 frame ⇒ 可信；子 frame ⇒ 不可信（即使 sender/URL 都对）', () => {
    expect(可信调用({ 发送者: 7, 文档地址: 'app://daluo/', 顶层frame: true }, 主)).toBe(true)
    expect(可信调用({ 发送者: 7, 文档地址: 'app://daluo/', 顶层frame: false }, 主), '★ 子 frame 不该有原生能力').toBe(false)
  })
})
