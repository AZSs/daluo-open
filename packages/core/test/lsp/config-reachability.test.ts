import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { LspStdioClient } from '../../src/lsp/client.ts'
import { DEMO_LSP_SERVER } from './demo-server.ts'

/**
 * 配置字段**真的生效**（`G2-60`，spec/c3-lsp.md 演进节）。
 *
 * 解析器认了字段只是第一步 —— 判据要的是「写进 `DALUO_LSP_SERVERS` 的东西**到了子进程**」：
 * - `cwd` ⇒ 子进程的工作目录（判据用**相对路径**的 spawn log 钉：文件落在配置的那个 cwd 里才算数）；
 * - `env` ⇒ 子进程环境（同一份 log 能写成，本身就说明那个变量到了它那儿）；
 * - `timeoutMs` ⇒ 单请求超时（用一个**不回 initialize** 的 server：默认 15s，配了 300ms 就该 300ms 左右回来）。
 */

const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-lspcfg-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 })
  dirs.length = 0
})

/** 写一个 demo server 源码文件（`command: process.execPath` 起它）。 */
function 写Demo(dir: string): string {
  const p = join(dir, 'demo.cjs')
  require('node:fs').writeFileSync(p, DEMO_LSP_SERVER, 'utf8')
  return p
}

describe('G2-60：cwd / env / timeoutMs 真的生效', () => {
  // Windows：子进程的 cwd 是目录句柄，进程退出前该目录删不掉（EPERM）——这是文件系统语义，不是
  // 「cwd 生效」这条判据。macOS/Linux 上恒跑。
  it.skipIf(process.platform === 'win32') ('★ cwd：spawn log 写的是**相对路径** ⇒ 文件落在配置的 cwd 里（不配就落在测试进程的 cwd）', async () => {
    const 服务目录 = tempDir()
    const 工作目录 = tempDir()
    const 服务 = 写Demo(服务目录)
    const client = new LspStdioClient({
      command: process.execPath,
      args: [服务],
      cwd: 工作目录,
      env: { DEMO_LSP_SPAWN_LOG: 'spawn.log' }, // 相对路径：落在**子进程的 cwd**
    })
    try {
      await client.open()
      const 落点 = join(工作目录, 'spawn.log')
      expect(existsSync(落点), 'cwd 生效 ⇒ 相对 log 落在配置的工作目录里').toBe(true)
      expect(readFileSync(落点, 'utf8')).toContain('spawn')
    } finally {
      client.close()
    }
  }, 30_000)

  it('★ timeoutMs：不回 initialize 的 server ⇒ 按**配置的超时**回来（不是缺省 15s）', async () => {
    const dir = tempDir()
    const 悬挂 = join(dir, 'hang.cjs')
    // 只把 stdin 读干、什么都不回：initialize 永远等不到响应
    require('node:fs').writeFileSync(悬挂, "process.stdin.resume(); setInterval(() => {}, 1000)", 'utf8')
    // 不把 `dir` 作为子进程 cwd：这个 server 永不退出，Windows 上「进程 cwd 就是目录」会让
    // afterEach 的 rmdir 报 EPERM（句柄没释放）；timeoutMs 这条判据与 cwd 无关。
    const client = new LspStdioClient({ command: process.execPath, args: [悬挂], timeoutMs: 300 })
    const 起 = Date.now()
    try {
      await expect(client.open()).rejects.toThrow(/超时/)
      const 耗时 = Date.now() - 起
      expect(耗时, `按配置 300ms 左右就该回来（实测 ${耗时}ms）`).toBeLessThan(5000)
    } finally {
      client.close()
    }
  }, 30_000)
})
