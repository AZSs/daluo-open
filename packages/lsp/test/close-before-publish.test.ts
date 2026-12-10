import { describe, expect, it, vi } from 'vitest'

/**
 * GitHub #133 复审补洞：`client.open()` 已完成、manager 还**没来得及发布** `this.client`
 * 的同一 tick 里如果发生 close，代次检查必须拦住发布。
 * 真进程很难把这个微任务窗口稳定钉住；这里用 mock client 在 open() 内部同步触发 close，
 * 精确复现「open 已成功、发布尚未发生」。
 */

const h = vi.hoisted(() => ({
  onOpen: undefined as (() => void) | undefined,
  closed: 0,
}))

vi.mock('../src/client.ts', () => {
  class LspStdioClient {
    private closed = false

    async open(): Promise<void> {
      h.onOpen?.()
      h.onOpen = undefined
    }

    close(): void {
      if (this.closed) return
      this.closed = true
      h.closed += 1
    }

    get 健康(): { kind: '未起' } | { kind: '就绪'; pid?: number } {
      return this.closed ? { kind: '未起' } : { kind: '就绪', pid: 123 }
    }
  }
  return { LspStdioClient }
})

const { LspServer } = await import('../src/manager.ts')

describe('LSP manager：open 完成到发布之间的 close（GitHub #133 复审）', () => {
  it('★ open 成功后、发布前 close：ensure 必须拒绝且不发布 client', async () => {
    h.closed = 0
    const server = new LspServer({ command: 'fake', timeoutMs: 1000 })
    h.onOpen = () => { void server.close() }

    await expect(server.ensure()).rejects.toThrow(/取消/)
    expect(server.健康(), '被取消的 client 不能成为当前连接').toEqual({ kind: '未起' })
    expect(h.closed, '取消时必须关掉这一代 client').toBeGreaterThanOrEqual(1)
  })
})
